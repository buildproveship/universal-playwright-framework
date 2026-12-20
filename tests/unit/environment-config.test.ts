// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-38 environment configuration, secret resolution/redaction, parallel workers and retries via p-queue/p-retry, guarded-route blocking, and preservation of adapter/v2 pilot limits.
import { describe, expect, it } from "vitest";
import { executeOwnedLocalAdapter } from "../../src/adapter/v2";
import {
  executeStandaloneSuite,
  redactSecrets,
  resolveAuthCredentials,
  resolveEnvironmentConfig,
} from "../../src/config/v1";
import { InMemoryRuntimeSecretProvider } from "../../src/input-preparation/runtime-login";

const sampleConfig = {
  schemaVersion: 1 as const,
  defaultEnvironment: "staging",
  workers: 2,
  retries: 1,
  environments: {
    staging: {
      baseUrl: "https://staging.example.test/app",
      environmentVersion: "2026.12.1",
      headers: { "x-app-env": "staging" },
      guardedRoute: {
        enabled: true,
        allowedHosts: ["api.staging.example.test"],
      },
      auth: {
        mode: "env" as const,
        usernameEnvVar: "TEST_USER",
        passwordEnvVar: "TEST_PASS",
        storageStatePath: ".auth/staging.json",
      },
    },
    dev: {
      baseUrl: "http://127.0.0.1:4100",
      workers: 1,
      retries: 0,
    },
  },
};

