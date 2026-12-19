import { performance } from "node:perf_hooks";
import PQueue from "p-queue";
import pRetry from "p-retry";
import type { APIResponse, Route } from "playwright-core";
import { settleApprovedRoute } from "../execution/guarded-route";
import {
  isHostAllowed,
  redactSecrets,
  type ResolvedEnvironment,
} from "./environments";

export interface StandaloneTestSpec {
  readonly id: string;
  readonly title: string;
}

export interface StandaloneAttemptRecord {
  readonly attemptNumber: number;
  readonly status: "passed" | "failed";
  readonly durationMs: number;
  readonly errorMessage?: string;
}

export interface StandaloneTestResult {
  readonly id: string;
  readonly title: string;
  readonly status: "passed" | "passed_after_retry" | "failed";
  readonly attempts: readonly StandaloneAttemptRecord[];
  readonly blockedRequests: readonly string[];
}

export interface StandaloneSuiteResult {
  readonly environmentName: string;
  readonly baseUrl: string;
  readonly workers: number;
  readonly retries: number;
  readonly status: "passed" | "failed";
  readonly results: readonly StandaloneTestResult[];
  readonly blockedRequests: readonly string[];
}

const MAX_BLOCKED_REQUESTS = 1_000;

export function createGuardedRouteEvaluator(environment: ResolvedEnvironment) {
  const blocked = new Set<string>();
  const recordBlocked = (entry: string): void => {
    if (blocked.size < MAX_BLOCKED_REQUESTS) {
      blocked.add(entry);
    }
  };
  return {
    checkUrl(url: string): boolean {
      const check = isHostAllowed(url, environment.guardedRoute);
      if (!check.allowed) {
        recordBlocked(url);
      }
      return check.allowed;
    },
    async handleRoute(
      url: string,
      route: Pick<Route, "abort" | "fulfill"> & {
        fetch(
          options: Parameters<Route["fetch"]>[0],
        ): Promise<
          Pick<APIResponse, "status" | "headers" | "body" | "dispose">
        >;
      },
    ): Promise<void> {
      const check = isHostAllowed(url, environment.guardedRoute);
      if (!check.allowed) {
        recordBlocked(url);
        await route.abort("blockedbyclient");
        return;
      }
      await settleApprovedRoute(route, (location) => {
        if (!location) return;
        let target: string;
        try {
          target = new URL(location, url).href;
        } catch {
          recordBlocked(location);
          return;
        }
        if (!isHostAllowed(target, environment.guardedRoute).allowed) {
          recordBlocked(target);
        }
      });
    },
    get blockedRequests(): readonly string[] {
      return [...blocked];
    },
  };
}

async function runAttemptWithDeadline(options: {
  readonly spec: StandaloneTestSpec;
  readonly attemptNumber: number;
  readonly environment: ResolvedEnvironment;
  readonly routeGuard: ReturnType<typeof createGuardedRouteEvaluator>;
  readonly parentSignal?: AbortSignal;
  readonly runTest: (context: {
    readonly test: StandaloneTestSpec;
    readonly attemptNumber: number;
    readonly environment: ResolvedEnvironment;
    readonly routeGuard: ReturnType<typeof createGuardedRouteEvaluator>;
    readonly signal?: AbortSignal;
  }) => Promise<void>;
}): Promise<void> {
  const {
    spec,
    attemptNumber,
    environment,
    routeGuard,
    parentSignal,
    runTest,
  } = options;
  if (parentSignal?.aborted) {
    throw new pRetry.AbortError("Execution cancelled");
  }
  const attemptController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;
  let deadlineError: Error | undefined;

  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    onParentAbort = () => {
      deadlineError = new pRetry.AbortError("Execution cancelled");
      reject(deadlineError);
      attemptController.abort();
    };
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
    timer = setTimeout(() => {
      deadlineError = new pRetry.AbortError(
        `Test '${spec.id}' timed out after ${String(environment.timeoutMs)}ms`,
      );
      reject(deadlineError);
      attemptController.abort();
    }, environment.timeoutMs);
  });

  const testPromise = runTest({
    test: spec,
    attemptNumber,
    environment,
    routeGuard,
    signal: attemptController.signal,
  });
  void testPromise.catch(() => undefined);

  try {
    await Promise.race([testPromise, deadlinePromise]);
    if (deadlineError !== undefined) {
      throw deadlineError;
    }
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (onParentAbort !== undefined) {
      parentSignal?.removeEventListener("abort", onParentAbort);
    }
  }
}

