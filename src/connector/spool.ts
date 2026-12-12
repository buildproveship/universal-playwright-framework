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

export async function sendWithRetry(
  transport: PortalTransport,
  url: string,
  token: string,
  payload: unknown,
  options: { readonly retries?: number; readonly signal?: AbortSignal } = {},
): Promise<void> {
  const body = JSON.stringify(payload);
  await pRetry(
    async () => {
      const response = await transport({
        url,
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body,
        signal: options.signal,
      });
      if (!response.ok) {
        if (
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 429
        ) {
          throw new pRetry.AbortError(
            `Portal rejected submission with status ${String(response.status)}`,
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
      return { flushedCount: 0, remainingCount: 0 };
    }
    throw error;
  }
  const files = readdirSync(options.spoolDir)
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .sort();
  let flushedCount = 0;
  let remainingCount = 0;
  const baseUrl = options.endpoint.replace(/\/+$/, "");

  for (const name of files) {
    const filePath = path.join(options.spoolDir, name);
    try {
      const fileStat = lstatSync(filePath);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        throw new Error(`Spool entry '${name}' must be a regular file.`);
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
    } catch {
      remainingCount += 1;
    }
  }
  return { flushedCount, remainingCount };
}
