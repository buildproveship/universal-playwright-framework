import { randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import pRetry from "p-retry";
import { z } from "zod";

function isSafeSpoolEndpointPath(value: string): boolean {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return false;
  }
  const segments = value.slice(1).split("/");
  if (segments.some((segment) => segment.length === 0)) {
    return false;
  }
  try {
    for (const segment of segments) {
      const decoded = decodeURIComponent(segment);
      if (
        decoded === "." ||
        decoded === ".." ||
        decoded.includes("/") ||
        decoded.includes("\\")
      ) {
        return false;
      }
    }
    const parsed = new URL(value, "https://spool.invalid");
    return (
      parsed.origin === "https://spool.invalid" &&
      parsed.pathname === value &&
      parsed.search === "" &&
      parsed.hash === ""
    );
  } catch {
    return false;
  }
}

const spooledSubmissionSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1),
    kind: z.enum(["inventory", "run-record"]),
    endpointPath: z.string().min(1).refine(isSafeSpoolEndpointPath, {
      message:
        "Spool endpointPath must be a normalized root-relative path without dot segments",
    }),
    payload: z.unknown(),
    createdAt: z.string().min(1),
  })
  .strict();

export type SpooledSubmission = z.infer<typeof spooledSubmissionSchema>;

export type PortalTransport = (input: {
  readonly url: string;
  readonly method: "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal?: AbortSignal;
}) => Promise<{ readonly ok: boolean; readonly status: number }>;

function assertRealSpoolDirectory(spoolDir: string): void {
  const dirStat = lstatSync(spoolDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Spool directory '${spoolDir}' must be a real directory.`);
  }
}

export function writeSpoolEntry(
  spoolDir: string,
  entry: Omit<SpooledSubmission, "schemaVersion" | "id" | "createdAt">,
): string {
  mkdirSync(spoolDir, { recursive: true, mode: 0o700 });
  assertRealSpoolDirectory(spoolDir);
  if (process.platform !== "win32") {
    chmodSync(spoolDir, 0o700);
  }
  const id = `${String(Date.now())}-${randomUUID()}`;
  const full: SpooledSubmission = {
    schemaVersion: 1,
    id,
    createdAt: new Date().toISOString(),
    ...entry,
  };
  const finalPath = path.join(spoolDir, `${id}.json`);
  const tmpPath = path.join(spoolDir, `.${id}.tmp`);
  writeFileSync(tmpPath, `${JSON.stringify(full, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(tmpPath, finalPath);
  return finalPath;
}

const NON_RETRYABLE_STATUS_PATTERN =
  /^Portal rejected submission with status (\d{3})$/;

class PoisonSpoolEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoisonSpoolEntryError";
  }
}

class NonRetryablePortalStatusError extends Error {
  constructor(readonly status: number) {
    super(`Portal rejected submission with status ${String(status)}`);
    this.name = "NonRetryablePortalStatusError";
  }
}

function isAbortLikeError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function isPoisonSpoolError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  if (error instanceof PoisonSpoolEntryError) return true;
  if (error instanceof SyntaxError || error instanceof z.ZodError) return true;
  if (error instanceof NonRetryablePortalStatusError) {
    return error.status >= 400 && error.status < 500 && error.status !== 429;
  }
  if (error instanceof pRetry.AbortError) {
    const match = NON_RETRYABLE_STATUS_PATTERN.exec(error.message);
    if (match) {
      const status = Number(match[1]);
      return status >= 400 && status < 500 && status !== 429;
    }
  }
  return false;
}

function quarantineSpoolEntry(spoolDir: string, name: string): void {
  const quarantineDir = path.join(spoolDir, "quarantine");
  mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
  assertRealSpoolDirectory(quarantineDir);
  if (process.platform !== "win32") {
    chmodSync(quarantineDir, 0o700);
  }
  const sourcePath = path.join(spoolDir, name);
  const destination = path.join(quarantineDir, name);
  const targetPath = (() => {
    try {
      lstatSync(destination);
      return true;
    } catch {
      return false;
    }
  })()
    ? path.join(quarantineDir, `${Date.now()}-${randomUUID()}-${name}`)
    : destination;
  renameSync(sourcePath, targetPath);
}

export async function sendWithRetry(
  transport: PortalTransport,
  url: string,
  token: string,
  payload: unknown,
  options: { readonly retries?: number; readonly signal?: AbortSignal } = {},
): Promise<void> {
  if (options.signal?.aborted) {
    throw new pRetry.AbortError("Portal submission aborted before dispatch");
  }
  const body = JSON.stringify(payload);
  await pRetry(
    async () => {
      if (options.signal?.aborted) {
        throw new pRetry.AbortError("Portal submission aborted");
      }
      let response: { readonly ok: boolean; readonly status: number };
      try {
        response = await transport({
          url,
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body,
          signal: options.signal,
        });
      } catch (error) {
        if (isAbortLikeError(error, options.signal)) {
          throw new pRetry.AbortError(
            options.signal?.aborted
              ? "Portal submission aborted"
              : error instanceof Error
                ? error.message
                : "Portal submission aborted",
          );
        }
        throw error;
      }
      if (!response.ok) {
        if (
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 429
        ) {
          throw new pRetry.AbortError(
            new NonRetryablePortalStatusError(response.status),
          );
        }
        throw new Error(
          `Portal request failed with status ${String(response.status)}`,
        );
      }
    },
    {
      retries: options.retries ?? 1,
      factor: 1,
      minTimeout: 0,
      maxTimeout: 0,
    },
  );
}

export async function flushSpoolEntries(options: {
  readonly spoolDir: string;
  readonly endpoint: string;
  readonly token: string;
  readonly transport: PortalTransport;
  readonly retries?: number;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly flushedCount: number;
  readonly remainingCount: number;
  readonly quarantinedCount: number;
}> {
  try {
    assertRealSpoolDirectory(options.spoolDir);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return { flushedCount: 0, remainingCount: 0, quarantinedCount: 0 };
    }
    throw error;
  }
  const files = readdirSync(options.spoolDir)
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .sort();
  let flushedCount = 0;
  let remainingCount = 0;
  let quarantinedCount = 0;
  const baseUrl = options.endpoint.replace(/\/+$/, "");

  for (let index = 0; index < files.length; index += 1) {
    if (options.signal?.aborted) {
      remainingCount += files.length - index;
      break;
    }
    const name = files[index];
    const filePath = path.join(options.spoolDir, name);
    try {
      const fileStat = lstatSync(filePath);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        throw new PoisonSpoolEntryError(
          `Spool entry '${name}' must be a regular file.`,
        );
      }
      const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      const entry = spooledSubmissionSchema.parse(raw);
      await sendWithRetry(
        options.transport,
        `${baseUrl}${entry.endpointPath}`,
        options.token,
        entry.payload,
        { retries: options.retries ?? 1, signal: options.signal },
      );
      rmSync(filePath, { force: true });
      flushedCount += 1;
    } catch (error) {
      if (options.signal?.aborted) {
        remainingCount += files.length - index;
        break;
      }
      if (isPoisonSpoolError(error, options.signal)) {
        try {
          quarantineSpoolEntry(options.spoolDir, name);
          quarantinedCount += 1;
          continue;
        } catch {
          remainingCount += 1;
          continue;
        }
      }
      remainingCount += 1;
    }
  }
  return { flushedCount, remainingCount, quarantinedCount };
}