export async function executeStandaloneSuite(options: {
  readonly environment: ResolvedEnvironment;
  readonly tests: readonly StandaloneTestSpec[];
  readonly secretsToRedact?: readonly (string | undefined)[];
  readonly signal?: AbortSignal;
  readonly runTest: (context: {
    readonly test: StandaloneTestSpec;
    readonly attemptNumber: number;
    readonly environment: ResolvedEnvironment;
    readonly routeGuard: ReturnType<typeof createGuardedRouteEvaluator>;
    readonly signal?: AbortSignal;
  }) => Promise<void>;
}): Promise<StandaloneSuiteResult> {
  const { environment, tests, runTest, signal } = options;
  const secrets = options.secretsToRedact ?? [];
  const queue = new PQueue({ concurrency: environment.workers });
  const results: (StandaloneTestResult | undefined)[] = new Array<
    StandaloneTestResult | undefined
  >(tests.length).fill(undefined);
  const onAbort = (): void => {
    queue.clear();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    for (let index = 0; index < tests.length; index += 1) {
      const spec = tests[index];
      void queue.add(async () => {
        if (signal?.aborted) {
          results[index] = {
            id: spec.id,
            title: spec.title,
            status: "failed",
            attempts: [],
            blockedRequests: [],
          };
          return;
        }
        const attempts: StandaloneAttemptRecord[] = [];
        const routeGuard = createGuardedRouteEvaluator(environment);
        let passed: boolean;

        try {
          await pRetry(
            async (attemptNumber) => {
              if (signal?.aborted) {
                throw new pRetry.AbortError("Execution cancelled");
              }
              const started = performance.now();
              try {
                await runAttemptWithDeadline({
                  spec,
                  attemptNumber,
                  environment,
                  routeGuard,
                  parentSignal: signal,
                  runTest,
                });
                attempts.push({
                  attemptNumber,
                  status: "passed",
                  durationMs: Math.max(
                    0,
                    Math.round(performance.now() - started),
                  ),
                });
              } catch (error) {
                const rawMessage =
                  error instanceof Error ? error.message : String(error);
                attempts.push({
                  attemptNumber,
                  status: "failed",
                  durationMs: Math.max(
                    0,
                    Math.round(performance.now() - started),
                  ),
                  errorMessage: redactSecrets(rawMessage, secrets),
                });
                if (signal?.aborted && !(error instanceof pRetry.AbortError)) {
                  throw new pRetry.AbortError("Execution cancelled");
                }
                throw error;
              }
            },
            {
              retries: environment.retries,
              factor: 1,
              minTimeout: 0,
              maxTimeout: 0,
            },
          );
          passed = true;
        } catch {
          passed = false;
        }

        results[index] = {
          id: spec.id,
          title: spec.title,
          status: passed
            ? attempts.length > 1
              ? "passed_after_retry"
              : "passed"
            : "failed",
          attempts,
          blockedRequests: routeGuard.blockedRequests,
        };
      });
    }
    await queue.onIdle();
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }

  const finalResults: StandaloneTestResult[] = results.map((entry, index) => {
    if (entry !== undefined) return entry;
    return {
      id: tests[index].id,
      title: tests[index].title,
      status: "failed" as const,
      attempts: [],
      blockedRequests: [],
    };
  });
  const blockedRequests = finalResults.flatMap(
    (entry) => entry.blockedRequests,
  );
  return {
    environmentName: environment.environmentName,
    baseUrl: environment.baseUrl,
    workers: environment.workers,
    retries: environment.retries,
    status: finalResults.every((entry) => entry.status !== "failed")
      ? "passed"
      : "failed",
    results: finalResults,
    blockedRequests,
  };
}
