import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  REPOSITORY_ROOT,
  runtimeManifestDigestInput,
  runtimePackagePath,
} from "../execution/reviewed-scenarios";

// Candidate only until independent implementation review explicitly updates it.
export const IMPORTED_IMPLEMENTATION_REVISION =
  "4df919cd8a1a636d53df4fa69d990c72f49288b47a0a8891ad4a6bd304e27fea";
export function calculateImportedImplementationRevision(): string {
  const digest = createHash("sha256");
  digest
    .update("package.json#runtime")
    .update("\0")
    .update(runtimeManifestDigestInput())
    .update("\0");
  for (const file of [
    "src/adapter/imported-review.ts",
    "dist/cucumber/src/adapter/imported-review.js",
    "src/adapter/imported-v1.ts",
    "dist/cucumber/src/adapter/imported-v1.js",
    "src/execution/reviewed-scenarios.ts",
    "dist/cucumber/src/execution/reviewed-scenarios.js",
    "src/execution/runtime-login-browser.ts",
    "dist/cucumber/src/execution/runtime-login-browser.js",
    "src/input-preparation/runtime-login.ts",
    "dist/cucumber/src/input-preparation/runtime-login.js",
  ]) {
    let contents = readFileSync(path.join(REPOSITORY_ROOT, file), "utf8");
    if (file.includes("adapter/imported-review"))
      contents = contents.replace(
        IMPORTED_IMPLEMENTATION_REVISION,
        "<reviewed-imported-implementation>",
      );
    digest.update(file).update("\0").update(contents).update("\0");
  }
  for (const dependency of [
    "@playwright/test",
    "playwright",
    "playwright-core",
    "zod",
  ])
    digest
      .update(dependency)
      .update(readFileSync(runtimePackagePath(dependency)));
  return digest.digest("hex");
}
export function getImportedImplementationReview(): string {
  if (
    calculateImportedImplementationRevision() !==
    IMPORTED_IMPLEMENTATION_REVISION
  )
    throw new Error("Imported implementation review unavailable");
  return IMPORTED_IMPLEMENTATION_REVISION;
}
export async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Admission unavailable"));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
