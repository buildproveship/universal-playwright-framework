import { z } from "zod";

export type NetworkPresetName =
  "offline" | "slow-3g" | "fast-3g" | "4g" | "wifi";

export interface NetworkCondition {
  readonly name: NetworkPresetName;
  readonly offline: boolean;
  readonly downloadThroughputBytesPerSec: number;
  readonly uploadThroughputBytesPerSec: number;
  readonly latencyMs: number;
}

export const NETWORK_PRESETS: Readonly<
  Record<NetworkPresetName, NetworkCondition>
> = {
  offline: {
    name: "offline",
    offline: true,
    downloadThroughputBytesPerSec: 0,
    uploadThroughputBytesPerSec: 0,
    latencyMs: 0,
  },
  "slow-3g": {
    name: "slow-3g",
    offline: false,
    downloadThroughputBytesPerSec: 50_000,
    uploadThroughputBytesPerSec: 25_000,
    latencyMs: 400,
  },
  "fast-3g": {
    name: "fast-3g",
    offline: false,
    downloadThroughputBytesPerSec: 180_000,
    uploadThroughputBytesPerSec: 84_000,
    latencyMs: 150,
  },
  "4g": {
    name: "4g",
    offline: false,
    downloadThroughputBytesPerSec: 1_500_000,
    uploadThroughputBytesPerSec: 750_000,
    latencyMs: 40,
  },
  wifi: {
    name: "wifi",
    offline: false,
    downloadThroughputBytesPerSec: 3_750_000,
    uploadThroughputBytesPerSec: 1_500_000,
    latencyMs: 10,
  },
};

export const geolocationSchema = z
  .object({
    label: z.string().min(1).max(64).optional(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().nonnegative().optional(),
  })
  .strict();

export const matrixConfigSchema = z
  .object({
    network: z
      .array(z.enum(["offline", "slow-3g", "fast-3g", "4g", "wifi"]))
      .min(1)
      .max(10)
      .optional(),
    geolocation: z.array(geolocationSchema).min(1).max(16).optional(),
    timezone: z.array(z.string().min(1).max(64)).min(1).max(16).optional(),
    locale: z.array(z.string().min(2).max(32)).min(1).max(16).optional(),
    maxProfiles: z.number().int().min(1).max(128).default(32),
  })
  .strict();

export type GeolocationCoordinate = z.infer<typeof geolocationSchema>;
export type MatrixConfig = z.input<typeof matrixConfigSchema>;

export interface MatrixProfile {
  readonly profileId: string;
  readonly network?: NetworkCondition;
  readonly geolocation?: GeolocationCoordinate;
  readonly timezoneId?: string;
  readonly locale?: string;
}

function buildProfileId(
  slots: readonly {
    readonly key: string;
    readonly value: string | undefined;
  }[],
): string {
  const tokens = slots
    .filter((slot): slot is { readonly key: string; readonly value: string } =>
      Boolean(slot.value),
    )
    .map((slot) => `${slot.key}=${encodeURIComponent(slot.value)}`);
  return tokens.length > 0 ? tokens.join("|") : "default";
}

export function buildMatrixProfiles(input: MatrixConfig): MatrixProfile[] {
  const parsed = matrixConfigSchema.parse(input);
  const networks: (NetworkPresetName | undefined)[] = parsed.network ?? [
    undefined,
  ];
  const geos: (GeolocationCoordinate | undefined)[] = parsed.geolocation ?? [
    undefined,
  ];
  const timezones: (string | undefined)[] = parsed.timezone ?? [undefined];
  const locales: (string | undefined)[] = parsed.locale ?? [undefined];

  const totalCount =
    networks.length * geos.length * timezones.length * locales.length;
  if (totalCount > parsed.maxProfiles) {
    throw new RangeError(
      `Matrix expansion produces ${String(totalCount)} profiles, exceeding maxProfiles=${String(parsed.maxProfiles)}`,
    );
  }

  const profiles: MatrixProfile[] = [];
  const seenProfileIds = new Set<string>();
  for (const networkName of networks) {
    for (const geolocation of geos) {
      for (const timezoneId of timezones) {
        for (const locale of locales) {
          const coordToken = geolocation
            ? `${String(geolocation.latitude)},${String(geolocation.longitude)}${geolocation.accuracy !== undefined ? `@${String(geolocation.accuracy)}` : ""}`
            : undefined;
          const geoLabel = geolocation
            ? geolocation.label
              ? `${geolocation.label}@${coordToken ?? ""}`
              : coordToken
            : undefined;
          const profileId = buildProfileId([
            { key: "net", value: networkName },
            { key: "geo", value: geoLabel },
            { key: "tz", value: timezoneId },
            { key: "loc", value: locale },
          ]);
          if (seenProfileIds.has(profileId)) {
            throw new Error(
              `Duplicate matrix profileId generated: ${profileId}`,
            );
          }
          seenProfileIds.add(profileId);
          profiles.push({
            profileId,
            ...(networkName ? { network: NETWORK_PRESETS[networkName] } : {}),
            ...(geolocation ? { geolocation } : {}),
            ...(timezoneId ? { timezoneId } : {}),
            ...(locale ? { locale } : {}),
          });
        }
      }
    }
  }
  return profiles;
}
