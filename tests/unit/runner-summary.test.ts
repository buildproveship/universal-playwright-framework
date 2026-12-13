// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Validates Cucumber JSON result parsing, origin-only summary formatting, and 0/1/2 exit-code mapping including skipped runs and child exit propagation.
import { describe, expect, it } from "vitest";
import {
  buildSummary,
  exitCodeFor,
  parseCucumberJsonReport,
} from "../../src/runner/summary";

describe("RRDPLAT-96 runner summary and exit codes", () => {
  it("counts passed, failed, and skipped scenarios while ignoring backgrounds", () => {
    const totals = parseCucumberJsonReport(
      JSON.stringify([
        {
          elements: [
            { type: "background", steps: [{ result: { status: "passed" } }] },
            {
              type: "scenario",
              steps: [
                { result: { status: "passed" } },
                { result: { status: "passed" } },
              ],
            },
            {
              type: "scenario",
              steps: [
                { result: { status: "passed" } },
                { result: { status: "failed" } },
              ],
            },
            {
              type: "scenario",
              steps: [{ result: { status: "skipped" } }],
            },
          ],
        },
      ]),
    );
    expect(totals).toEqual({ total: 3, passed: 1, failed: 1, skipped: 1 });
    expect(exitCodeFor(totals)).toBe(1);
    expect(exitCodeFor({ total: 2, passed: 1, failed: 0, skipped: 1 })).toBe(1);
    expect(exitCodeFor({ total: 1, passed: 1, failed: 0, skipped: 0 })).toBe(0);
    expect(exitCodeFor({ total: 1, passed: 1, failed: 0, skipped: 0 }, 1)).toBe(
      1,
    );
    expect(
      exitCodeFor({ total: 1, passed: 1, failed: 0, skipped: 0 }, null),
    ).toBe(1);
    expect(exitCodeFor({ total: 1, passed: 1, failed: 0, skipped: 0 }, 2)).toBe(
      2,
    );
    expect(exitCodeFor({ total: 0, passed: 0, failed: 0, skipped: 0 })).toBe(1);
    expect(exitCodeFor("config-error")).toBe(2);
  });

  it("writes origin-only target URLs and propagates non-zero child status in summary.json", () => {
    const summary = buildSummary({
      runId: "run-123",
      target: new URL("https://uat.buildproveship.com/app"),
      suite: "regression",
      workers: 2,
      totals: { total: 2, passed: 2, failed: 0, skipped: 0 },
      durationMs: 420,
      processExitCode: 0,
    });
    expect(summary.target).toBe("https://uat.buildproveship.com");
    expect(summary.exitCode).toBe(0);
    expect(summary.artifacts).toEqual({
      junit: "junit.xml",
      cucumberJson: "cucumber-report.json",
      allureResultsDir: "allure-results",
      tracesDir: "traces",
      videosDir: "videos",
    });

    const mismatchedExit = buildSummary({
      runId: "run-124",
      target: new URL("https://uat.buildproveship.com/app"),
      suite: "regression",
      workers: 2,
      totals: { total: 2, passed: 2, failed: 0, skipped: 0 },
      durationMs: 420,
      processExitCode: 1,
    });
    expect(mismatchedExit.exitCode).toBe(1);

    const signalExit = buildSummary({
      runId: "run-125",
      target: new URL("https://uat.buildproveship.com/app"),
      suite: "regression",
      workers: 2,
      totals: { total: 2, passed: 2, failed: 0, skipped: 0 },
      durationMs: 420,
      processExitCode: null,
    });
    expect(signalExit.exitCode).toBe(1);
  });
});
