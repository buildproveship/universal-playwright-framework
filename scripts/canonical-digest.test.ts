// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: The RFC 8785 digest helper and the guard that no source hand-writes a canonical-JSON helper (RRDPLAT-207); it hashes synthetic values only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import canonicalize from "canonicalize";
import { digest } from "../src/validation/canonical-digest";
import { REPOSITORY_ROOT } from "../src/execution/reviewed-scenarios";

test("Given the same data built in a different key order, when digested, then the digests match", () => {
  assert.equal(
    digest({ version: 1, rows: [{ b: 2, a: 1 }] }),
    digest({ rows: [{ a: 1, b: 2 }], version: 1 }),
  );
});

test("Given a value, when digested, then the digest is SHA-256 of its RFC 8785 form from the canonicalize package", () => {
  const value = { z: 1e21, a: "€", m: [0.1, -0] };
  assert.equal(
    digest(value),
    createHash("sha256")
      .update(canonicalize(value) ?? "")
      .digest("hex"),
  );
  assert.throws(() => digest(undefined), /no JSON form/);
});

test("Given the framework source, then no file hand-writes a canonical-JSON helper", () => {
  const files = readdirSync(join(REPOSITORY_ROOT, "src"), {
    recursive: true,
  }).filter((name): name is string => String(name).endsWith(".ts"));
  const offenders = files.filter((name) =>
    /function\s+(canonicalize|canonicalJson|stableStringify)\b/.test(
      readFileSync(join(REPOSITORY_ROOT, "src", name), "utf8"),
    ),
  );
  assert.deepEqual(
    offenders,
    [],
    "Use digest from src/validation/canonical-digest.ts (the canonicalize package)",
  );
});
