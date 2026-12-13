// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-44 unavailable hosted check reporting, deliberate regression detection, and runbook presence/coverage.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPOSITORY_ROOT } from "../../src/execution/reviewed-scenarios";
import { reportUnavailableCheck } from "../../src/local-report/v1";

describe("BPSRUN-44 reproducible quality checks and runbook", () => {
  it("reports unavailable hosted checks with explicit blocker and owner action without claiming hosted certification", () => {
    const report = reportUnavailableCheck({
      checkName: "hosted-acceptance-rrdplat-12",
      blocker: "Hosted portal credentials are unavailable in standalone CI",
      requiredOwnerAction:
        "Run hosted verification in authorized BuildProveShip environment",
    });
    expect(report).toEqual({
      checkName: "hosted-acceptance-rrdplat-12",
      status: "unavailable",
      certifiesHosted: false,
      blocker: "Hosted portal credentials are unavailable in standalone CI",
      requiredOwnerAction:
        "Run hosted verification in authorized BuildProveShip environment",
    });
    expect(() =>
      reportUnavailableCheck({
        checkName: "x",
        blocker: " ",
        requiredOwnerAction: "y",
      }),
    ).toThrow(/require checkName, blocker, and requiredOwnerAction/);
  });

  it("ships docs/quality-checks-runbook.md covering setup, failure modes, and hosted boundaries", () => {
    const runbookPath = path.join(
      REPOSITORY_ROOT,
      "docs/quality-checks-runbook.md",
    );
    expect(existsSync(runbookPath)).toBe(true);
    const text = readFileSync(runbookPath, "utf8");
    expect(text).toContain("pnpm run check");
    expect(text).toContain("Timeout & cancellation");
    expect(text).toContain("Cleanup failure visibility");
    expect(text).toContain("never certify hosted acceptance");
  });
});
