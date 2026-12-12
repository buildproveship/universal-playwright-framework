import { readFileSync } from "node:fs";
import path from "node:path";
import {
  verifyPublicApiSurface,
  type PublicApiSurfaceSpec,
} from "../src/boundaries/public-api";
import { REPOSITORY_ROOT } from "../src/execution/reviewed-scenarios";

function main(): void {
  const spec = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "public-api-surface.json"), "utf8"),
  ) as PublicApiSurfaceSpec;
  const result = verifyPublicApiSurface(REPOSITORY_ROOT, spec);
  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`Public API check failed: ${err}\n`);
    }
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `Public API surface check passed (${String(Object.keys(spec.exports).length)} entry points verified).\n`,
  );
}

main();
