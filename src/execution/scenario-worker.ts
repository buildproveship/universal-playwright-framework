import { spawn } from "node:child_process";
import path from "node:path";
import { cucumberScenarioEvidence } from "./cucumber-report";
import { safeCleanupReport, stoppedStatus, workerEnvironment } from "./options";
import { OWNED_EVIDENCE_ID, readOwnedEvidence } from "./owned-evidence";
import { terminateOwnedProcess, waitForChildExit } from "./process-control";
import { REPOSITORY_ROOT, runtimePackagePath } from "./reviewed-scenarios";
import type { ExecutionTestSeam } from "./test-seam";
import type {
  ScenarioExecutionResult,
  WorkerPayload,
  WorkerStopReason,
} from "./types";

const CUCUMBER_BIN = path.join(
  path.dirname(runtimePackagePath("@cucumber/cucumber")),
  "bin/cucumber.js",
);
const CUCUMBER_CONFIG = "cucumber-execution.json";

export async function executeScenario(
  scenarioId: string,
  payload: WorkerPayload,
  temporaryDirectory: string,
  browserEndpoint: string,
  timeoutMs: number,
  runSignal: AbortSignal,
  testCleanupFailure: ExecutionTestSeam["cleanupFailure"],
  testAssertionMismatch: boolean,
): Promise<ScenarioExecutionResult> {
  const reportPath = path.join(temporaryDirectory, `${scenarioId}.json`);
  const cleanupPath = path.join(
    temporaryDirectory,
    `${scenarioId}.cleanup.json`,
  );
  const child = spawn(
    process.execPath,
    [
      CUCUMBER_BIN,
      "--config",
      CUCUMBER_CONFIG,
      "--tags",
      `@scenario-id=${scenarioId}`,
      "--format",
      `json:${reportPath}`,
      ...(scenarioId === OWNED_EVIDENCE_ID
        ? [
            "--format",
            `${path.join(REPOSITORY_ROOT, "dist/cucumber/src/execution/owned-evidence-formatter.js")}:${reportPath}.completed`,
          ]
        : []),
      "--strict",
    ],
    {
      cwd: REPOSITORY_ROOT,
      detached: process.platform !== "win32",
      stdio: "ignore",
      env: workerEnvironment(
        payload,
        cleanupPath,
        testCleanupFailure,
        browserEndpoint,
        testAssertionMismatch,
      ),
    },
  );
  const spawned = new Promise<boolean>((resolve) => {
    child.once("spawn", () => {
      resolve(true);
    });
    child.once("error", () => {
      resolve(false);
    });
  });
  let resolveTermination: ((terminated: boolean) => void) | undefined;
  const terminationCompleted = new Promise<boolean>((resolve) => {
    resolveTermination = resolve;
  });
  let stopReason: WorkerStopReason | undefined;
  let termination: Promise<boolean> | undefined;
  const requestStop = (reason: WorkerStopReason): void => {
    if (stopReason || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    stopReason = reason;
    termination = spawned.then((didSpawn) =>
      didSpawn ? terminateOwnedProcess(child) : true,
    );
    void termination.then(
      (terminated) => resolveTermination?.(terminated),
      () => resolveTermination?.(false),
    );
  };
  const timeout = setTimeout(() => {
    requestStop("scenario-timeout");
  }, timeoutMs);
  const onRunAbort = (): void => {
    requestStop(
      runSignal.reason === "run-timeout"
        ? "run-timeout"
        : runSignal.reason === "cleanup-unknown"
          ? "cleanup-unknown"
          : "cancelled",
    );
  };
  runSignal.addEventListener("abort", onRunAbort);
  if (runSignal.aborted) {
    onRunAbort();
  }
  const completionPromise = new Promise<{
    readonly code: number | null;
    readonly spawnFailed: boolean;
  }>((resolve) => {
    child.once("error", () => {
      resolve({ code: null, spawnFailed: true });
    });
    child.once("exit", (code) => {
      resolve({ code, spawnFailed: false });
    });
  });
  const outcome = await Promise.race([
    completionPromise.then((completion) => ({ completion })),
    terminationCompleted.then((terminated) => ({ terminated })),
  ]);
  clearTimeout(timeout);
  runSignal.removeEventListener("abort", onRunAbort);
  if ("terminated" in outcome || stopReason) {
    const terminated =
      "terminated" in outcome
        ? outcome.terminated
        : termination
          ? await termination
          : true;
    const workerStopped = terminated && (await waitForChildExit(child, 500));
    return {
      scenarioId,
      status: stoppedStatus(stopReason ?? "cleanup-unknown", workerStopped),
      cleanupStatus: "unknown",
      cleanupFailures: [
        workerStopped
          ? "owned-process-terminated"
          : "owned-process-state-unknown",
      ],
      workerStopped,
    };
  }
  const completion = outcome.completion;
  if (completion.spawnFailed) {
    return {
      scenarioId,
      status: "incomplete",
      cleanupStatus: "unknown",
      cleanupFailures: ["worker-start"],
      workerStopped: true,
    };
  }

  const cleanup = safeCleanupReport(cleanupPath);
  const cucumber =
    cucumberScenarioEvidence(reportPath, scenarioId) ??
    readOwnedEvidence(`${reportPath}.completed`, scenarioId);
  const scenarioPassed = cucumber
    ? cucumber.steps.every((step) => step.status === "passed")
    : undefined;
  const status =
    scenarioPassed === undefined
      ? "incomplete"
      : completion.code === 0 &&
          scenarioPassed &&
          cleanup?.status === "confirmed"
        ? "passed"
        : "failed";
  return {
    scenarioId,
    status,
    ...(cucumber ? { cucumber } : {}),
    cleanupStatus: cleanup?.status ?? "unknown",
    cleanupFailures: cleanup?.failures ?? ["cleanup-evidence-missing"],
    ...(cleanup?.diagnostics
      ? { cleanupDiagnostics: cleanup.diagnostics }
      : {}),
    workerStopped: true,
  };
}
