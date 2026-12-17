import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import pRetry from "p-retry";
import {
  executeReviewedScenarioAttempt,
  INTERNAL_DEADLINE,
} from "./attempt-runner";
import type { ExecutionStatus } from "./limits";
import { summary, validateOptions } from "./options";
import type {
  ExecutionAttemptSummary,
  ExecutionOptions,
  ExecutionSummary,
} from "./types";

export type { CleanupDiagnostic } from "./cleanup-diagnostics";
export type {
  CucumberScenarioEvidence,
  CucumberStepStatus,
} from "./cucumber-report";
export { makeFixtureInput } from "./fixture-server";
export {
  EXECUTION_STATUSES,
  MAX_CONCURRENT_SCENARIOS,
  MAX_EXECUTION_RETRIES,
  MAX_EXECUTION_SCENARIOS,
  MAX_RUN_TIMEOUT_MS,
  MAX_SCENARIO_TIMEOUT_MS,
  type ExecutionStatus,
} from "./limits";
export {
  resolveWindowsTaskkill,
  terminateWindowsProcessTree,
} from "./process-control";
export type {
  ExecutionAttemptSummary,
  ExecutionOptions,
  ExecutionSummary,
  ResourceCleanupStatus,
  ScenarioExecutionResult,
} from "./types";

class RetryAttemptError extends Error {
  constructor() {
    super("Retryable synthetic scenario failure");
    this.name = "RetryAttemptError";
  }
}

export async function executeReviewedScenarios(
  options: ExecutionOptions = {},
): Promise<ExecutionSummary> {
  const { runTimeoutMs, retryCount } = validateOptions(options);
  const now = options.testSeam?.now ?? (() => performance.now());
  const deadline = now() + runTimeoutMs;
  const runController = new AbortController();
  const onAbort = (): void => {
    runController.abort("cancelled");
  };
  options.signal?.addEventListener("abort", onAbort);
  if (options.signal?.aborted) {
    onAbort();
  }
  const deadlineTimer = setTimeout(() => {
    runController.abort(INTERNAL_DEADLINE);
  }, runTimeoutMs);
  const attempts: ExecutionAttemptSummary[] = [];
  let finalStatusOverride: ExecutionStatus | undefined;

  try {
    await pRetry(
      async (attemptNumber) => {
        if (attemptNumber > 1 && runController.signal.aborted) {
          finalStatusOverride =
            runController.signal.reason === INTERNAL_DEADLINE
              ? "timed_out"
              : "cancelled";
          return;
        }
        const remainingMs = Math.floor(deadline - now());
        if (remainingMs <= 0) {
          finalStatusOverride = "timed_out";
          return;
        }
        const result = await executeReviewedScenarioAttempt(
          {
            ...options,
            runTimeoutMs: Math.min(runTimeoutMs, remainingMs),
            signal: runController.signal,
          },
          attemptNumber,
        );
        attempts.push({
          ...result,
          attemptNumber,
        });

        const canRetry =
          result.status === "failed" &&
          result.resourceCleanup.status === "confirmed" &&
          result.scenarios.every(
            (scenario) =>
              scenario.cleanupStatus === "confirmed" &&
              ["passed", "failed"].includes(scenario.status),
          ) &&
          attemptNumber <= retryCount;
        if (!canRetry) {
          return;
        }
        if (options.signal?.aborted || runController.signal.aborted) {
          finalStatusOverride =
            runController.signal.reason === INTERNAL_DEADLINE
              ? "timed_out"
              : "cancelled";
          return;
        }
        if (now() >= deadline) {
          finalStatusOverride = "timed_out";
          return;
        }
        throw new RetryAttemptError();
      },
      {
        retries: retryCount,
        factor: 1,
        minTimeout: 0,
        maxTimeout: 0,
      },
    ).catch((error: unknown) => {
      if (!(error instanceof RetryAttemptError)) {
        throw error;
      }
    });
  } finally {
    clearTimeout(deadlineTimer);
    options.signal?.removeEventListener("abort", onAbort);
  }

  const lastAttempt = attempts.at(-1);
  const lastResult =
    lastAttempt ??
    summary(
      randomUUID(),
      finalStatusOverride ?? "timed_out",
      [],
      "not_required",
    );
  const status =
    finalStatusOverride ??
    (lastAttempt?.status === "passed" && attempts.length > 1
      ? "passed_after_retry"
      : (lastAttempt?.status ?? "timed_out"));
  const scenarios =
    status === "passed_after_retry"
      ? lastResult.scenarios.map((scenario) =>
          scenario.status === "passed"
            ? { ...scenario, status: "passed_after_retry" as const }
            : scenario,
        )
      : lastResult.scenarios;

  return {
    diagnosticReference: lastResult.diagnosticReference,
    status,
    resourceCleanup: lastResult.resourceCleanup,
    dataRestoration: lastResult.dataRestoration,
    scenarios,
    attemptCount: attempts.length,
    attempts,
  };
}
