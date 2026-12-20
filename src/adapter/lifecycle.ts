import { randomUUID } from "node:crypto";
import type { ExecutionSummary, ResourceCleanupStatus } from "../execution";

export interface AdapterLifecycle {
  readonly resourceCleanup: ExecutionSummary["resourceCleanup"];
  readonly dataRestoration: ExecutionSummary["dataRestoration"];
}

interface AdapterAttemptLifecycle extends AdapterLifecycle {
  readonly attemptNumber: number;
  readonly diagnosticReference: string;
  readonly scenarios: readonly {
    readonly scenarioId: string;
    readonly cleanupStatus: ResourceCleanupStatus;
    readonly cleanupFailures: readonly string[];
    readonly workerStopped: boolean;
  }[];
}

export interface AdapterSummaryLifecycle extends AdapterLifecycle {
  readonly attempts: readonly AdapterAttemptLifecycle[];
}

export function unavailableExecutionSummary(): ExecutionSummary {
  // An unexpected engine failure provides no proof of completed cleanup.
  return {
    diagnosticReference: randomUUID(),
    status: "incomplete",
    resourceCleanup: {
      status: "unknown",
      failures: ["execution-evidence-unavailable"],
      browserProcessStopped: null,
      blockedTargetRequestCount: 0,
    },
    dataRestoration: { status: "unknown", operationPerformed: false },
    scenarios: [],
    attempts: [],
    attemptCount: 0,
  };
}

export function copyAdapterLifecycle(
  summary: AdapterLifecycle,
): AdapterLifecycle {
  return {
    resourceCleanup: {
      status: summary.resourceCleanup.status,
      failures: [...summary.resourceCleanup.failures],
      browserProcessStopped: summary.resourceCleanup.browserProcessStopped,
      blockedTargetRequestCount:
        summary.resourceCleanup.blockedTargetRequestCount,
    },
    dataRestoration: { ...summary.dataRestoration },
  };
}

export function mapAdapterLifecycle(
  summary: ExecutionSummary,
): AdapterSummaryLifecycle {
  return {
    ...copyAdapterLifecycle(summary),
    attempts: summary.attempts.map((attempt) => ({
      ...copyAdapterLifecycle(attempt),
      attemptNumber: attempt.attemptNumber,
      diagnosticReference: attempt.diagnosticReference,
      scenarios: attempt.scenarios.map((scenario) => ({
        scenarioId: scenario.scenarioId,
        cleanupStatus: scenario.cleanupStatus,
        cleanupFailures: [...scenario.cleanupFailures],
        workerStopped: scenario.workerStopped,
      })),
    })),
  };
}
