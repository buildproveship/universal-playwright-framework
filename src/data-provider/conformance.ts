import { randomUUID } from "node:crypto";
import type {
  ProviderCallContext,
  ProviderReference,
  ProviderReservation,
  ProviderResult,
  TestDataProvider,
} from "./builtin-factory";

export interface LeasedTestOutcome<T> {
  readonly testStatus: "passed" | "failed";
  readonly testResult?: T;
  readonly testError?: string;
  readonly reservationId?: string;
  readonly releaseOutcome: ProviderResult<ProviderReservation> | "not_acquired";
  readonly cleanupFailed: boolean;
  readonly combinedStatus: "passed" | "failed";
}

export async function withTestData<T>(
  options: {
    readonly provider: TestDataProvider;
    readonly context: ProviderCallContext;
    readonly recipe: ProviderReference;
    readonly runId: string;
    readonly expiresAt: string;
    readonly resetPolicy?: ProviderReference;
  },
  runTest: (reservation: ProviderReservation) => Promise<T>,
): Promise<LeasedTestOutcome<T>> {
  const resetPolicy =
    options.resetPolicy ?? options.provider.capabilities.resetPolicies.at(0);
  if (resetPolicy === undefined) {
    throw new Error("Provider has no configured resetPolicy");
  }
  const reserveResult = await options.provider.reserve(options.context, {
    requestId: `reserve-${randomUUID()}`,
    recipe: options.recipe,
    runId: options.runId,
    expiresAt: options.expiresAt,
    resetPolicy,
  });
  if (reserveResult.outcome !== "completed") {
    return {
      testStatus: "failed",
      testError: `Reservation ${reserveResult.outcome}: ${reserveResult.code}`,
      releaseOutcome: "not_acquired",
      cleanupFailed: false,
      combinedStatus: "failed",
    };
  }
  const reservation = reserveResult.value;
  let testStatus: "passed" | "failed" = "passed";
  let testResult: T | undefined;
  let testError: string | undefined;
  try {
    testResult = await runTest(reservation);
  } catch (error) {
    testStatus = "failed";
    testError = error instanceof Error ? error.message : String(error);
  }

  let releaseOutcome: ProviderResult<ProviderReservation>;
  try {
    releaseOutcome = await options.provider.release(options.context, {
      requestId: `release-${randomUUID()}`,
      reservationId: reservation.reservationId,
    });
  } catch {
    releaseOutcome = {
      outcome: "uncertain",
      code: "UNAVAILABLE",
      requestId: `release-${reservation.reservationId}`,
      reusable: false,
    };
  }
  const cleanupFailed = releaseOutcome.outcome !== "completed";
  return {
    testStatus,
    ...(testResult !== undefined ? { testResult } : {}),
    ...(testError !== undefined ? { testError } : {}),
    reservationId: reservation.reservationId,
    releaseOutcome,
    cleanupFailed,
    combinedStatus:
      testStatus === "passed" && !cleanupFailed ? "passed" : "failed",
  };
}

export interface ProviderConformanceResult {
  readonly passed: boolean;
  readonly checks: readonly string[];
  readonly failures: readonly string[];
}

export async function runTestDataProviderConformance(
  provider: TestDataProvider,
  context: ProviderCallContext,
  recipe: ProviderReference,
): Promise<ProviderConformanceResult> {
  const checks: string[] = [];
  const failures: string[] = [];
  const resetPolicy = provider.capabilities.resetPolicies.at(0);
  const version: number = provider.capabilities.version;
  if (version !== 1 || resetPolicy === undefined) {
    failures.push(
      "capabilities must declare version 1 and at least one resetPolicy",
    );
    return { passed: false, checks, failures };
  }
  checks.push("capabilities");

  try {
    const health = await provider.health(context);
    if (health.outcome !== "completed" || health.value.status !== "healthy") {
      failures.push("health check did not report healthy");
    } else {
      checks.push("health");
    }
  } catch (error) {
    failures.push(
      error instanceof Error
        ? `health threw: ${error.message}`
        : "health threw",
    );
  }

  let reserved: ProviderResult<ProviderReservation>;
  try {
    const reserveReqId = `conf-reserve-${randomUUID()}`;
    reserved = await provider.reserve(context, {
      requestId: reserveReqId,
      recipe,
      runId: `conf-run-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      resetPolicy,
    });
  } catch (error) {
    failures.push(
      error instanceof Error
        ? `reserve threw: ${error.message}`
        : "reserve threw",
    );
    return { passed: false, checks, failures };
  }
  if (reserved.outcome !== "completed") {
    failures.push(`reserve failed: ${reserved.code}`);
    return { passed: false, checks, failures };
  }
  checks.push("reserve");

  try {
    const statusRes = await provider.status(context, {
      reservationId: reserved.value.reservationId,
    });
    if (
      statusRes.outcome !== "completed" ||
      statusRes.value.state !== "reservation"
    ) {
      failures.push("status did not return active reservation");
    } else {
      checks.push("status");
    }

    const renewRes = await provider.renew(context, {
      requestId: `conf-renew-${randomUUID()}`,
      reservationId: reserved.value.reservationId,
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    });
    const renewOk =
      provider.capabilities.renewal === "supported"
        ? renewRes.outcome === "completed"
        : renewRes.outcome === "rejected" && renewRes.code === "UNSUPPORTED";
    if (!renewOk) {
      failures.push("renew behavior mismatched capabilities.renewal");
    } else {
      checks.push("renew");
    }
  } catch (error) {
    failures.push(
      error instanceof Error ? error.message : "conformance check threw",
    );
  } finally {
    try {
      const released = await provider.release(context, {
        requestId: `conf-release-${randomUUID()}`,
        reservationId: reserved.value.reservationId,
      });
      if (
        released.outcome !== "completed" ||
        released.value.status !== "released"
      ) {
        failures.push("release did not transition reservation to released");
      } else {
        checks.push("release");
      }
    } catch (error) {
      failures.push(
        error instanceof Error
          ? `release threw: ${error.message}`
          : "release threw",
      );
    }
  }

  return {
    passed: failures.length === 0,
    checks,
    failures,
  };
}
