import type { BrowserContextOptions } from "playwright-core";
import type { MatrixProfile } from "./presets";

export interface MatrixContextTarget {
  setOffline(offline: boolean): Promise<void>;
  newCDPSession?(page: unknown): Promise<{
    send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  }>;
}

export interface NetworkApplicationResult {
  readonly applied: boolean;
  readonly mode: "offline" | "cdp" | "none";
  readonly reason?: string;
}

export function toPlaywrightContextOptions(
  profile: MatrixProfile,
): BrowserContextOptions {
  return {
    ...(profile.geolocation
      ? {
          geolocation: {
            latitude: profile.geolocation.latitude,
            longitude: profile.geolocation.longitude,
            ...(profile.geolocation.accuracy !== undefined
              ? { accuracy: profile.geolocation.accuracy }
              : {}),
          },
          permissions: ["geolocation"],
        }
      : {}),
    ...(profile.timezoneId ? { timezoneId: profile.timezoneId } : {}),
    ...(profile.locale ? { locale: profile.locale } : {}),
    ...(profile.network?.offline ? { offline: true } : {}),
  };
}

export async function applyNetworkProfile(
  context: MatrixContextTarget,
  page: unknown,
  profile: MatrixProfile,
): Promise<NetworkApplicationResult> {
  if (!profile.network) {
    return { applied: true, mode: "none" };
  }
  if (profile.network.offline) {
    await context.setOffline(true);
    return { applied: true, mode: "offline" };
  }
  if (typeof context.newCDPSession !== "function") {
    return {
      applied: false,
      mode: "none",
      reason: "CDP session is unavailable on this browser context",
    };
  }
  try {
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: profile.network.latencyMs,
      downloadThroughput: profile.network.downloadThroughputBytesPerSec,
      uploadThroughput: profile.network.uploadThroughputBytesPerSec,
    });
    return { applied: true, mode: "cdp" };
  } catch (error) {
    return {
      applied: false,
      mode: "none",
      reason:
        error instanceof Error
          ? error.message
          : "CDP network throttling failed",
    };
  }
}

export interface TaggedMatrixResult<T extends Record<string, unknown>> {
  readonly result: T;
  readonly environmentProfile: {
    readonly profileId: string;
    readonly network?: string;
    readonly geolocation?: {
      readonly latitude: number;
      readonly longitude: number;
      readonly label?: string;
    };
    readonly timezoneId?: string;
    readonly locale?: string;
  };
  readonly tags: readonly string[];
}

export function tagResultWithMatrixProfile<T extends Record<string, unknown>>(
  result: T,
  profile: MatrixProfile,
  existingTags: readonly string[] = [],
): TaggedMatrixResult<T> {
  const tags = Array.from(
    new Set([...existingTags, `@profile=${profile.profileId}`]),
  );
  return {
    result,
    environmentProfile: {
      profileId: profile.profileId,
      ...(profile.network ? { network: profile.network.name } : {}),
      ...(profile.geolocation
        ? {
            geolocation: {
              latitude: profile.geolocation.latitude,
              longitude: profile.geolocation.longitude,
              ...(profile.geolocation.label
                ? { label: profile.geolocation.label }
                : {}),
            },
          }
        : {}),
      ...(profile.timezoneId ? { timezoneId: profile.timezoneId } : {}),
      ...(profile.locale ? { locale: profile.locale } : {}),
    },
    tags,
  };
}
