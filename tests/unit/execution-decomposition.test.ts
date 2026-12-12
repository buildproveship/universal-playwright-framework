// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises the decomposed execution helpers (validateOptions, aggregateCleanup), p-queue/p-retry orchestration bounds, and pre-aborted cancellation behavior without launching browsers.
import { describe, expect, it } from "vitest";
import { executeReviewedScenarios } from "../../src/execution";
import { aggregateCleanup, validateOptions } from "../../src/execution/options";

describe("RRDPLAT-562 execution decomposition", () => {
  it("validates concurrency, retry, and owned-local bounds", () => {
    expect(validateOptions({})).toEqual({
      runTimeoutMs: 90_000,
      scenarioTimeoutMs: 30_000,
      concurrency: 1,
      retryCount: 0,
    });
    expect(() => validateOptions({ maxConcurrentScenarios: 99 })).toThrow(
      RangeError,
    );
    expect(() => validateOptions({ retryCount: 99 })).toThrow(RangeError);
    expect(() =>
      validateOptions({
        ownedLocalTarget: { origin: "http://127.0.0.1:4100" },
        scenarioIds: ["local-demo-navigation"],
        maxConcurrentScenarios: 2,
      }),
    ).toThrow(RangeError);
  });

  it("aggregates scenario and run cleanup failures conservatively", () => {
    expect(
      aggregateCleanup(
        [
          {
            scenarioId: "s1",
            status: "passed",
            cleanupStatus: "confirmed",
            cleanupFailures: [],
            workerStopped: true,
          },
        ],
        [],
      ),
    ).toBe("confirmed");

    expect(
      aggregateCleanup(
        [
          {
            scenarioId: "s1",
            status: "passed",
            cleanupStatus: "unknown",
            cleanupFailures: ["context-close"],
            workerStopped: true,
          },
        ],
        [],
      ),
    ).toBe("unknown");

    expect(aggregateCleanup([], ["temporary-report-cleanup"])).toBe("failed");
  });

  it("returns cancelled without starting workers when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await executeReviewedScenarios({
      signal: controller.signal,
      retryCount: 2,
    });
    expect(result.status).toBe("cancelled");
    expect(result.attemptCount).toBe(1);
    expect(result.resourceCleanup.status).toBe("not_required");
  });
});
