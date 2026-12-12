// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Verifies the BPSRUN-34 core boundary guard passes on the real repository and rejects synthetic core files importing forbidden platform or connector modules.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditCoreBoundary } from "../../src/boundaries/core-boundary";
import { REPOSITORY_ROOT } from "../../src/execution/reviewed-scenarios";

describe("BPSRUN-34 core boundary guard", () => {
  it("passes on the repository core entries", () => {
    const report = auditCoreBoundary(REPOSITORY_ROOT);
    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.checkedFiles).toBeGreaterThan(0);
  });

  it("fails when a core module imports a platform package or portal connector", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-core-boundary-"));
    try {
      mkdirSync(path.join(dir, "src/config"), { recursive: true });
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          dependencies: { "@buildproveship/test-management": "^1.0.0" },
        }),
      );
      writeFileSync(
        path.join(dir, "src/config/bad.ts"),
        [
          'import { x } from "@buildproveship/test-management";',
          'import { c } from "../connector/v1";',
          "export { x, c };",
        ].join("\n"),
      );
      const report = auditCoreBoundary(dir);
      expect(report.ok).toBe(false);
      expect(report.violations.length).toBeGreaterThanOrEqual(3);
      expect(report.violations.some((v) => v.file === "package.json")).toBe(
        true,
      );
      expect(
        report.violations.some((v) => v.specifier === "../connector/v1"),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
