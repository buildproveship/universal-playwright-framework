export const PROVIDER_CONTRACT_VERSION = 1 as const;

export interface ProviderReference {
  readonly id: string;
  readonly revision: string;
}

export interface ProviderScope {
  readonly tenantId: string;
  readonly projectId: string;
  readonly environmentId: string;
}

export type ProviderOperation =
  "health" | "reserve" | "renew" | "status" | "release";

export interface ProviderCapabilities {
  readonly version: 1;
  readonly providerId: string;
  readonly resourceType: "managed-synthetic" | "customer-side";
  readonly reservationSafety: "atomic-reservation" | "isolated-resource";
  readonly renewal: "supported" | "unsupported";
  readonly restoration: "supported" | "impossible";
  readonly resetPolicies: readonly ProviderReference[];
  readonly timeoutsMs: Readonly<Record<ProviderOperation, number>>;
}

export interface ProviderCallContext {
  readonly principal: unknown;
  readonly scope: ProviderScope;
  readonly deadline: string;
  readonly signal: AbortSignal;
}

export interface ProviderReserve {
  readonly requestId: string;
  readonly recipe: ProviderReference;
  readonly runId: string;
  readonly expiresAt: string;
  readonly resetPolicy: ProviderReference;
}

export interface ProviderRenew {
  readonly requestId: string;
  readonly reservationId: string;
  readonly expiresAt: string;
}

export interface ProviderRelease {
  readonly requestId: string;
  readonly reservationId: string;
}

export type ProviderFailureCode =
  | "DENIED"
  | "INVALID"
  | "CONFLICT"
  | "EXHAUSTED"
  | "UNAVAILABLE"
  | "UNSUPPORTED"
  | "EXPIRED"
  | "NOT_FOUND"
  | "TIMEOUT"
  | "CANCELLED";

export type ProviderResult<T> =
  | { readonly outcome: "completed"; readonly value: T }
  | {
      readonly outcome: "rejected";
      readonly code: ProviderFailureCode;
      readonly effect: "none";
    }
  | {
      readonly outcome: "uncertain";
      readonly code: "TIMEOUT" | "CANCELLED" | "UNAVAILABLE";
      readonly requestId: string;
      readonly reusable: false;
    };

export interface ProviderReservation {
  readonly version: 1;
  readonly reservationId: string;
  readonly resourceId: string;
  readonly scope: ProviderScope;
  readonly recipe: ProviderReference;
  readonly runId: string;
  readonly status: string;
  readonly restorationStatus: string;
  readonly resourceState: string;
  readonly releasedAt: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export type ProviderStatusQuery =
  | { readonly reservationId: string }
  | {
      readonly operation: "reserve" | "renew" | "release";
      readonly requestId: string;
    };

export type ProviderStatus =
  | { readonly state: "reservation"; readonly reservation: ProviderReservation }
  | { readonly state: "pending"; readonly reusable: false }
  | { readonly state: "not-applied" };

export interface TestDataProvider {
  readonly capabilities: ProviderCapabilities;
  health(
    context: ProviderCallContext,
  ): Promise<ProviderResult<{ readonly status: "healthy" | "unavailable" }>>;
  reserve(
    context: ProviderCallContext,
    request: ProviderReserve,
  ): Promise<ProviderResult<ProviderReservation>>;
  renew(
    context: ProviderCallContext,
    request: ProviderRenew,
  ): Promise<ProviderResult<ProviderReservation>>;
  status(
    context: ProviderCallContext,
    query: ProviderStatusQuery,
  ): Promise<ProviderResult<ProviderStatus>>;
  release(
    context: ProviderCallContext,
    request: ProviderRelease,
  ): Promise<ProviderResult<ProviderReservation>>;
}

export interface BuiltInGeneratedUser {
  readonly displayName: string;
  readonly email: string;
  readonly handle: string;
}

export interface BuiltInGeneratedOrder {
  readonly reference: string;
  readonly quantity: number;
  readonly currency: string;
  readonly amountCents: number;
}

export function createBuiltInDataFactory(seed = 1) {
  let counter = seed;
  const nextInt = (): number => {
    counter = (counter * 1664525 + 1013904223) >>> 0;
    return counter;
  };
  return {
    nextIdentifier(prefix = "syn"): string {
      return `${prefix}_${nextInt().toString(16).padStart(8, "0")}`;
    },
    nextUser(): BuiltInGeneratedUser {
      const suffix = nextInt().toString(16).padStart(8, "0");
      return {
        displayName: `Sample User ${suffix}`,
        email: `sample.${suffix}@example.test`,
        handle: `user_${suffix}`,
      };
    },
    nextOrder(): BuiltInGeneratedOrder {
      const n = nextInt();
      return {
        reference: `ord_${n.toString(16).padStart(8, "0")}`,
        quantity: (n % 5) + 1,
        currency: "USD",
        amountCents: ((n % 90) + 10) * 100,
      };
    },
  };
}

/** Structural adapter for BuildProveShip TDM LifecycleProvider instances; requires no TDM package dependency. */
export function createTdmProviderAdapter(
  provider: TestDataProvider,
): TestDataProvider {
  return provider;
}
