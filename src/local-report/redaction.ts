import { orderedSecrets } from "../secret-values";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { sha256Hex } from "../validation/canonical-digest";

const MAX_EVIDENCE_ARTIFACT_BYTES = 10 * 1024 * 1024;

export type EvidenceKind = "trace" | "screenshot" | "video" | "log";

export interface RedactionPolicy {
  readonly fields?: readonly string[];
  readonly headers?: readonly string[];
  readonly secretValues?: readonly string[];
  readonly replacement?: string;
}

export interface RedactionSummary {
  readonly applied: boolean;
  readonly rulesApplied: readonly string[];
  readonly redactedCount: number;
}

export type EvidenceArtifactRecord =
  | {
      readonly kind: EvidenceKind;
      readonly captureStatus: "captured";
      readonly relativePath: string;
      readonly contentHash: string;
      readonly byteSize: number;
    }
  | {
      readonly kind: EvidenceKind;
      readonly captureStatus: "unavailable";
      readonly reason: string;
    };

const DEFAULT_FIELDS = [
  "password",
  "passwd",
  "passcode",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
];
const DEFAULT_HEADERS = [
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
];

function normalizeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function redactStringValue(
  text: string,
  secretValues: readonly string[],
  replacement: string,
): { readonly value: string; readonly count: number } {
  let value = text;
  let count = 0;
  for (const secret of secretValues) {
    const parts = value.split(secret);
    if (parts.length > 1) {
      count += parts.length - 1;
      value = parts.join(replacement);
    }
  }
  return { value, count };
}

export function redactRecordData<T>(
  input: T,
  policy: RedactionPolicy = {},
): { readonly value: T; readonly summary: RedactionSummary } {
  const replacement = policy.replacement ?? "[REDACTED]";
  const fieldSet = new Set(
    [...DEFAULT_FIELDS, ...(policy.fields ?? [])].map(normalizeKey),
  );
  const headerSet = new Set(
    [...DEFAULT_HEADERS, ...(policy.headers ?? [])].map((h) => h.toLowerCase()),
  );
  const secretValues = orderedSecrets(policy.secretValues ?? []);
  const rules = new Set<string>();
  let redactedCount = 0;

  const visit = (node: unknown, keyHint?: string): unknown => {
    if (keyHint !== undefined) {
      const lower = keyHint.toLowerCase();
      if (headerSet.has(lower)) {
        if (node === replacement) {
          return replacement;
        }
        rules.add(`header:${lower}`);
        redactedCount += 1;
        return replacement;
      }
      if (fieldSet.has(normalizeKey(keyHint))) {
        if (node === replacement) {
          return replacement;
        }
        rules.add(`field:${keyHint}`);
        redactedCount += 1;
        return replacement;
      }
    }
    if (typeof node === "string") {
      const res = redactStringValue(node, secretValues, replacement);
      if (res.count > 0) {
        rules.add("secret-value");
        redactedCount += res.count;
      }
      return res.value;
    }
    if (Array.isArray(node)) {
      return node.map((item) => visit(item));
    }
    if (typeof node === "object" && node !== null) {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node)) {
        out[key] = visit(val, key);
      }
      return out;
    }
    return node;
  };

  const value = visit(input) as T;
  return {
    value,
    summary: {
      applied: true,
      rulesApplied: [...rules].sort(),
      redactedCount,
    },
  };
}

function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "item";
}

export function saveEvidenceArtifact(options: {
  readonly outputDir: string;
  readonly testId: string;
  readonly attemptNumber: number;
  readonly kind: EvidenceKind;
  readonly fileName: string;
  readonly content?: Buffer | string;
  readonly sourceFilePath?: string;
  readonly redactionPolicy?: RedactionPolicy;
  readonly maxBytes?: number;
}): EvidenceArtifactRecord {
  try {
    const maxBytes = options.maxBytes ?? MAX_EVIDENCE_ARTIFACT_BYTES;
    let bytes: Buffer;
    if (options.content !== undefined) {
      if (typeof options.content === "string") {
        if (Buffer.byteLength(options.content, "utf8") > maxBytes) {
          return {
            kind: options.kind,
            captureStatus: "unavailable",
            reason: `Evidence artifact exceeds max size of ${String(maxBytes)} bytes`,
          };
        }
        const redacted = redactRecordData(
          options.content,
          options.redactionPolicy,
        );
        bytes = Buffer.from(redacted.value, "utf8");
      } else {
        if (options.content.byteLength > maxBytes) {
          return {
            kind: options.kind,
            captureStatus: "unavailable",
            reason: `Evidence artifact exceeds max size of ${String(maxBytes)} bytes`,
          };
        }
        if (options.kind === "log") {
          const redacted = redactRecordData(
            options.content.toString("utf8"),
            options.redactionPolicy,
          );
          bytes = Buffer.from(redacted.value, "utf8");
        } else {
          bytes = options.content;
        }
      }
    } else if (options.sourceFilePath) {
      const fd = openSync(options.sourceFilePath, "r");
      let raw: Buffer;
      try {
        const stats = fstatSync(fd);
        if (!stats.isFile()) {
          return {
            kind: options.kind,
            captureStatus: "unavailable",
            reason: "Evidence source path must be a regular file",
          };
        }
        if (stats.size > maxBytes) {
          return {
            kind: options.kind,
            captureStatus: "unavailable",
            reason: `Evidence artifact exceeds max size of ${String(maxBytes)} bytes`,
          };
        }
        raw = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
      if (options.kind === "log") {
        const redacted = redactRecordData(
          raw.toString("utf8"),
          options.redactionPolicy,
        );
        bytes = Buffer.from(redacted.value, "utf8");
      } else {
        bytes = raw;
      }
    } else {
      return {
        kind: options.kind,
        captureStatus: "unavailable",
        reason: "No evidence content or source path was available",
      };
    }

    const trimmedFileName = options.fileName.trim();
    if (
      !trimmedFileName ||
      trimmedFileName === "." ||
      trimmedFileName === ".." ||
      trimmedFileName.includes("/") ||
      trimmedFileName.includes("\\") ||
      trimmedFileName.includes("\0")
    ) {
      return {
        kind: options.kind,
        captureStatus: "unavailable",
        reason:
          "Evidence fileName must be a plain file name without path separators",
      };
    }

    const relPath = path.posix.join(
      "evidence",
      safeSegment(options.testId),
      `attempt-${String(options.attemptNumber)}`,
      safeSegment(trimmedFileName),
    );
    const destPath = path.join(options.outputDir, ...relPath.split("/"));
    mkdirSync(path.dirname(destPath), { recursive: true });
    writeFileSync(destPath, bytes);

    return {
      kind: options.kind,
      captureStatus: "captured",
      relativePath: relPath,
      contentHash: sha256Hex(bytes),
      byteSize: bytes.byteLength,
    };
  } catch (error) {
    return {
      kind: options.kind,
      captureStatus: "unavailable",
      reason:
        error instanceof Error ? error.message : "Evidence capture failed",
    };
  }
}
