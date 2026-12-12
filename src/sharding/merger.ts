import { z } from "zod";

export const shardTestResultSchema = z
  .object({
    testId: z.string().min(1),
    status: z.enum(["passed", "failed", "skipped", "timed_out", "cancelled"]),
    durationMs: z.number().nonnegative(),
    evidencePaths: z.array(z.string().min(1)).default([]),
  })
  .strict();

export const shardExecutionOutputSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: z.string().min(1),
    totalShards: z.number().int().positive(),
    shardIndex: z.number().int().positive(),
    durationMs: z.number().nonnegative(),
    results: z.array(shardTestResultSchema),
  })
  .strict();

export type ShardTestResult = z.infer<typeof shardTestResultSchema>;
export type ShardExecutionOutput = z.input<typeof shardExecutionOutputSchema>;

export interface MergedShardRun {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly totalShards: number;
  readonly status: "passed" | "failed";
  readonly totalDurationMs: number;
  readonly wallClockMs: number;
  readonly shardCount: number;
  readonly results: readonly (ShardTestResult & {
    readonly shardIndex: number;
  })[];
  readonly evidencePaths: readonly string[];
}

export function mergeShardResults(
  shardOutputs: readonly ShardExecutionOutput[],
): MergedShardRun {
  if (shardOutputs.length === 0) {
    throw new Error("At least one shard output is required to merge a run");
  }
  const parsed = shardOutputs.map((output) =>
    shardExecutionOutputSchema.parse(output),
  );
  const { runId, totalShards } = parsed[0];
  const seenShards = new Set<number>();
  const seenTests = new Set<string>();
  const mergedResults: (ShardTestResult & { readonly shardIndex: number })[] =
    [];
  const evidenceSet = new Set<string>();
  let totalDurationMs = 0;
  let wallClockMs = 0;

  for (const shard of parsed) {
    if (shard.runId !== runId) {
      throw new Error(
        `Shard ${String(shard.shardIndex)} belongs to run ${shard.runId}, expected ${runId}`,
      );
    }
    if (shard.totalShards !== totalShards) {
      throw new Error(
        `Shard ${String(shard.shardIndex)} declared totalShards=${String(shard.totalShards)}, expected ${String(totalShards)}`,
      );
    }
    if (shard.shardIndex < 1 || shard.shardIndex > totalShards) {
      throw new Error(
        `Shard index ${String(shard.shardIndex)} is out of range 1..${String(totalShards)}`,
      );
    }
    if (seenShards.has(shard.shardIndex)) {
      throw new Error(`Duplicate shard index: ${String(shard.shardIndex)}`);
    }
    seenShards.add(shard.shardIndex);
    wallClockMs = Math.max(wallClockMs, shard.durationMs);
    totalDurationMs += shard.durationMs;

    for (const item of shard.results) {
      if (seenTests.has(item.testId)) {
        throw new Error(
          `Duplicate testId across shards during merge: ${item.testId}`,
        );
      }
      seenTests.add(item.testId);
      mergedResults.push({ ...item, shardIndex: shard.shardIndex });
      for (const path of item.evidencePaths) {
        evidenceSet.add(path);
      }
    }
  }

  const missingShards: number[] = [];
  for (let index = 1; index <= totalShards; index += 1) {
    if (!seenShards.has(index)) {
      missingShards.push(index);
    }
  }
  if (missingShards.length > 0) {
    throw new Error(
      `Missing shard outputs for indices: ${missingShards.join(", ")}`,
    );
  }

  mergedResults.sort((left, right) => {
    if (left.testId < right.testId) return -1;
    return Number(left.testId > right.testId);
  });

  const passed =
    mergedResults.length > 0 &&
    mergedResults.every((item) => item.status === "passed");

  return {
    schemaVersion: 1,
    runId,
    totalShards,
    status: passed ? "passed" : "failed",
    totalDurationMs,
    wallClockMs,
    shardCount: parsed.length,
    results: mergedResults,
    evidencePaths: [...evidenceSet].sort(),
  };
}
