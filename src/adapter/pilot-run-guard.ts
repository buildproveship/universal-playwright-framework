import { createHash } from "node:crypto";
import canonicalize from "canonicalize";

export interface PilotRunOutcome<T> {
  readonly outcome: "completed";
  readonly runId: string;
  readonly requestDigest: string;
  readonly deduplicated: boolean;
  readonly value: T;
}

export interface PilotRunRejection {
  readonly outcome: "rejected";
  readonly runId: string;
  readonly code: "CONFLICT" | "CANCELLED_NO_REPLAY" | "INVALID_REQUEST";
  readonly reason: string;
}

export type PilotRunDecision<T> = PilotRunOutcome<T> | PilotRunRejection;

interface LogicalRunRecord<T> {
  readonly requestDigest: string;
  state: "running" | "completed" | "cancelled";

  inFlight?: Promise<PilotRunDecision<T>>;
  expiresAt?: number;
  completedValue?: T;
}

function digestRequest(request: unknown): string | undefined {
  const serialized = canonicalize(request);
  if (serialized === undefined) return undefined;
  return createHash("sha256").update(serialized).digest("hex");
}

export class PilotRunCoordinator<T> {
  private readonly runs = new Map<string, LogicalRunRecord<T>>();

  async runOnce(input: {
    readonly runId: string;
    readonly request: unknown;
    readonly signal?: AbortSignal;
    readonly execute: () => Promise<T>;
  }): Promise<PilotRunDecision<T>> {
    const requestDigest = digestRequest(input.request);
    if (!input.runId.trim() || !requestDigest) {
      return {
        outcome: "rejected",
        runId: input.runId,
        code: "INVALID_REQUEST",
        reason: "Logical run requires a valid runId and canonical request",
      };
    }

    // Expire settled success values after an hour. Never recycle a cancellation or an active ID.
    const now = performance.now();
    for (const [id, entry] of this.runs) {
      if (
        entry.state === "completed" &&
        entry.expiresAt !== undefined &&
        entry.expiresAt <= now
      )
        this.runs.delete(id);
    }
    const existing = this.runs.get(input.runId);
    if (existing) {
      if (existing.state === "cancelled") {
        return {
          outcome: "rejected",
          runId: input.runId,
          code: "CANCELLED_NO_REPLAY",
          reason: "Cancelled logical run cannot be silently replayed",
        };
      }
      if (existing.requestDigest !== requestDigest) {
        return {
          outcome: "rejected",
          runId: input.runId,
          code: "CONFLICT",
          reason:
            "Repeated runId carries conflicting parameters and was rejected",
        };
      }
      if (existing.state === "running" && existing.inFlight) {
        const result = await existing.inFlight;
        return result.outcome === "completed"
          ? { ...result, deduplicated: true }
          : result;
      }
      if (existing.state === "completed") {
        return {
          outcome: "completed",
          runId: input.runId,
          requestDigest,
          deduplicated: true,
          value: existing.completedValue as T,
        };
      }
    }

    // Bound the coordinator lifetime without evicting active runs or replay protection.
    if (this.runs.size >= 1024) {
      return {
        outcome: "rejected",
        runId: input.runId,
        code: "INVALID_REQUEST",
        reason:
          "Logical run capacity reached. Start a new coordinator for a new batch.",
      };
    }
    if (input.signal?.aborted) {
      this.runs.set(input.runId, {
        requestDigest,
        state: "cancelled",
      });
      return {
        outcome: "rejected",
        runId: input.runId,
        code: "CANCELLED_NO_REPLAY",
        reason: "Run was cancelled before execution started",
      };
    }

    const record: LogicalRunRecord<T> = {
      requestDigest,
      state: "running",
    };
    const isCancelled = (): boolean =>
      record.state === "cancelled" || Boolean(input.signal?.aborted);
    // Register the flight before calling user code, including synchronous throws and reentry.
    let start!: () => void;
    const invoke = async (): Promise<T> => input.execute();
    const work = new Promise<T>((resolve) => {
      start = () => {
        resolve(invoke());
      };
    });
    const promise = (async (): Promise<PilotRunDecision<T>> => {
      try {
        const value = await work;
        if (isCancelled()) {
          record.state = "cancelled";
          return {
            outcome: "rejected",
            runId: input.runId,
            code: "CANCELLED_NO_REPLAY",
            reason: "Run was cancelled during execution",
          };
        }
        record.state = "completed";
        record.expiresAt = performance.now() + 3_600_000;
        record.completedValue = value;
        return {
          outcome: "completed",
          runId: input.runId,
          requestDigest,
          deduplicated: false,
          value,
        };
      } catch (error) {
        if (isCancelled()) {
          record.state = "cancelled";
          if (
            input.signal?.aborted &&
            error === input.signal.reason &&
            error instanceof DOMException &&
            error.name === "AbortError"
          ) {
            return {
              outcome: "rejected",
              runId: input.runId,
              code: "CANCELLED_NO_REPLAY",
              reason: "Run was cancelled during execution",
            };
          }
        } else {
          this.runs.delete(input.runId);
        }
        throw error;
      } finally {
        record.inFlight = undefined;
      }
    })();

    record.inFlight = promise;
    this.runs.set(input.runId, record);
    start();
    return promise;
  }

  cancel(runId: string): void {
    const existing = this.runs.get(runId);
    if (existing?.state === "running") {
      existing.state = "cancelled";
    }
  }
}

export function classifyAuthOnlyOutcome(receipt: {
  readonly authenticated: boolean;
  readonly identityReadSucceeded: boolean;
  readonly fullJourneyExecuted?: boolean;
}): {
  readonly authenticated: boolean;
  readonly identityReadSucceeded: boolean;
  readonly fullJourneyVerified: boolean;
  readonly classification:
    "full-journey" | "authentication-only-not-full-journey";
} {
  const fullJourneyVerified = receipt.fullJourneyExecuted === true;
  return {
    authenticated: receipt.authenticated,
    identityReadSucceeded: receipt.identityReadSucceeded,
    fullJourneyVerified,
    classification: fullJourneyVerified
      ? "full-journey"
      : "authentication-only-not-full-journey",
  };
}

export function describePilotContractStatus(): {
  readonly completedSeams: readonly string[];
  readonly hostedAcceptanceOwner: "RRDPLAT-12";
  readonly localProofCertifiesHosted: false;
} {
  return {
    completedSeams: [
      "@buildproveship/playwright-framework/adapter/v1",
      "@buildproveship/playwright-framework/adapter/v2",
      "@buildproveship/playwright-framework/adapter/imported-v1",
      "@buildproveship/playwright-framework/runtime-login/v1",
    ],
    hostedAcceptanceOwner: "RRDPLAT-12",
    localProofCertifiesHosted: false,
  };
}
