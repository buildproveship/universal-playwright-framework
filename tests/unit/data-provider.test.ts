// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-41 built-in deterministic data factories, custom TestDataProvider conformance, optional TDM adapter compatibility, and visible release failure reporting alongside test outcomes.
import { describe, expect, it } from "vitest";
import {
  createBuiltInDataFactory,
  createTdmProviderAdapter,
  runTestDataProviderConformance,
  withTestData,
  type ProviderReservation,
  type TestDataProvider,
} from "../../src/data-provider/v1";

function createInMemoryProvider(failRelease = false): TestDataProvider {
  const reservations = new Map<string, ProviderReservation>();
  return {
    capabilities: {
      version: 1,
      providerId: "custom-in-memory",
      resourceType: "customer-side",
      reservationSafety: "isolated-resource",
      renewal: "supported",
      restoration: "supported",
      resetPolicies: [{ id: "reset-v1", revision: "1" }],
      timeoutsMs: {
        health: 1000,
        reserve: 2000,
        renew: 2000,
        status: 1000,
        release: 2000,
      },
    },
    health: () =>
      Promise.resolve({ outcome: "completed", value: { status: "healthy" } }),
    reserve: (context, req) => {
      const res: ProviderReservation = {
        version: 1,
        reservationId: `res-${req.requestId}`,
        resourceId: "res-item-1",
        scope: context.scope,
        recipe: req.recipe,
        runId: req.runId,
        status: "active",
        restorationStatus: "not-started",
        resourceState: "leased",
        releasedAt: null,
        createdAt: new Date().toISOString(),
        expiresAt: req.expiresAt,
      };
      reservations.set(res.reservationId, res);
      return Promise.resolve({ outcome: "completed", value: res });
    },
    renew: (_ctx, req) => {
      const existing = reservations.get(req.reservationId);
      if (!existing) {
        return Promise.resolve({
          outcome: "rejected",
          code: "NOT_FOUND",
          effect: "none",
        });
      }
      const updated = { ...existing, expiresAt: req.expiresAt };
      reservations.set(req.reservationId, updated);
      return Promise.resolve({ outcome: "completed", value: updated });
    },
    status: (_ctx, query) => {
      if ("reservationId" in query) {
        const res = reservations.get(query.reservationId);
        return Promise.resolve(
          res
            ? {
                outcome: "completed",
                value: { state: "reservation", reservation: res },
              }
            : { outcome: "completed", value: { state: "not-applied" } },
        );
      }
      return Promise.resolve({
        outcome: "completed",
        value: { state: "not-applied" },
      });
    },
    release: (_ctx, req) => {
      if (failRelease) {
        return Promise.resolve({
          outcome: "rejected",
          code: "UNAVAILABLE",
          effect: "none",
        });
      }
      const existing = reservations.get(req.reservationId);
      if (!existing) {
        return Promise.resolve({
          outcome: "rejected",
          code: "NOT_FOUND",
          effect: "none",
        });
      }
      const released: ProviderReservation = {
        ...existing,
        status: "released",
        restorationStatus: "restored",
        resourceState: "available",
        releasedAt: new Date().toISOString(),
      };
      reservations.set(req.reservationId, released);
      return Promise.resolve({ outcome: "completed", value: released });
    },
  };
}

const sampleContext = {
  principal: { subject: "runner-1" },
  scope: { tenantId: "t1", projectId: "p1", environmentId: "e1" },
  deadline: new Date(Date.now() + 60_000).toISOString(),
  signal: new AbortController().signal,
};

describe("BPSRUN-41 pluggable test-data provider and built-in factories", () => {
  it("generates deterministic happy-path data without any external provider", () => {
    const f1 = createBuiltInDataFactory(42);
    const f2 = createBuiltInDataFactory(42);
    expect(f1.nextUser()).toEqual(f2.nextUser());
    expect(f1.nextOrder()).toEqual(f2.nextOrder());
    expect(f1.nextUser().email).toMatch(/@example\.test$/);
  });

  it("passes conformance suite for custom and TDM-adapted providers", async () => {
    const provider = createTdmProviderAdapter(createInMemoryProvider());
    const conformance = await runTestDataProviderConformance(
      provider,
      sampleContext,
      { id: "recipe-user", revision: "1" },
    );
    expect(conformance.passed).toBe(true);
    expect(conformance.checks).toEqual([
      "capabilities",
      "health",
      "reserve",
      "status",
      "renew",
      "release",
    ]);
  });

  it("surfaces release failures alongside both passing and failing test outcomes", async () => {
    const provider = createInMemoryProvider(true);
    const passedTestFailedRelease = await withTestData(
      {
        provider,
        context: sampleContext,
        recipe: { id: "recipe-user", revision: "1" },
        runId: "run-1",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      },
      () => Promise.resolve("ok"),
    );
    expect(passedTestFailedRelease.testStatus).toBe("passed");
    expect(passedTestFailedRelease.cleanupFailed).toBe(true);
    expect(passedTestFailedRelease.combinedStatus).toBe("failed");

    const failedTestFailedRelease = await withTestData(
      {
        provider,
        context: sampleContext,
        recipe: { id: "recipe-user", revision: "1" },
        runId: "run-2",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      },
      () => Promise.reject(new Error("Assertion failed")),
    );
    expect(failedTestFailedRelease.testStatus).toBe("failed");
    expect(failedTestFailedRelease.testError).toBe("Assertion failed");
    expect(failedTestFailedRelease.cleanupFailed).toBe(true);
  });

  it("always releases a reserved resource even when conformance status check throws", async () => {
    const base = createInMemoryProvider();
    let releaseCalls = 0;
    const throwingProvider: TestDataProvider = {
      ...base,
      status: () => Promise.reject(new Error("Synthetic status explosion")),
      release: async (ctx, req) => {
        releaseCalls += 1;
        return base.release(ctx, req);
      },
    };
    const conformance = await runTestDataProviderConformance(
      throwingProvider,
      sampleContext,
      { id: "recipe-user", revision: "1" },
    );
    expect(conformance.passed).toBe(false);
    expect(releaseCalls).toBe(1);
    expect(conformance.failures).toContain("Synthetic status explosion");
  });

  it("reports unexpected health() and reserve() throws as conformance failures", async () => {
    const throwingHealth = {
      ...createInMemoryProvider(),
      health: () => Promise.reject(new Error("health boom")),
      reserve: () => Promise.reject(new Error("reserve boom")),
    };
    const conformance = await runTestDataProviderConformance(
      throwingHealth,
      sampleContext,
      { id: "recipe-user", revision: "1" },
    );
    expect(conformance.passed).toBe(false);
    expect(conformance.failures).toContain("health threw: health boom");
    expect(conformance.failures).toContain("reserve threw: reserve boom");
  });
});
