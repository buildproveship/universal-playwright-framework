// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises runRunner end-to-end with stubbed suite execution, checking exit codes 0/1/2, symlink/duplicate-run guards, summary.json output, and secret/query log sanitization.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectSensitiveValues,
  createSanitizingLineWriter,
  runRunner,
  sanitizeChildOutput,
} from "../../src/runner/cli";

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

  it("refuses symlinked RR_OUT_DIR and pre-existing RR_RUN_ID directories with exit code 2", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "pw-runner-guard-"));
    try {
      const realOut = path.join(base, "real-out");
      const symlinkOut = path.join(base, "link-out");
      mkdirSync(realOut);
      symlinkSync(realOut, symlinkOut);
      mkdirSync(path.join(realOut, "existing-run"));

      const stubDeps = {
        executeSuite: () =>
          Promise.resolve({
            processExitCode: 0,
            totals: { total: 1, passed: 1, failed: 0, skipped: 0 },
          }),
        stdout: () => undefined,
        stderr: () => undefined,
      };

      expect(
        await runRunner(
          {
            RR_BASE_URL: "http://127.0.0.1:9000",
            RR_RUN_ID: "new-run",
            RR_OUT_DIR: symlinkOut,
          },
          stubDeps,
        ),
      ).toBe(2);

      expect(
        await runRunner(
          {
            RR_BASE_URL: "http://127.0.0.1:9000",
            RR_RUN_ID: "existing-run",
            RR_OUT_DIR: realOut,
          },
          stubDeps,
        ),
      ).toBe(2);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("propagates child exit code 2 as config error and sanitizes secret tokens and query strings", async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "pw-runner-cli-"));
    try {
      const logs: string[] = [];
      const tokenCanary = ["tdm", "canary", "value", "96"].join("-");
      const shortToken = ["a", "b", "c"].join("");
      const secrets = collectSensitiveValues({
        TDM_TOKEN: tokenCanary,
        SHORT_KEY: shortToken,
        RR_SUITE: "smoke",
      });
      expect(secrets).toEqual([tokenCanary, shortToken]);
      expect(
        sanitizeChildOutput(
          `GET https://uat.example.test/reset/secret-token?token=${shortToken} failed with ${tokenCanary}`,
          secrets,
        ),
      ).toBe("GET https://uat.example.test/[REDACTED] failed with [REDACTED]");

      const streamed: string[] = [];
      const writer = createSanitizingLineWriter(secrets, (text) =>
        streamed.push(text),
      );
      writer.push(`prefix ${tokenCanary.slice(0, 6)}`);
      writer.push(`${tokenCanary.slice(6)} suffix\nnext ${shortToken}`);
      writer.flush();
      expect(streamed.join("")).toBe(
        "prefix [REDACTED] suffix\nnext [REDACTED]",
      );

      const code = await runRunner(
        {
          RR_BASE_URL: "http://127.0.0.1:9000/login",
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
      expect(logs.join("\n")).not.toContain(tokenCanary);
      const summary = JSON.parse(summaryRaw) as {
        exitCode: number;
        target: string;
        totals: { passed: number };
      };
      expect(summary.exitCode).toBe(0);
      expect(summary.target).toBe("http://127.0.0.1:9000");
      expect(summary.totals.passed).toBe(1);

      const exit2Code = await runRunner(
        {
          RR_BASE_URL: "http://127.0.0.1:9000",
          RR_SUITE: "smoke",
          RR_RUN_ID: "unit-exit2",
          RR_OUT_DIR: outDir,
        },
        {
          executeSuite: () =>
            Promise.resolve({
              processExitCode: 2,
              totals: { total: 0, passed: 0, failed: 0, skipped: 0 },
            }),
          stdout: (line) => logs.push(line),
          stderr: (line) => logs.push(line),
        },
      );
      expect(exit2Code).toBe(2);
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

  it("returns exit code 2 when writing summary.json fails on a read-only run directory", async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "pw-runner-ro-"));
    const errors: string[] = [];
    const runDir = path.join(outDir, "ro-run-1");
    try {
      const code = await runRunner(
        {
          RR_BASE_URL: "http://127.0.0.1:9000",
          RR_SUITE: "smoke",
          RR_RUN_ID: "ro-run-1",
          RR_OUT_DIR: outDir,
        },
        {
          executeSuite: (_config, targetRunDir) => {
            chmodSync(targetRunDir, 0o555);
            return Promise.resolve({
              processExitCode: 0,
              totals: { total: 1, passed: 1, failed: 0, skipped: 0 },
            });
          },
          stdout: () => undefined,
          stderr: (line) => errors.push(line),
        },
      );
      expect(code).toBe(2);
      expect(errors.join("\n")).toMatch(/Config error:/);
    } finally {
      chmodSync(runDir, 0o755);
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
