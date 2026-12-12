import type { CleanupDiagnostic } from "./cleanup-diagnostics";
import type { CucumberScenarioEvidence } from "./cucumber-report";
import type { ExecutionStatus } from "./limits";
import type { OwnedLocalLabels } from "./owned-local-labels";
import type { ExecutionTestSeam } from "./test-seam";
import type { PreparedInputDescriptor } from "../input-preparation";

export type ResourceCleanupStatus =
  "not_required" | "confirmed" | "failed" | "unknown";

export type WorkerStopReason =
  "scenario-timeout" | "run-timeout" | "cancelled" | "cleanup-unknown";

export interface ScenarioExecutionResult {
  readonly scenarioId: string;
  readonly status: ExecutionStatus;
  readonly cucumber?: CucumberScenarioEvidence;
  readonly cleanupStatus: ResourceCleanupStatus;
  readonly cleanupFailures: readonly string[];
  readonly cleanupDiagnostics?: readonly CleanupDiagnostic[];
  readonly workerStopped: boolean;
}

export interface ExecutionSummary {
  readonly diagnosticReference: string;
  readonly status: ExecutionStatus;
  readonly resourceCleanup: {
    readonly status: ResourceCleanupStatus;
    readonly failures: readonly string[];
    readonly browserProcessStopped: boolean | null;
    readonly blockedTargetRequestCount: number;
  };
  readonly dataRestoration: {
    readonly status: "unknown";
    readonly operationPerformed: false;
  };
  readonly scenarios: readonly ScenarioExecutionResult[];
  readonly attemptCount: number;
  readonly attempts: readonly ExecutionAttemptSummary[];
}

export interface SingleExecutionSummary {
  readonly diagnosticReference: string;
  readonly status: ExecutionStatus;
  readonly resourceCleanup: ExecutionSummary["resourceCleanup"];
  readonly dataRestoration: ExecutionSummary["dataRestoration"];
  readonly scenarios: readonly ScenarioExecutionResult[];
}

export interface ExecutionAttemptSummary extends SingleExecutionSummary {
  readonly attemptNumber: number;
}

export interface ExecutionOptions {
  readonly scenarioIds?: readonly string[];
  /** Trusted local composition only; public callers use adapter/v2. */
  readonly ownedLocalTarget?: {
    readonly origin: string;
    readonly labels?: Partial<OwnedLocalLabels>;
  };
  readonly browserExecutablePath?: string;
  readonly authorizationExpiresAt?: number;
  readonly beforeBrowserAcquire?: () => Promise<void>;
  readonly runTimeoutMs?: number;
  readonly scenarioTimeoutMs?: number;
  readonly maxConcurrentScenarios?: number;
  readonly retryCount?: number;
  readonly signal?: AbortSignal;
  /** Test-only fault injection; never set by production callers. */
  readonly testSeam?: ExecutionTestSeam;
  readonly onBrowserProcessStarted?: (pid: number) => void;
}

export interface WorkerPayload {
  readonly scenario: {
    readonly id: string;
    readonly values: PreparedInputDescriptor["scenarios"][number]["values"];
  };
  readonly environment: PreparedInputDescriptor["environment"];
  readonly redirectTargetUrl: string;
  readonly ownedLocalLabels?: Partial<OwnedLocalLabels>;
}

export interface CleanupReport {
  readonly diagnostics?: readonly CleanupDiagnostic[];
  readonly status: ResourceCleanupStatus;
  readonly failures: readonly string[];
}