describe("BPSRUN-38 standalone environment config and runner", () => {
  it("resolves named environments and exposes environment metadata", () => {
    const resolved = resolveEnvironmentConfig(sampleConfig, "staging");
    expect(resolved.environmentName).toBe("staging");
    expect(resolved.origin).toBe("https://staging.example.test");
    expect(resolved.environmentVersion).toBe("2026.12.1");
    expect(resolved.guardedRoute.allowedHosts).toContain(
      "staging.example.test",
    );
    expect(() => resolveEnvironmentConfig(sampleConfig, "missing")).toThrow(
      /Unknown environment/,
    );
  });

  it("resolves credentials via env or secret provider and redacts secrets", async () => {
    const canary = "SYNTHETIC_SECRET_CANARY_38";
    const resolved = resolveEnvironmentConfig(sampleConfig, "staging");
    const envCreds = await resolveAuthCredentials(resolved.auth, {
      env: { TEST_USER: "alice", TEST_PASS: canary },
    });
    expect(envCreds.password).toBe(canary);
    expect(redactSecrets(`Failed with ${canary}`, [canary])).toBe(
      "Failed with [REDACTED]",
    );

    const provider = new InMemoryRuntimeSecretProvider(
      {
        scope: {
          projectId: "proj-1",
          runId: "run-1",
          scenarioId: "sc-1",
          dataBinding: "a".repeat(64),
          environment: {
            id: "staging",
            revision: "v1",
            approvedOrigin: "https://staging.example.test",
          },
        },
        account: { id: "acc-1", revision: "v1" },
        expiresAt: Date.now() + 60_000,
      },
      { username: "bob", password: canary },
    );
    try {
      const providerCreds = await resolveAuthCredentials(
        { mode: "provider", secretReference: { id: "acc-1", revision: "v1" } },
        {
          secretProvider: provider,
          scope: {
            projectId: "proj-1",
            runId: "run-1",
            scenarioId: "sc-1",
            dataBinding: "a".repeat(64),
            environment: {
              id: "staging",
              revision: "v1",
              approvedOrigin: "https://staging.example.test",
            },
          },
        },
      );
      expect(providerCreds.password).toBe(canary);
    } finally {
      provider.dispose();
    }
  });

  it("runs parallel workers with retries recorded per attempt and guarded-route enforcement", async () => {
    const canary = "SYNTHETIC_PASS_CANARY";
    const resolved = resolveEnvironmentConfig(sampleConfig, "staging");
    let maxInFlight = 0;
    let inFlight = 0;
    const flakyCounts = new Map<string, number>();

    const suite = await executeStandaloneSuite({
      environment: resolved,
      secretsToRedact: [canary],
      tests: [
        { id: "t1", title: "Flaky test passes on retry" },
        { id: "t2", title: "Guarded host blocks external call" },
      ],
      runTest: async ({ test, routeGuard }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        try {
          if (test.id === "t1") {
            const count = (flakyCounts.get(test.id) ?? 0) + 1;
            flakyCounts.set(test.id, count);
            if (count === 1) {
              throw new Error(`Login error with ${canary}`);
            }
            return;
          }
          expect(
            routeGuard.checkUrl("https://api.staging.example.test/ok"),
          ).toBe(true);
          expect(routeGuard.checkUrl("https://evil.example.net/steal")).toBe(
            false,
          );
        } finally {
          inFlight -= 1;
        }
      },
    });

    expect(maxInFlight).toBe(2);
    expect(suite.status).toBe("passed");
    expect(suite.results[0].status).toBe("passed_after_retry");
    expect(suite.results[0].attempts).toHaveLength(2);
    expect(suite.results[0].attempts[0].errorMessage).toBe(
      "Login error with [REDACTED]",
    );
    expect(suite.blockedRequests).toEqual(["https://evil.example.net/steal"]);
  });

  it("enforces timeoutMs per attempt and aborts attempt signal on deadline", async () => {
    const timedConfig = resolveEnvironmentConfig(
      {
        schemaVersion: 1,
        defaultEnvironment: "fast-timeout",
        environments: {
          "fast-timeout": {
            baseUrl: "http://127.0.0.1:4100",
            timeoutMs: 120,
            retries: 2,
          },
        },
      },
      "fast-timeout",
    );
    let signalAborted = false;
    let invocationCount = 0;
    const suite = await executeStandaloneSuite({
      environment: timedConfig,
      tests: [{ id: "slow-1", title: "Exceeds attempt timeout" }],
      runTest: ({ signal }) => {
        invocationCount += 1;
        return new Promise<void>((resolve) => {
          const fallbackTimer = setTimeout(resolve, 1_000);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(fallbackTimer);
              signalAborted = true;
              resolve();
            },
            { once: true },
          );
        });
      },
    });
    expect(signalAborted).toBe(true);
    expect(invocationCount).toBe(1);
    expect(suite.status).toBe("failed");
    expect(suite.results[0].attempts).toHaveLength(1);
    expect(suite.results[0].attempts[0].errorMessage).toMatch(/timed out/i);
  });

  it("keeps adapter/v2 pilot limits strict for non-loopback or multi-worker requests", async () => {
    const rejected = await executeOwnedLocalAdapter(
      {
        version: 2,
        target: { kind: "owned-local", id: "t", origin: "https://example.com" },
      },
      {},
    );
    expect(rejected.accepted).toBe(false);
    if (!rejected.accepted) {
      expect(rejected.error.code).toBe("INVALID_REQUEST");
    }
  });

  it("normalizes uppercase hosts and default :80/:443 ports and rejects malformed URLs", async () => {
    const resolved = resolveEnvironmentConfig(
      {
        schemaVersion: 1,
        defaultEnvironment: "ports",
        environments: {
          ports: {
            baseUrl: "HTTPS://APP.EXAMPLE.TEST:443/home",
            guardedRoute: {
              enabled: true,
              allowedHosts: ["API.EXAMPLE.TEST:443", "HTTP-ONLY.TEST:80"],
            },
          },
        },
      },
      "ports",
    );
    const { isHostAllowed, createGuardedRouteEvaluator } =
      await import("../../src/config/v1");
    expect(
      isHostAllowed("https://app.example.test/x", resolved.guardedRoute)
        .allowed,
    ).toBe(true);
    expect(
      isHostAllowed("https://api.example.test:443/x", resolved.guardedRoute)
        .allowed,
    ).toBe(true);
    expect(
      isHostAllowed("http://http-only.test/x", resolved.guardedRoute).allowed,
    ).toBe(true);
    expect(
      isHostAllowed("https://http-only.test/x", resolved.guardedRoute).allowed,
    ).toBe(false);
    expect(
      isHostAllowed("http://api.example.test/x", resolved.guardedRoute).allowed,
    ).toBe(false);
    expect(
      isHostAllowed("https://api.example.test/x", {
        enabled: true,
        allowedHosts: [" API.EXAMPLE.TEST:443 "],
      }).allowed,
    ).toBe(true);
    expect(isHostAllowed("http://", resolved.guardedRoute).allowed).toBe(false);
    expect(isHostAllowed("not-a-url", resolved.guardedRoute).allowed).toBe(
      false,
    );

    const evaluator = createGuardedRouteEvaluator(resolved);
    for (let i = 0; i < 1050; i += 1) {
      evaluator.checkUrl(`https://blocked.example.net/${String(i)}`);
    }
    expect(evaluator.blockedRequests.length).toBeLessThanOrEqual(1000);
  });
});
