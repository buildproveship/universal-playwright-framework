import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import PQueue from "p-queue";
import { chromium, type BrowserServer } from "playwright-core";
import { prepareScenarioInputs } from "../input-preparation";
import { selectApprovedScenarios } from "../validation/scenario-selector";
import { makeFixtureInput, startFixtureServer } from "./fixture-server";
import { MAX_EXECUTION_SCENARIOS, type ExecutionStatus } from "./limits";
import {
  aggregateCleanup,
  cleanupAttemptResources,
  summary,
  validateOptions,
} from "./options";
import {
  loadReviewedScenarios,
  reviewedFixturePolicy,
} from "./reviewed-scenarios";
import { executeScenario } from "./scenario-worker";
import type {
  ExecutionOptions,
  ResourceCleanupStatus,
  ScenarioExecutionResult,
  SingleExecutionSummary,
  WorkerPayload,
} from "./types";

export async function executeReviewedScenarioAttempt(
  options: ExecutionOptions = {},
  attemptNumber = 1,
): Promise<SingleExecutionSummary> {
  const { runTimeoutMs, scenarioTimeoutMs, concurrency } = validateOptions(
    options,
    1,
  );
  const diagnosticReference = randomUUID();
  const runController = new AbortController();
  const runTimer = setTimeout(() => {
    runController.abort("run-timeout");
  }, runTimeoutMs);
  const onAbort = (): void => {
    runController.abort(
      options.signal?.reason === "run-timeout"
        ? "run-timeout"
        : options.signal?.reason === "cleanup-unknown"
          ? "cleanup-unknown"
          : "cancelled",
    );
  };
  options.signal?.addEventListener("abort", onAbort);
  if (options.signal?.aborted) {
    onAbort();
  }

  const results: ScenarioExecutionResult[] = [];
  const cleanupFailures: string[] = [];
  let server: Server | undefined;
  let serverSockets = new Set<Socket>();
  let redirectServer: Server | undefined;
  let redirectSockets = new Set<Socket>();
  let blockedTargetRequestCount: (() => number) | undefined;
  let browserServer: BrowserServer | undefined;
  let browserProcessStopped: boolean | null;
  let browserLaunchUncertain = false;
  // Flags set in callbacks and catch blocks; read afresh where the type checker cannot see that.
  const runAborted = (): boolean => runController.signal.aborted;
  const isBrowserLaunchUncertain = (): boolean => browserLaunchUncertain;
  let resourcesAcquired = false;
  let temporaryDirectory: string | undefined;
  let status: ExecutionStatus;
  let queue: PQueue | undefined;
  const clearQueue = (): void => {
    queue?.clear();
  };
  runController.signal.addEventListener("abort", clearQueue, { once: true });

  try {
    if (runController.signal.aborted) {
      status =
        runController.signal.reason === "run-timeout"
          ? "timed_out"
          : "cancelled";
      return summary(diagnosticReference, status, results, "not_required");
    }
    const { approval, validation } = await loadReviewedScenarios();
    const filters = options.scenarioIds
      ? { scenarioIds: options.scenarioIds }
      : { tags: ["@web-safe-execution-S01"] };
    const selection = selectApprovedScenarios(validation, approval, filters);
    if (
      !selection.runnable ||
      selection.scenarios.length > MAX_EXECUTION_SCENARIOS
    ) {
      return summary(
        diagnosticReference,
        "incomplete",
        results,
        "not_required",
      );
    }
    if (runAborted()) {
      return summary(
        diagnosticReference,
        runController.signal.reason === "run-timeout"
          ? "timed_out"
          : "cancelled",
        results,
        "not_required",
      );
    }

    if (
      options.authorizationExpiresAt !== undefined &&
      options.authorizationExpiresAt <= Date.now()
    ) {
      throw new Error("Execution approval expired");
    }
    const localRuntime = options.ownedLocalTarget
      ? {
          ...options.ownedLocalTarget,
          server: undefined,
          sockets: new Set<Socket>(),
          redirectServer: undefined,
          redirectSockets: new Set<Socket>(),
          redirectTargetUrl: "http://127.0.0.1:1/blocked",
          blockedTargetRequestCount: () => 0,
        }
      : await startFixtureServer();
    server = localRuntime.server;
    serverSockets = localRuntime.sockets;
    redirectServer = localRuntime.redirectServer;
    redirectSockets = localRuntime.redirectSockets;
    blockedTargetRequestCount = localRuntime.blockedTargetRequestCount;
    resourcesAcquired = !options.ownedLocalTarget;
    const selectedIds = selection.scenarios.map((scenario) => scenario.id);
    const descriptor = prepareScenarioInputs(
      makeFixtureInput(selectedIds, localRuntime.origin),
      validation,
      approval,
      reviewedFixturePolicy,
      filters,
    );
    if (options.ownedLocalTarget) {
      (
        descriptor.environment as { initialTargetUrl: string }
      ).initialTargetUrl = `${localRuntime.origin}/`;
    }
    temporaryDirectory = mkdtempSync(
      path.join(tmpdir(), `rrdweb4-${diagnosticReference}-`),
    );
    await options.beforeBrowserAcquire?.();
    if (
      runAborted() ||
      (options.authorizationExpiresAt !== undefined &&
        options.authorizationExpiresAt <= Date.now())
    ) {
      throw new Error("Execution approval unavailable");
    }
    try {
      resourcesAcquired = true;
      browserServer = await chromium.launchServer({
        host: "127.0.0.1",
        headless: true,
        executablePath: options.browserExecutablePath,
        timeout: 10_000,
      });
      const browserProcessId = browserServer.process().pid;
      if (!browserProcessId) {
        browserLaunchUncertain = true;
        throw new Error("Owned browser process identity is unavailable");
      }
      options.onBrowserProcessStarted?.(browserProcessId);
    } catch (error) {
      browserLaunchUncertain = true;
      throw error;
    }
    const scenarioDirectory = temporaryDirectory;
    const browserEndpoint = browserServer.wsEndpoint();
    queue = new PQueue({ concurrency });
    const activeQueue = queue;
    for (let index = 0; index < selection.scenarios.length; index += 1) {
      const scenario = selection.scenarios[index];
      void activeQueue
        .add(async () => {
          if (runAborted()) return;
          const prepared = descriptor.scenarios.find(
            (candidate) => candidate.id === scenario.id,
          );
          if (!prepared) {
            results[index] = {
              scenarioId: scenario.id,
              status: "incomplete",
              cleanupStatus: "unknown",
              cleanupFailures: ["prepared-input-missing"],
              workerStopped: true,
            };
            return;
          }
          const payload: WorkerPayload = {
            scenario: { id: prepared.id, values: prepared.values },
            environment: descriptor.environment,
            redirectTargetUrl: localRuntime.redirectTargetUrl,
            ownedLocalLabels: options.ownedLocalTarget?.labels,
          };
          results[index] = await executeScenario(
            scenario.id,
            payload,
            scenarioDirectory,
            browserEndpoint,
            scenarioTimeoutMs,
            runController.signal,
            options.testSeam?.cleanupFailure,
            (options.testSeam?.assertionMismatchAttempts ?? []).includes(
              attemptNumber,
            ),
          );
          if (!runAborted()) {
            if (results[index].status === "timed_out") {
              runController.abort("run-timeout");
            } else if (results[index].cleanupStatus !== "confirmed") {
              runController.abort("cleanup-unknown");
            }
          }
        })
        .catch(() => {
          if (!results[index]) {
            results[index] = {
              scenarioId: scenario.id,
              status: "incomplete",
              cleanupStatus: "unknown",
              cleanupFailures: ["worker-start"],
              workerStopped: true,
            };
          }
        });
    }
    await activeQueue.onIdle();

    for (let index = 0; index < selection.scenarios.length; index += 1) {
      if (!results[index]) {
        const stopReason: unknown = runController.signal.reason;
        results[index] = {
          scenarioId: selection.scenarios[index].id,
          status:
            stopReason === "run-timeout"
              ? "timed_out"
              : stopReason === "cancelled"
                ? "cancelled"
                : "incomplete",
          cleanupStatus: "unknown",
          cleanupFailures: ["scenario-not-started"],
          workerStopped: true,
        };
      }
    }
    status = runAborted()
      ? runController.signal.reason === "run-timeout"
        ? "timed_out"
        : runController.signal.reason === "cancelled"
          ? "cancelled"
          : results.some((result) => result.status === "timed_out")
            ? "timed_out"
            : "failed"
      : results.every((result) => result.status === "passed")
        ? "passed"
        : results.some((result) => result.status === "timed_out")
          ? "timed_out"
          : "failed";
  } catch {
    status =
      runController.signal.reason === "run-timeout"
        ? "timed_out"
        : runController.signal.reason === "cancelled"
          ? "cancelled"
          : "incomplete";
  } finally {
    runController.signal.removeEventListener("abort", clearQueue);
    try {
      options.testSeam?.onAttemptCleanupStarted?.();
    } catch {
      cleanupFailures.push("attempt-cleanup-hook");
    }
    clearTimeout(runTimer);
    options.signal?.removeEventListener("abort", onAbort);
    browserProcessStopped = await cleanupAttemptResources({
      browserServer,
      browserLaunchUncertain: isBrowserLaunchUncertain(),
      server,
      serverSockets,
      redirectServer,
      redirectSockets,
      temporaryDirectory,
      cleanupFailures,
      testSeam: options.testSeam,
    });
  }
  if (
    browserProcessStopped === true &&
    cleanupFailures.length === 0 &&
    !isBrowserLaunchUncertain()
  ) {
    for (const result of results) {
      if (result.workerStopped && result.cleanupStatus === "unknown") {
        (result as { cleanupStatus: ResourceCleanupStatus }).cleanupStatus =
          "confirmed";
      }
    }
  }
  const cleanupStatus = !resourcesAcquired
    ? "not_required"
    : isBrowserLaunchUncertain() || browserProcessStopped === false
      ? "unknown"
      : aggregateCleanup(results, cleanupFailures);
  for (const result of results) {
    if (result.status === "cancelled" && cleanupStatus !== "confirmed") {
      (result as { status: ExecutionStatus }).status = "failed";
    }
  }
  if (cleanupStatus !== "confirmed" && status === "passed") {
    status = "failed";
  }
  if (
    status === "cancelled" &&
    (cleanupStatus !== "confirmed" ||
      results.some((result) => !result.workerStopped))
  ) {
    status = "failed";
  }
  return summary(
    diagnosticReference,
    status,
    results,
    cleanupStatus,
    cleanupFailures,
    browserProcessStopped,
    blockedTargetRequestCount?.() ?? 0,
  );
}
