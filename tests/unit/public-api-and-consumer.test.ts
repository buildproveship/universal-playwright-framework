// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-42 clean-project subpath exports without BuildProveShip network access and verifies the public API surface guard fails if any declared export is removed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  verifyPublicApiSurface,
  type PublicApiSurfaceSpec,
} from "../../src/boundaries/public-api";
import { REPOSITORY_ROOT } from "../../src/execution/reviewed-scenarios";

describe("BPSRUN-42 public API surface and clean-project compatibility", () => {
  it("verifies all declared subpath exports exist and require no BuildProveShip dependencies", () => {
    const spec = JSON.parse(
      readFileSync(
        path.join(REPOSITORY_ROOT, "public-api-surface.json"),
        "utf8",
      ),
    ) as PublicApiSurfaceSpec;
    const result = verifyPublicApiSurface(REPOSITORY_ROOT, spec);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("fails the guard when a declared export or peerDependency is removed or broken", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-public-api-"));
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          dependencies: { "@cucumber/cucumber": "13.3.0" },
          exports: {},
        }),
      );
      const spec = JSON.parse(
        readFileSync(
          path.join(REPOSITORY_ROOT, "public-api-surface.json"),
          "utf8",
        ),
      ) as PublicApiSurfaceSpec;
      const result = verifyPublicApiSurface(dir, spec);
      expect(result.ok).toBe(false);
      expect(result.errors.length).toBeGreaterThan(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
