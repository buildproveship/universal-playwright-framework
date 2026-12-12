import { readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import type { BrowserServer } from "playwright-core";
import { cleanupDiagnosticsSchema } from "./cleanup-diagnostics";
import { closeServer } from "./fixture-server";
import {
  MAX_CONCURRENT_SCENARIOS,
  MAX_EXECUTION_RETRIES,
  MAX_RUN_TIMEOUT_MS,
  MAX_SCENARIO_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  type ExecutionStatus,
} from "./limits";
import { stopBrowserServer } from "./process-control";
import type { ExecutionTestSeam } from "./test-seam";
import type {
  CleanupReport,
  ExecutionOptions,
  ResourceCleanupStatus,
  ScenarioExecutionResult,
  SingleExecutionSummary,
  WorkerPayload,
  WorkerStopReason,
} from "./types";

const DEFAULT_RUN_TIMEOUT_MS = 90_000;
const DEFAULT_SCENARIO_TIMEOUT_MS = 30_000;

export function validateOptions(
  options: ExecutionOptions,
  minimumRunTimeoutMs = MIN_TIMEOUT_MS,
): {
  readonly runTimeoutMs: number;
  readonly scenarioTimeoutMs: number;
  readonly concurrency: number;
  readonly retryCount: number;
} {
  const runTimeoutMs = options.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
  const scenarioTimeoutMs =
    options.scenarioTimeoutMs ?? DEFAULT_SCENARIO_TIMEOUT_MS;
  const concurrency = options.maxConcurrentScenarios ?? 1;
  const retryCount = options.retryCount ?? 0;
  const testAssertionMismatchAttempts =
    options.testSeam?.assertionMismatchAttempts ?? [];
  if (
    !Number.isSafeInteger(runTimeoutMs) ||
    runTimeoutMs < minimumRunTimeoutMs ||
    runTimeoutMs > MAX_RUN_TIMEOUT_MS ||
    !Number.isSafeInteger(scenarioTimeoutMs) ||
    scenarioTimeoutMs < MIN_TIMEOUT_MS ||
    scenarioTimeoutMs > MAX_SCENARIO_TIMEOUT_MS ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > MAX_CONCURRENT_SCENARIOS ||
    !Number.isSafeInteger(retryCount) ||
    retryCount < 0 ||
    retryCount > MAX_EXECUTION_RETRIES ||
    !Array.isArray(testAssertionMismatchAttempts) ||
    testAssertionMismatchAttempts.some(
      (attempt) =>
        !Number.isSafeInteger(attempt) ||
        attempt < 1 ||
        attempt > retryCount + 1,
    ) ||
    (testAssertionMismatchAttempts.length > 0 &&
      !options.scenarioIds?.includes("retry-assertion-flow"))
  ) {
    throw new RangeError("Synthetic execution limits are outside their bounds");
  }
  if (options.ownedLocalTarget) {
    const origin = new URL(options.ownedLocalTarget.origin);
    if (
      origin.protocol !== "http:" ||
      origin.hostname !== "127.0.0.1" ||
      !origin.port ||
      origin.origin !== options.ownedLocalTarget.origin ||
      options.scenarioIds?.length !== 1 ||
      options.scenarioIds[0] !== "local-demo-navigation" ||
      retryCount !== 0 ||
      concurrency !== 1
    ) {
      throw new RangeError(
        "Owned local execution is outside its reviewed boundary",
      );
    }
  } else if (options.scenarioIds?.includes("local-demo-navigation")) {
    throw new RangeError("Owned local target is required");
  }
  return { runTimeoutMs, scenarioTimeoutMs, concurrency, retryCount };
}

export function safeCleanupReport(
  reportPath: string,
): CleanupReport | undefined {
  try {
    const report = JSON.parse(
      readFileSync(reportPath, "utf8"),
    ) as Partial<CleanupReport>;
    if (
      !["confirmed", "failed", "unknown"].includes(String(report.status)) ||
      !Array.isArray(report.failures) ||
      report.failures.some(
        (failure) =>
          typeof failure !== "string" || !/^[a-z-]{1,48}$/.test(failure),
      )
    ) {
      return undefined;
    }
    if (report.diagnostics !== undefined) {
      const diagnostics = cleanupDiagnosticsSchema.safeParse(
        report.diagnostics,
      );
      if (
        !diagnostics.success ||
        diagnostics.data.some((item) => !report.failures?.includes(item.phase))
      )
        return undefined;
      return { ...report, diagnostics: diagnostics.data } as CleanupReport;
    }
    return report as CleanupReport;
  } catch {
    return undefined;
  }
}

export function workerEnvironment(
  payload: WorkerPayload,
  cleanupPath: string,
  testCleanupFailure: ExecutionTestSeam["cleanupFailure"],
  browserEndpoint: string,
  testAssertionMismatch: boolean,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SystemRoot",
    "WINDIR",
    "PLAYWRIGHT_BROWSERS_PATH",
    "LANG",
    "LC_ALL",
  ]) {
    if (process.env[name] !== undefined) {
      env[name] = process.env[name];
    }
  }
  env.CUCUMBER_STEP_TIMEOUT_MS = String(MAX_SCENARIO_TIMEOUT_MS);
  env.WEB_EXECUTION_PAYLOAD = JSON.stringify(payload);
  env.WEB_EXECUTION_CLEANUP_PATH = cleanupPath;
  env.WEB_EXECUTION_BROWSER_ENDPOINT = browserEndpoint;
  if (testAssertionMismatch) {
    env.WEB_EXECUTION_TEST_ASSERTION_MISMATCH = "1";
  }
  if (testCleanupFailure) {
    env.WEB_EXECUTION_TEST_CLEANUP_FAILURE = testCleanupFailure;
  }
  return env;
}

