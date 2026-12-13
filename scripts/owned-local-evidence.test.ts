// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Simulated worker failures and cleanup evidence through the owned adapter.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import * as engine from "../src/execution";
import { validateOwnedLocalEvidence } from "../src/adapter/v2";
import { runOwned } from "./fixtures/owned-local-request";

for (const hasBusinessEvidence of [false, true]) {
  test(
    hasBusinessEvidence
      ? "Given business steps pass but cleanup fails, the scenario stays incomplete with its actual step evidence"
      : "Given the worker supplies no business-step evidence, an operational failure stays incomplete with its original cleanup",
    async () => {
      const failure = hasBusinessEvidence ? "context-close" : "worker-start";
      const diagnosticReference = "00000000-0000-4000-8000-000000000000";
      const resourceCleanup = {
        status: "unknown" as const,
        failures: [failure],
        browserProcessStopped: null,
        blockedTargetRequestCount: 0,
      };
      const dataRestoration = {
        status: "unknown" as const,
        operationPerformed: false as const,
      };
      const scenarios = [
        {
          scenarioId: "local-demo-navigation",
          status: "failed" as const,
          ...(hasBusinessEvidence
            ? {
                cucumber: {
                  featureName: "Execute reviewed synthetic scenarios",
                  scenarioName:
                    "A visitor opens account registration and returns to sign in",
                  steps: [
                    "the synthetic reviewed page is open",
                    "I open owned local account registration",
                    "the owned local account registration page is visible",
                    "I return from owned local account registration to sign in",
                    "the owned local sign in page is visible",
                  ].map((name) => ({ name, status: "passed" as const })),
                },
              }
            : {}),
          cleanupStatus: "unknown" as const,
          cleanupFailures: [failure],
          workerStopped: true,
        },
      ];
      const engineFailure = mock.method(
        engine,
        "executeReviewedScenarios",
        () =>
          Promise.resolve({
            diagnosticReference,
            status: "failed" as const,
            resourceCleanup,
            dataRestoration,
            scenarios,
            attemptCount: 1,
            attempts: [
              {
                attemptNumber: 1,
                diagnosticReference,
                status: "failed" as const,
                resourceCleanup,
                dataRestoration,
                scenarios,
              },
            ],
          }),
      );
      try {
        const { request, result } = await runOwned();
        assert.equal(result.accepted, true);
        assert.equal(result.report.status, "incomplete");
        assert.equal(result.report.attempts[0].status, "incomplete");
        assert.equal(result.report.scenarios[0].status, "incomplete");
        assert.equal(
          result.report.scenarios[0].evidenceStatus,
          hasBusinessEvidence ? "available" : "unavailable",
        );
        assert.deepEqual(
          result.report.scenarios[0].steps,
          scenarios[0].cucumber?.steps ?? [],
        );
        assert.equal(
          result.report.attempts[0].scenarios[0].status,
          "incomplete",
        );
        assert.equal(result.report.totals.scenarioOutcomes.failed, 0);
        assert.equal(result.report.totals.scenarioOutcomes.incomplete, 1);
        const forged = structuredClone(result);
        forged.report.scenarios[0].status = "failed";
        forged.report.attempts[0].scenarios[0].status = "failed";
        forged.report.totals.scenarioOutcomes.incomplete = 0;
        forged.report.totals.scenarioOutcomes.failed = 1;
        assert.equal(validateOwnedLocalEvidence(request, forged), false);
        assert.deepEqual(result.lifecycle.resourceCleanup.failures, [failure]);
        assert.equal(
          result.lifecycle.resourceCleanup.browserProcessStopped,
          null,
        );
        assert.equal(validateOwnedLocalEvidence(request, result), true);
      } finally {
        engineFailure.mock.restore();
      }
    },
  );
}
