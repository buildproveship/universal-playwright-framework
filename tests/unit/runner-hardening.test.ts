// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises free-text masking, attempt cancellation, and real Node subprocess teardown without hosted services.
import { getEventListeners } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { redactSecrets } from "../../src/config/environments";
import { redactRecordData } from "../../src/local-report/redaction";
import {
  collectSensitiveValues,
  createSanitizingLineWriter,
  runCucumberProcess,
  sanitizeChildOutput,
} from "../../src/runner/cli";
import {
  executeReviewedScenarioAttempt,
  INTERNAL_DEADLINE,
} from "../../src/execution/attempt-runner";

it("masks longest matches first without corrupting short words", () => {
  const values = ["abcdef", "abcdef-tail", "a", "to", "12345", ""];
  const input = "a to 12345 abcdef-tail abcdef";
  const expected = "a to 12345 [REDACTED] [REDACTED]";
  expect(
    collectSensitiveValues({
      TOKEN: values[0],
      AUTH: values[1],
      KEY: "a",
      COOKIE: "to",
      PASSWORD: "12345",
    }),
  ).toEqual(["abcdef-tail", "abcdef"]);
  expect(redactSecrets(input, values)).toBe(expected);
  expect(sanitizeChildOutput(input, values)).toBe(expected);
  expect(
    redactRecordData(
      { message: input, password: "to" },
      { secretValues: values },
    ).value,
  ).toEqual({ message: expected, password: "[REDACTED]" });
});
it("only honors the internal deadline signal", async () => {
  for (const reason of [
    "run-timeout",
    "cleanup-unknown",
    Symbol("execution deadline"),
    INTERNAL_DEADLINE,
  ]) {
    const result = await executeReviewedScenarioAttempt({
      signal: AbortSignal.abort(reason),
    });
    expect(result.status).toBe(
      reason === INTERNAL_DEADLINE ? "timed_out" : "cancelled",
    );
  }
});
it("prevents pre-cancelled spawns and releases listeners on exit and abort", async () => {
  const root = mkdtempSync(join(tmpdir(), "runner-child-"));
  const marker = join(root, "started");
  try {
    const run = (
      signal: AbortSignal,
      source = "require('node:fs').writeFileSync('started','yes')",
    ) =>
      runCucumberProcess(
        ["-e", source],
        root,
        join(root, "report"),
        {},
        signal,
        10000,
      );
    expect((await run(AbortSignal.abort())).processExitCode).toBeNull();
    expect(existsSync(marker)).toBe(false);
    const controller = new AbortController();
    expect((await run(controller.signal)).processExitCode).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    const pending = run(controller.signal, "setInterval(()=>{},1000)");
    controller.abort();
    expect((await pending).processExitCode).toBeNull();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it.runIf(process.platform !== "win32")(
  "kills a TERM-resistant grandchild on cancellation",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "runner-group-"));
    try {
      const worker =
        "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync('pid',String(process.pid));setTimeout(()=>{},8000)";
      const source =
        "require('node:child_process').spawn(process.execPath,['-e'," +
        JSON.stringify(worker) +
        "],{stdio:'inherit'})";
      const controller = new AbortController();
      const pending = runCucumberProcess(
        ["-e", source],
        root,
        join(root, "report"),
        {},
        controller.signal,
        15000,
      );
      try {
        await vi.waitFor(
          () => {
            expect(existsSync(join(root, "pid"))).toBe(true);
          },
          { timeout: 10000 },
        );
      } finally {
        controller.abort();
      }
      const result = await pending;
      expect(result.processExitCode).toBeNull();
      expect(result.stopDiagnostic).toContain("cancelled");
      const pid = Number(readFileSync(join(root, "pid"), "utf8"));
      expect(pid).toBeGreaterThan(1);
      await vi.waitFor(
        () => {
          expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
        },
        { timeout: 3000 },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20000,
);
it("stops an unresponsive process at its deadline", async () => {
  const result = await runCucumberProcess(
    ["-e", "setTimeout(()=>{},8000)"],
    tmpdir(),
    "unused",
    {},
    undefined,
    100,
  );
  expect(result.stopDiagnostic).toContain("timed out");
  expect(result.processExitCode).toBeNull();
});
it("does not expose a suffix at the log buffer boundary", () => {
  const output: string[] = [];
  const writer = createSanitizingLineWriter(["abcdef", "abcdef-tail"], (text) =>
    output.push(text),
  );
  writer.push("x".repeat(65280) + "abcdef-tail" + "y".repeat(251));
  writer.push("discarded\nnext\n");
  writer.flush();
  expect(output.join("")).toBe("[REDACTED oversized line]\nnext\n");
});
