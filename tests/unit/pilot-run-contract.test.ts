// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-39 logical-run idempotency, single active worker deduplication, conflicting-parameter rejection, cancelled non-replay, and auth-only non-journey classification.
import { describe, expect, it, vi } from "vitest";
import {
  classifyAuthOnlyOutcome,
  describePilotContractStatus,
  PilotRunCoordinator,
} from "../../src/adapter/pilot-run-guard";

describe("BPSRUN-39 pilot run contract and logical-run idempotency", () => {
  it("deduplicates concurrent or repeated identical runs to one worker", async () => {
    const coordinator = new PilotRunCoordinator<{ readonly status: string }>();
    let workerExecutions = 0;

    const request = { runId: "r1", scenarioIds: ["local-demo-navigation"] };
    const [first, second] = await Promise.all([
      coordinator.runOnce({
        runId: "r1",
        request,
        execute: async () => {
          workerExecutions += 1;
          await new Promise((r) => setTimeout(r, 20));
          return { status: "passed" };
        },
      }),
      coordinator.runOnce({
        runId: "r1",
        request,
        execute: () => {
          workerExecutions += 1;
          return Promise.resolve({ status: "passed" });
        },
      }),
    ]);

    expect(workerExecutions).toBe(1);
    expect(first.outcome).toBe("completed");
    expect(second.outcome).toBe("completed");
    if (second.outcome === "completed") {
      expect(second.deduplicated).toBe(true);
    }

    const third = await coordinator.runOnce({
      runId: "r1",
      request,
      execute: () => {
        workerExecutions += 1;
        return Promise.resolve({ status: "passed" });
      },
    });
    expect(workerExecutions).toBe(1);
    expect(third.outcome).toBe("completed");
  });

  it("rejects conflicting parameters and never replays cancelled runs", async () => {
    const coordinator = new PilotRunCoordinator<{ readonly status: string }>();
    await coordinator.runOnce({
      runId: "r2",
      request: { scenario: "a" },
      execute: () => Promise.resolve({ status: "passed" }),
    });

    const conflict = await coordinator.runOnce({
      runId: "r2",
      request: { scenario: "b" },
      execute: () => Promise.resolve({ status: "passed" }),
    });
    expect(conflict).toMatchObject({ outcome: "rejected", code: "CONFLICT" });

    const cancelController = new AbortController();
    cancelController.abort();
    const cancelled = await coordinator.runOnce({
      runId: "r3",
      request: { scenario: "a" },
      signal: cancelController.signal,
      execute: () => Promise.resolve({ status: "passed" }),
    });
    expect(cancelled).toMatchObject({
      outcome: "rejected",
      code: "CANCELLED_NO_REPLAY",
    });

    const replay = await coordinator.runOnce({
      runId: "r3",
      request: { scenario: "a" },
      execute: () => Promise.resolve({ status: "passed" }),
    });
    expect(replay).toMatchObject({
      outcome: "rejected",
      code: "CANCELLED_NO_REPLAY",
    });
  });

  it("never labels auth-only verification as a full journey and distinguishes local vs hosted proof", () => {
    const authOnly = classifyAuthOnlyOutcome({
      authenticated: true,
      identityReadSucceeded: true,
    });
    expect(authOnly.fullJourneyVerified).toBe(false);
    expect(authOnly.classification).toBe(
      "authentication-only-not-full-journey",
    );

    const status = describePilotContractStatus();
    expect(status.hostedAcceptanceOwner).toBe("RRDPLAT-12");
    expect(status.localProofCertifiesHosted).toBe(false);
  });

  it("caches undefined completion results and prevents cancelled in-flight runs from completing", async () => {
    const voidCoordinator = new PilotRunCoordinator<void>();
    let calls = 0;
    const first = await voidCoordinator.runOnce({
      runId: "void-run",
      request: { scenario: "a" },
      execute: () => {
        calls += 1;
        return Promise.resolve(undefined);
      },
    });
    const second = await voidCoordinator.runOnce({
      runId: "void-run",
      request: { scenario: "a" },
      execute: () => {
        calls += 1;
        return Promise.resolve(undefined);
      },
    });
    expect(calls).toBe(1);
    expect(first.outcome).toBe("completed");
    expect(second).toMatchObject({ outcome: "completed", deduplicated: true });

    const flightCoordinator = new PilotRunCoordinator<{
      readonly ok: boolean;
    }>();
    let releaseWork!: () => void;
    const pending = flightCoordinator.runOnce({
      runId: "inflight-cancel",
      request: { scenario: "a" },
      execute: () =>
        new Promise((resolve) => {
          releaseWork = () => {
            resolve({ ok: true });
          };
        }),
    });
    flightCoordinator.cancel("inflight-cancel");
    releaseWork();
    const cancelledResult = await pending;
    expect(cancelledResult).toMatchObject({
      outcome: "rejected",
      code: "CANCELLED_NO_REPLAY",
    });
    const replayAttempt = await flightCoordinator.runOnce({
      runId: "inflight-cancel",
      request: { scenario: "a" },
      execute: () => Promise.resolve({ ok: true }),
    });
    expect(replayAttempt).toMatchObject({
      outcome: "rejected",
      code: "CANCELLED_NO_REPLAY",
    });
  });
});

