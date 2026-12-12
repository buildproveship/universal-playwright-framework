import { isDeepStrictEqual } from "node:util";
import {
  v2AcceptedSchema,
  v2DiagnosticEnvelopeSchema,
  v2StepName,
  type OwnedLocalDiagnosticEnvelope,
  type OwnedLocalResult,
} from "./v2-report-schemas";
import {
  v2ErrorMessages,
  v2RejectedSchema,
  v2RequestSchema,
  v2Statuses,
} from "./v2-schemas";

/** Read-only historical validation: never checks current approval, launches or replays. */
export function validateOwnedLocalEvidence(
  input: unknown,
  evidence: unknown,
): evidence is OwnedLocalResult {
  const request = v2RequestSchema.safeParse(input);
  if (!request.success) return false;
  const rejected = v2RejectedSchema.safeParse(evidence);
  if (rejected.success) {
    return (
      rejected.data.error.message === v2ErrorMessages[rejected.data.error.code]
    );
  }
  const parsed = v2AcceptedSchema.safeParse(evidence);
  if (!parsed.success) return false;
  const result = parsed.data;
  if (
    !(["run", "target", "binding", "approval", "inputs"] as const).every(
      (key) => isDeepStrictEqual(request.data[key], result[key]),
    )
  ) {
    return false;
  }
  if (
    result.report.sourceRevision !== result.approval.sourceRevision ||
    result.binding.implementationRevision !==
      result.approval.implementationRevision
  ) {
    return false;
  }
  const report = result.report;
  if (
    report.status === "passed_after_retry" ||
    report.totals.attemptCount !== report.attempts.length ||
    report.totals.scenarioCount !== report.scenarios.length ||
    result.lifecycle.attempts.length !== report.attempts.length
  ) {
    return false;
  }
  const count = (values: readonly { status: string }[]) =>
    Object.fromEntries(
      v2Statuses.options.map((status) => [
        status,
        values.filter((value) => value.status === status).length,
      ]),
    );
  if (
    !isDeepStrictEqual(
      report.totals.scenarioOutcomes,
      count(report.scenarios),
    ) ||
    !isDeepStrictEqual(report.totals.attemptOutcomes, count(report.attempts)) ||
    report.totals.notExecutedScenarioCount !==
      report.scenarios.filter(
        (scenario) => scenario.executionState === "not_executed",
      ).length
  ) {
    return false;
  }
  if (report.attempts.length === 0) {
    return (
      report.scenarios.length === 0 &&
      report.status !== "passed" &&
      report.status !== "failed" &&
      result.lifecycle.resourceCleanup.status !== "confirmed"
    );
  }
  const attempt = report.attempts[0];
  const cleanup = result.lifecycle.attempts[0];
  if (
    report.runReference !== attempt.diagnosticReference ||
    cleanup.diagnosticReference !== attempt.diagnosticReference ||
    report.status !== attempt.status ||
    !isDeepStrictEqual(report.scenarios, attempt.scenarios) ||
    !isDeepStrictEqual(
      result.lifecycle.resourceCleanup,
      cleanup.resourceCleanup,
    ) ||
    !isDeepStrictEqual(
      result.lifecycle.dataRestoration,
      cleanup.dataRestoration,
    ) ||
    cleanup.scenarios.length !== report.scenarios.length
  ) {
    return false;
  }
  for (let index = 0; index < report.scenarios.length; index += 1) {
    const scenario = report.scenarios[index];
    const owned = cleanup.scenarios[index];
    // Both schemas fix scenarioId to the one reviewed scenario, so only the cleanup status can differ.
    if (scenario.cleanupStatus !== owned.cleanupStatus) return false;
    if (
      scenario.status === "failed" &&
      (scenario.executionState !== "executed" ||
        scenario.evidenceStatus !== "available" ||
        !scenario.steps.some((step) => step.status === "failed"))
    ) {
      return false;
    }
    if (scenario.evidenceStatus === "available") {
      if (
        !scenario.featureName ||
        !scenario.scenarioName ||
        scenario.evidenceReason !== undefined ||
        !isDeepStrictEqual(
          scenario.steps.map((step) => step.name),
          v2StepName.options,
        )
      ) {
        return false;
      }
    } else if (
      scenario.steps.length !== 0 ||
      scenario.featureName !== undefined ||
      scenario.scenarioName !== undefined ||
      !scenario.evidenceReason
    ) {
      return false;
    }
  }
  if (
    report.status === "failed" &&
    !report.scenarios.some(
      (scenario) =>
        scenario.status === "failed" &&
        scenario.executionState === "executed" &&
        scenario.evidenceStatus === "available" &&
        scenario.steps.some((step) => step.status === "failed"),
    )
  ) {
    return false;
  }
  if (report.status === "passed") {
    const scenario = report.scenarios.at(0);
    const owned = cleanup.scenarios.at(0);
    if (
      !scenario ||
      !owned ||
      scenario.status !== "passed" ||
      scenario.executionState !== "executed" ||
      scenario.evidenceStatus !== "available" ||
      scenario.steps.some(
        (step) => step.status !== "passed" || step.reason !== undefined,
      ) ||
      scenario.cleanupStatus !== "confirmed" ||
      !owned.workerStopped ||
      owned.cleanupFailures.length !== 0 ||
      result.lifecycle.resourceCleanup.status !== "confirmed" ||
      result.lifecycle.resourceCleanup.failures.length !== 0 ||
      result.lifecycle.resourceCleanup.browserProcessStopped !== true
    ) {
      return false;
    }
  }
  return true;
}

/** Explicit opt-in envelope; the nested result retains the strict v2 contract. */
export function validateOwnedLocalDiagnosticEnvelope(
  input: unknown,
  evidence: unknown,
): evidence is OwnedLocalDiagnosticEnvelope {
  const parsed = v2DiagnosticEnvelopeSchema.safeParse(evidence);
  if (
    !parsed.success ||
    !validateOwnedLocalEvidence(input, parsed.data.result)
  ) {
    return false;
  }
  const { result, cleanupDiagnostics } = parsed.data;
  if (!result.accepted) return cleanupDiagnostics.length === 0;
  return cleanupDiagnostics.every((item) => {
    const scenario = result.lifecycle.attempts.at(0)?.scenarios.at(0);
    const business = result.report.attempts.at(0)?.scenarios.at(0);
    return (
      business?.evidenceStatus === "available" &&
      scenario?.cleanupFailures.includes(item.phase) === true
    );
  });
}
