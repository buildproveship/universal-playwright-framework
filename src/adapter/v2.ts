import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { executeReviewedScenarios, type ExecutionSummary } from "../execution";
import {
  loadReviewedScenarios,
  reviewedFixturePolicy,
} from "../execution/reviewed-scenarios";
import { createExecutionReport } from "../reporting";
import { adapterLifecycle } from "./v1";
import {
  v2AcceptedSchema,
  type OwnedLocalDiagnosticEnvelope,
  type OwnedLocalResult,
} from "./v2-report-schemas";
import {
  v2ContextSchema,
  v2ErrorMessages,
  v2RejectedSchema,
  v2RequestSchema,
  type OwnedLocalContext,
  type OwnedLocalRequest,
  type TrustedOwnedLocalContext,
} from "./v2-schemas";
import {
  validateOwnedLocalDiagnosticEnvelope,
  validateOwnedLocalEvidence,
} from "./v2-validation";

export type {
  OwnedLocalContext,
  OwnedLocalDiagnosticEnvelope,
  OwnedLocalRequest,
  OwnedLocalResult,
  TrustedOwnedLocalContext,
};
export { validateOwnedLocalDiagnosticEnvelope, validateOwnedLocalEvidence };

/** Canonical transport shapes; validateOwnedLocalEvidence also enforces coherence. */
export const ownedLocalRequestJsonSchema = z.toJSONSchema(v2RequestSchema, {
  unrepresentable: "any",
});
export const ownedLocalResultJsonSchema = z.toJSONSchema(
  z.union([v2AcceptedSchema, v2RejectedSchema]),
  { unrepresentable: "any" },
);

export async function getOwnedLocalReview(): Promise<{
  approval: OwnedLocalRequest["approval"];
  inputs: OwnedLocalRequest["inputs"];
}> {
  const { approval } = await loadReviewedScenarios();
  return {
    approval: {
      sourceRevision: approval.sourceRevision,
      featureRevision: approval.featureRevision,
      implementationRevision: approval.implementationRevision,
    },
    inputs: {
      fixtureRevision: "synthetic-execution-fixtures-1",
      environmentRevision: "loopback-only-1",
      policyRevision: reviewedFixturePolicy.revision,
    },
  };
}

function reject(code: keyof typeof v2ErrorMessages): OwnedLocalResult {
  return {
    version: 2,
    accepted: false,
    resourceAcquisition: "not_started",
    error: { code, message: v2ErrorMessages[code] },
  };
}