it("releases synchronous failures and preserves real errors racing cancellation", async () => {
  const coordinator = new PilotRunCoordinator<number>();
  const runId = "failure";
  const input = { runId, request: {}, execute: () => Promise.resolve(4) };
  const failure = new Error("worker failed");
  await expect(
    coordinator.runOnce({
      ...input,
      execute: () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  const pending = coordinator.runOnce({
    ...input,
    execute: () => Promise.reject(failure),
  });
  coordinator.cancel(runId);
  await expect(pending).rejects.toBe(failure);
  await expect(coordinator.runOnce(input)).resolves.toMatchObject({
    code: "CANCELLED_NO_REPLAY",
  });
});
it("bounds retained records while preserving cancellation and completed results", async () => {
  const coordinator = new PilotRunCoordinator<number>();
  const input = { request: {}, execute: () => Promise.resolve(4) };
  await coordinator.runOnce({ ...input, runId: "first" });
  coordinator.cancel("first");
  for (let id = 1; id < 1024; id++) {
    await coordinator.runOnce({
      ...input,
      runId: String(id),
      signal: AbortSignal.abort(),
    });
  }
  await expect(
    coordinator.runOnce({ ...input, runId: "overflow" }),
  ).resolves.toMatchObject({ outcome: "rejected", code: "INVALID_REQUEST" });
  await expect(
    coordinator.runOnce({ ...input, runId: "first" }),
  ).resolves.toMatchObject({ value: 4, deduplicated: true });
  await expect(
    coordinator.runOnce({ ...input, runId: "1" }),
  ).resolves.toMatchObject({ code: "CANCELLED_NO_REPLAY" });
});
it("distinguishes a worker AbortError from the caller's own cancellation", async () => {
  for (const own of [false, true]) {
    const coordinator = new PilotRunCoordinator<void>();
    const controller = new AbortController();
    const failure = new DOMException("worker", "AbortError");
    const pending = coordinator.runOnce({
      runId: "abort",
      request: {},
      signal: controller.signal,
      execute: () => {
        const reason = new DOMException("cancelled", "AbortError");
        controller.abort(reason);
        return Promise.reject(own ? reason : failure);
      },
    });
    if (own)
      await expect(pending).resolves.toMatchObject({
        code: "CANCELLED_NO_REPLAY",
      });
    else await expect(pending).rejects.toBe(failure);
  }
});
it("evicts expired success values without recycling cancelled IDs", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const coordinator = new PilotRunCoordinator<number>();
  const input = {
    runId: "success",
    request: {},
    execute: () => Promise.resolve(1),
  };
  await coordinator.runOnce(input);
  await coordinator.runOnce({
    ...input,
    runId: "cancel",
    signal: AbortSignal.abort(),
  });
  clock.mockReturnValue(3600001);
  await expect(coordinator.runOnce(input)).resolves.toMatchObject({
    deduplicated: false,
  });
  await expect(
    coordinator.runOnce({ ...input, runId: "cancel" }),
  ).resolves.toMatchObject({ code: "CANCELLED_NO_REPLAY" });
});
