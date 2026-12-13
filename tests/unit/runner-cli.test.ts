// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises runRunner end-to-end with stubbed suite execution, checking exit codes 0/1/2, summary.json output, and secret log redaction.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runRunner } from "../../src/runner/cli";

describe("RRDPLAT-96 runner CLI entrypoint", () => {
  it("returns exit code 2 without running scenarios when config is invalid", async () => {
    let executed = false;
    const errors: string[] = [];
    const code = await runRunner(
      { RR_BASE_URL: "https://unapproved.example.com" },
      {
        executeSuite: () => {
          executed = true;
          return Promise.resolve({
            processExitCode: 0,
            totals: { total: 1, passed: 1, failed: 0, skipped: 0 },
          });
        },
        stdout: (line) => errors.push(line),
        stderr: (line) => errors.push(line),
      },
    );
    expect(code).toBe(2);
    expect(executed).toBe(false);
    expect(errors.join("\n")).toMatch(/Config error:/);
  });

  it("writes summary.json and never logs secret tokens or URL query parameters", async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "pw-runner-cli-"));
    try {
      const logs: string[] = [];
      const tokenCanary = ["tdm", "canary", "value", "96"].join("-");
      const queryCanary = ["query", "canary", "96"].join("-");
      const code = await runRunner(
        {
          RR_BASE_URL: `http://127.0.0.1:9000/login?token=${queryCanary}`,
          RR_SUITE: "smoke",
          RR_WORKERS: "1",
          RR_RUN_ID: "unit-run-1",
          RR_OUT_DIR: outDir,
          TDM_TOKEN: tokenCanary,
        },
        {
          executeSuite: () =>
            Promise.resolve({
              processExitCode: 0,
              totals: { total: 1, passed: 1, failed: 0, skipped: 0 },
            }),
          stdout: (line) => logs.push(line),
          stderr: (line) => logs.push(line),
        },
      );
      expect(code).toBe(0);
      const summaryRaw = readFileSync(
        path.join(outDir, "unit-run-1", "summary.json"),
        "utf8",
      );
      expect(summaryRaw).not.toContain(tokenCanary);
      expect(summaryRaw).not.toContain(queryCanary);
      expect(logs.join("\n")).not.toContain(tokenCanary);
      expect(logs.join("\n")).not.toContain(queryCanary);
      const summary = JSON.parse(summaryRaw) as {
        exitCode: number;
        target: string;
        totals: { passed: number };
      };
      expect(summary.exitCode).toBe(0);
      expect(summary.target).toBe("http://127.0.0.1:9000");
      expect(summary.totals.passed).toBe(1);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("returns exit code 1 and still writes summary.json when scenarios fail", async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "pw-runner-fail-"));
    try {
      const logs: string[] = [];
      const code = await runRunner(
        {
          RR_BASE_URL: "http://127.0.0.1:9000",
          RR_SUITE: "smoke",
          RR_RUN_ID: "unit-fail-1",
          RR_OUT_DIR: outDir,
        },
        {
          executeSuite: () =>
            Promise.resolve({
              processExitCode: 1,
              totals: { total: 2, passed: 1, failed: 1, skipped: 0 },
            }),
          stdout: (line) => logs.push(line),
          stderr: (line) => logs.push(line),
        },
      );
      expect(code).toBe(1);
      expect(logs.join("\n")).toContain("1 failed, exit 1");
      const summary = JSON.parse(
        readFileSync(path.join(outDir, "unit-fail-1", "summary.json"), "utf8"),
      ) as { exitCode: number };
      expect(summary.exitCode).toBe(1);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
