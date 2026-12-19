import { createHash } from "node:crypto";
import canonicalize from "canonicalize";

/** SHA-256 hex digest of raw UTF-8 text or bytes. */
export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * SHA-256 hex digest of the RFC 8785 (JSON Canonicalization Scheme) form of `value`, from the `canonicalize` package
 * (RRDPLAT-207): equal data gives the same digest whatever order its keys were built in. Hashes plain projected data
 * only; never call it with raw caller input.
 */
export function digest(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined) throw new TypeError("Value has no JSON form");
  return sha256Hex(text);
}