async function executeOwnedLocalAdapterInternal(
  input: unknown,
  trustedContext: unknown,
  signal?: AbortSignal,
  beforeBrowserAcquire?: () => Promise<void>,
  diagnostics?: OwnedLocalDiagnosticEnvelope["cleanupDiagnostics"],
): Promise<OwnedLocalResult> {
  const parsed = v2RequestSchema.safeParse(input);
  if (!parsed.success) return reject("INVALID_REQUEST");
  if (typeof beforeBrowserAcquire !== "function") {
    return reject("INVALID_CONTEXT");
  }
  const owner = v2ContextSchema.safeParse(trustedContext);
  if (
    !owner.success ||
    !owner.data.approval.active ||
    owner.data.approval.expiresAt <= Date.now() ||
    !isDeepStrictEqual(parsed.data, owner.data.request)
  ) {
    return reject("INVALID_CONTEXT");
  }
  const request = parsed.data;
  try {
    const review = await getOwnedLocalReview();
    if (
      !isDeepStrictEqual(request.approval, review.approval) ||
      !isDeepStrictEqual(request.inputs, review.inputs) ||
      request.binding.implementationRevision !==
        review.approval.implementationRevision
    ) {
      return reject("STALE_REVIEW");
    }
  } catch {
    return reject("STALE_REVIEW");
  }
  if (owner.data.approval.expiresAt <= Date.now()) {
    return reject("INVALID_CONTEXT");
  }
  let summary: ExecutionSummary;
  let authorizationDenied = false;
  // Set by the authorization callback; read afresh where the type checker cannot see that.
  const isAuthorizationDenied = (): boolean => authorizationDenied;
  try {
    summary = await executeReviewedScenarios({
      ...request.limits,
      scenarioIds: request.scenarioIds,
      ownedLocalTarget: {
        origin: request.target.origin,
        labels: request.target.labels,
      },
      browserExecutablePath: owner.data.browserExecutablePath,
      authorizationExpiresAt: owner.data.approval.expiresAt,
      beforeBrowserAcquire: async () => {
        try {
          await beforeBrowserAcquire();
        } catch {
          authorizationDenied = true;
          throw new Error("Execution approval unavailable");
        }
      },
      signal,
    });
  } catch {
    summary = {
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
  if (isAuthorizationDenied()) return reject("INVALID_CONTEXT");
  // A failure without a failed business step is operationally incomplete at
  // every reporting level. Retain actual step evidence and cleanup unchanged.
  const classifyScenario = (scenario: ExecutionSummary["scenarios"][number]) =>
    scenario.status === "failed" &&
    !scenario.cucumber?.steps.some((step) => step.status === "failed")
      ? { ...scenario, status: "incomplete" as const }
      : scenario;
  const scenarios = summary.scenarios.map(classifyScenario);
  summary = {
    ...summary,
    status:
      summary.status === "failed" &&
      !scenarios.some((scenario) => scenario.status === "failed")
        ? "incomplete"
        : summary.status,
    scenarios,
    attempts: summary.attempts.map((attempt) => {
      const attemptScenarios = attempt.scenarios.map(classifyScenario);
      return {
        ...attempt,
        status:
          attempt.status === "failed" &&
          !attemptScenarios.some((scenario) => scenario.status === "failed")
            ? "incomplete"
            : attempt.status,
        scenarios: attemptScenarios,
      };
    }),
  };
  const result = {
    version: 2 as const,
    accepted: true as const,
    run: request.run,
    target: request.target,
    binding: request.binding,
    callerId: owner.data.callerId,
    approval: request.approval,
    inputs: request.inputs,
    report: createExecutionReport(summary),
    lifecycle: {
      ...adapterLifecycle(summary),
      attempts: summary.attempts.map((attempt) => ({
        ...adapterLifecycle(attempt),
        attemptNumber: attempt.attemptNumber,
        diagnosticReference: attempt.diagnosticReference,
        scenarios: attempt.scenarios.map((scenario) => ({
          scenarioId: scenario.scenarioId,
          cleanupStatus: scenario.cleanupStatus,
          cleanupFailures: [...scenario.cleanupFailures],
          workerStopped: scenario.workerStopped,
        })),
      })),
    },
  };
  if (!validateOwnedLocalEvidence(request, result)) {
    throw new Error("Owned local evidence unavailable");
  }
  if (diagnostics) {
    for (const attempt of summary.attempts) {
      for (const scenario of attempt.scenarios) {
        const business = result.report.attempts
          .find((item) => item.attemptNumber === attempt.attemptNumber)
          ?.scenarios.find((item) => item.scenarioId === scenario.scenarioId);
        if (business?.evidenceStatus !== "available") continue;
        if (
          attempt.attemptNumber !== 1 ||
          scenario.scenarioId !== "local-demo-navigation"
        ) {
          continue;
        }
        for (const item of scenario.cleanupDiagnostics ?? []) {
          diagnostics.push({
            attemptNumber: attempt.attemptNumber,
            scenarioId: scenario.scenarioId,
            ...item,
          });
        }
      }
    }
  }
  return result;
}

export function executeOwnedLocalAdapter(
  input: unknown,
  trustedContext: unknown,
  signal?: AbortSignal,
  beforeBrowserAcquire?: () => Promise<void>,
): Promise<OwnedLocalResult> {
  return executeOwnedLocalAdapterInternal(
    input,
    trustedContext,
    signal,
    beforeBrowserAcquire,
  );
}

export async function executeOwnedLocalAdapterWithDiagnostics(
  input: unknown,
  trustedContext: unknown,
  signal?: AbortSignal,
  beforeBrowserAcquire?: () => Promise<void>,
): Promise<OwnedLocalDiagnosticEnvelope> {
  const cleanupDiagnostics: OwnedLocalDiagnosticEnvelope["cleanupDiagnostics"] =
    [];
  const result = await executeOwnedLocalAdapterInternal(
    input,
    trustedContext,
    signal,
    beforeBrowserAcquire,
    cleanupDiagnostics,
  );
  return { diagnosticsVersion: 1, result, cleanupDiagnostics };
}