export function stoppedStatus(
  reason: WorkerStopReason,
  workerStopped: boolean,
): ExecutionStatus {
  if (reason === "scenario-timeout" || reason === "run-timeout") {
    return "timed_out";
  }
  return reason === "cancelled" && workerStopped ? "cancelled" : "failed";
}

export function aggregateCleanup(
  results: readonly ScenarioExecutionResult[],
  runFailures: readonly string[],
): ResourceCleanupStatus {
  if (
    results.some((result) => result.cleanupStatus === "failed") ||
    runFailures.includes("temporary-report-cleanup")
  ) {
    return "failed";
  }
  if (
    results.some((result) => result.cleanupStatus === "unknown") ||
    runFailures.length > 0
  ) {
    return "unknown";
  }
  return "confirmed";
}

export function summary(
  diagnosticReference: string,
  status: ExecutionStatus,
  scenarios: readonly ScenarioExecutionResult[],
  cleanupStatus: ResourceCleanupStatus,
  cleanupFailures: readonly string[] = [],
  browserProcessStopped: boolean | null = null,
  blockedTargetRequestCount = 0,
): SingleExecutionSummary {
  return {
    diagnosticReference,
    status,
    resourceCleanup: {
      status: cleanupStatus,
      failures: cleanupFailures,
      browserProcessStopped,
      blockedTargetRequestCount,
    },
    dataRestoration: { status: "unknown", operationPerformed: false },
    scenarios,
  };
}

export async function cleanupAttemptResources(input: {
  readonly browserServer: BrowserServer | undefined;
  readonly browserLaunchUncertain: boolean;
  readonly server: Server | undefined;
  readonly serverSockets: Set<Socket>;
  readonly redirectServer: Server | undefined;
  readonly redirectSockets: Set<Socket>;
  readonly temporaryDirectory: string | undefined;
  readonly cleanupFailures: string[];
  readonly testSeam?: ExecutionTestSeam;
}): Promise<boolean | null> {
  let browserProcessStopped: boolean | null = null;
  if (input.browserServer) {
    try {
      const browserStop = await stopBrowserServer(
        input.browserServer,
        input.testSeam?.cleanupFailure === "server-pending",
        input.testSeam?.cleanupFailure === "browser-state-unknown",
      );
      browserProcessStopped = browserStop.stopped;
      if (!browserStop.stopped) {
        input.cleanupFailures.push("browser-process-state-unknown");
      }
    } catch {
      browserProcessStopped = false;
      input.cleanupFailures.push("browser-process-state-unknown");
    }
  } else if (input.browserLaunchUncertain) {
    input.cleanupFailures.push("browser-launch-state-unknown");
  }
  try {
    const fixtureServer = await closeServer(
      input.server,
      input.serverSockets,
      input.testSeam?.cleanupFailure === "server-pending",
    );
    if (!fixtureServer.closed) {
      input.cleanupFailures.push("fixture-server-state-unknown");
    }
  } catch {
    input.cleanupFailures.push("fixture-server-close");
  }
  try {
    const redirectClose = await closeServer(
      input.redirectServer,
      input.redirectSockets,
    );
    if (!redirectClose.closed) {
      input.cleanupFailures.push("redirect-server-state-unknown");
    }
  } catch {
    input.cleanupFailures.push("redirect-server-close");
  }
  if (input.temporaryDirectory) {
    try {
      rmSync(input.temporaryDirectory, { recursive: true });
    } catch {
      input.cleanupFailures.push("temporary-report-cleanup");
    }
  }
  return browserProcessStopped;
}
