import { z } from "zod";

export const DEFAULT_SPEC_DURATION_MS = 5_000;

export const durationHistoryEntrySchema = z
  .object({
    durationMs: z.number().nonnegative(),
    sampleCount: z.number().int().positive(),
    updatedAt: z.string().min(1),
  })
  .strict();

export const durationHistorySchema = z
  .object({
    schemaVersion: z.literal(1),
    entries: z.record(z.string().min(1), durationHistoryEntrySchema),
  })
  .strict();

export type DurationHistory = z.infer<typeof durationHistorySchema>;

export interface ShardableSpec {
  readonly id: string;
  readonly path: string;
  readonly estimatedDurationMs?: number;
}

export interface PlannedSpec extends ShardableSpec {
  readonly predictedDurationMs: number;
  readonly fromHistory: boolean;
}

export interface ShardPlan {
  readonly shardIndex: number;
  readonly specs: readonly PlannedSpec[];
  readonly predictedDurationMs: number;
}

export interface BalancedShardAllocation {
  readonly totalShards: number;
  readonly shardIndex: number;
  readonly shards: readonly ShardPlan[];
  readonly selectedShard: ShardPlan;
  readonly predictedMakespanMs: number;
  readonly imbalanceRatio: number;
}

export function createEmptyDurationHistory(): DurationHistory {
  return { schemaVersion: 1, entries: {} };
}

export function planBalancedShards(
  specs: readonly ShardableSpec[],
  options: {
    readonly totalShards: number;
    readonly shardIndex: number;
    readonly history?: DurationHistory;
    readonly defaultDurationMs?: number;
  },
): BalancedShardAllocation {
  const { totalShards, shardIndex } = options;
  const defaultDurationMs =
    options.defaultDurationMs ?? DEFAULT_SPEC_DURATION_MS;
  if (!Number.isSafeInteger(totalShards) || totalShards < 1) {
    throw new RangeError("totalShards must be a positive integer");
  }
  if (
    !Number.isSafeInteger(shardIndex) ||
    shardIndex < 1 ||
    shardIndex > totalShards
  ) {
    throw new RangeError("shardIndex must be between 1 and totalShards");
  }
  if (!Number.isFinite(defaultDurationMs) || defaultDurationMs <= 0) {
    throw new RangeError("defaultDurationMs must be a positive number");
  }

  const history = options.history
    ? durationHistorySchema.parse(options.history)
    : createEmptyDurationHistory();

  const historyEntries = new Map(Object.entries(history.entries));
  const seenIds = new Set<string>();
  const enriched: PlannedSpec[] = specs.map((spec) => {
    if (seenIds.has(spec.id)) {
      throw new Error(`Duplicate spec id in shard plan: ${spec.id}`);
    }
    seenIds.add(spec.id);
    if (
      spec.estimatedDurationMs !== undefined &&
      (!Number.isFinite(spec.estimatedDurationMs) ||
        spec.estimatedDurationMs < 0)
    ) {
      throw new RangeError(`Invalid estimatedDurationMs for spec ${spec.id}`);
    }
    const historical = historyEntries.get(spec.id);
    const predictedDurationMs =
      historical !== undefined
        ? historical.durationMs
        : (spec.estimatedDurationMs ?? defaultDurationMs);
    return {
      ...spec,
      predictedDurationMs,
      fromHistory: historical !== undefined,
    };
  });

  const sorted = [...enriched].sort((left, right) => {
    if (right.predictedDurationMs !== left.predictedDurationMs) {
      return right.predictedDurationMs - left.predictedDurationMs;
    }
    if (left.id < right.id) return -1;
    return Number(left.id > right.id);
  });

  const buckets: {
    readonly shardIndex: number;
    readonly specs: PlannedSpec[];
    predictedDurationMs: number;
  }[] = Array.from({ length: totalShards }, (_, index) => ({
    shardIndex: index + 1,
    specs: [],
    predictedDurationMs: 0,
  }));

  for (const spec of sorted) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].predictedDurationMs < target.predictedDurationMs) {
        target = buckets[i];
      }
    }
    target.specs.push(spec);
    target.predictedDurationMs += spec.predictedDurationMs;
  }

  const shards: ShardPlan[] = buckets.map((bucket) => ({
    shardIndex: bucket.shardIndex,
    specs: bucket.specs,
    predictedDurationMs: bucket.predictedDurationMs,
  }));
  const durations = shards.map((shard) => shard.predictedDurationMs);
  const maxDuration = Math.max(0, ...durations);
  const nonZeroAverage =
    durations.reduce((sum, value) => sum + value, 0) / totalShards;
  const imbalanceRatio =
    nonZeroAverage > 0 ? Number((maxDuration / nonZeroAverage).toFixed(4)) : 1;

  return {
    totalShards,
    shardIndex,
    shards,
    selectedShard: shards[shardIndex - 1],
    predictedMakespanMs: maxDuration,
    imbalanceRatio,
  };
}

export function updateDurationHistory(
  previous: DurationHistory,
  observedResults: readonly {
    readonly testId: string;
    readonly durationMs: number;
  }[],
  options: { readonly alpha?: number; readonly updatedAt?: string } = {},
): DurationHistory {
  const parsed = durationHistorySchema.parse(previous);
  const alpha = options.alpha ?? 0.4;
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
    throw new RangeError("EWMA alpha must be in (0, 1]");
  }
  const updatedAt = options.updatedAt ?? new Date().toISOString();
  const nextEntries: Record<
    string,
    { durationMs: number; sampleCount: number; updatedAt: string }
  > = { ...parsed.entries };

  const entryMap = new Map(Object.entries(parsed.entries));
  for (const item of observedResults) {
    if (!Number.isFinite(item.durationMs) || item.durationMs < 0) {
      throw new RangeError(`Invalid durationMs for ${item.testId}`);
    }
    const prior = entryMap.get(item.testId);
    const smoothed =
      prior !== undefined
        ? Math.round(alpha * item.durationMs + (1 - alpha) * prior.durationMs)
        : Math.round(item.durationMs);
    const updatedEntry = {
      durationMs: smoothed,
      sampleCount: (prior?.sampleCount ?? 0) + 1,
      updatedAt,
    };
    entryMap.set(item.testId, updatedEntry);
    nextEntries[item.testId] = updatedEntry;
  }

  return {
    schemaVersion: 1,
    entries: nextEntries,
  };
}
