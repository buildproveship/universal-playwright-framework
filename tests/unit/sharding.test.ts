// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-108 LPT duration-balanced sharding, deterministic tie-breaking, unseen-spec defaults, EWMA history updates, and strict shard merging.
import { describe, expect, it } from "vitest";
import {
  createEmptyDurationHistory,
  mergeShardResults,
  planBalancedShards,
  updateDurationHistory,
} from "../../src/sharding/v1";

describe("BPSRUN-108 duration-balanced sharding and shard merging", () => {
  it("balances skewed spec durations evenly across N CI workers", () => {
    const history = {
      schemaVersion: 1 as const,
      entries: {
        "spec-heavy-1": {
          durationMs: 60_000,
          sampleCount: 4,
          updatedAt: "2026-12-12T00:00:00Z",
        },
        "spec-heavy-2": {
          durationMs: 50_000,
          sampleCount: 4,
          updatedAt: "2026-12-12T00:00:00Z",
        },
        "spec-med-1": {
          durationMs: 30_000,
          sampleCount: 4,
          updatedAt: "2026-12-12T00:00:00Z",
        },
        "spec-med-2": {
          durationMs: 20_000,
          sampleCount: 4,
          updatedAt: "2026-12-12T00:00:00Z",
        },
        "spec-fast-1": {
          durationMs: 10_000,
          sampleCount: 4,
          updatedAt: "2026-12-12T00:00:00Z",
        },
        "spec-fast-2": {
          durationMs: 10_000,
          sampleCount: 4,
          updatedAt: "2026-12-12T00:00:00Z",
        },
      },
    };
    const specs = Object.keys(history.entries).map((id) => ({
      id,
      path: `tests/${id}.spec.ts`,
    }));

    const allocation = planBalancedShards(specs, {
      totalShards: 3,
      shardIndex: 2,
      history,
    });

    expect(allocation.shards).toHaveLength(3);
    expect(allocation.predictedMakespanMs).toBe(60_000);
    expect(allocation.imbalanceRatio).toBe(1);
    expect(allocation.selectedShard.shardIndex).toBe(2);
    expect(allocation.shards.flatMap((s) => s.specs)).toHaveLength(6);
  });

  it("uses default duration for unseen specs and updates EWMA history", () => {
    const allocation = planBalancedShards(
      [
        { id: "new-a", path: "tests/a.spec.ts" },
        { id: "new-b", path: "tests/b.spec.ts" },
      ],
      {
        totalShards: 2,
        shardIndex: 1,
        defaultDurationMs: 8_000,
      },
    );
    expect(allocation.selectedShard.specs[0].predictedDurationMs).toBe(8_000);
    expect(allocation.selectedShard.specs[0].fromHistory).toBe(false);

    const h1 = updateDurationHistory(
      createEmptyDurationHistory(),
      [{ testId: "new-a", durationMs: 10_000 }],
      { alpha: 0.5, updatedAt: "2026-12-12T01:00:00Z" },
    );
    expect(h1.entries["new-a"].durationMs).toBe(10_000);
    const h2 = updateDurationHistory(
      h1,
      [{ testId: "new-a", durationMs: 20_000 }],
      { alpha: 0.5, updatedAt: "2026-12-12T02:00:00Z" },
    );
    expect(h2.entries["new-a"].durationMs).toBe(15_000);
    expect(h2.entries["new-a"].sampleCount).toBe(2);
  });

  it("merges shard results and evidence, and rejects missing or duplicate shards", () => {
    const merged = mergeShardResults([
      {
        schemaVersion: 1,
        runId: "run-42",
        totalShards: 2,
        shardIndex: 1,
        durationMs: 1200,
        results: [
          {
            testId: "t-2",
            status: "passed",
            durationMs: 1100,
            evidencePaths: ["evidence/t-2/trace.zip"],
          },
        ],
      },
      {
        schemaVersion: 1,
        runId: "run-42",
        totalShards: 2,
        shardIndex: 2,
        durationMs: 900,
        results: [
          {
            testId: "t-1",
            status: "passed",
            durationMs: 850,
            evidencePaths: ["evidence/t-1/trace.zip"],
          },
        ],
      },
    ]);

    expect(merged.status).toBe("passed");
    expect(merged.wallClockMs).toBe(1200);
    expect(merged.totalDurationMs).toBe(2100);
    expect(merged.results.map((r) => r.testId)).toEqual(["t-1", "t-2"]);
    expect(merged.evidencePaths).toEqual([
      "evidence/t-1/trace.zip",
      "evidence/t-2/trace.zip",
    ]);

    expect(() =>
      mergeShardResults([
        {
          schemaVersion: 1,
          runId: "run-42",
          totalShards: 2,
          shardIndex: 1,
          durationMs: 100,
          results: [],
        },
      ]),
    ).toThrow(/Missing shard outputs/);

    expect(() =>
      mergeShardResults([
        {
          schemaVersion: 1,
          runId: "run-42",
          totalShards: 2,
          shardIndex: 1,
          durationMs: 100,
          results: [],
        },
        {
          schemaVersion: 1,
          runId: "run-42",
          totalShards: 2,
          shardIndex: 1,
          durationMs: 100,
          results: [],
        },
      ]),
    ).toThrow(/Duplicate shard index/);
  });

  it("rejects negative, NaN, or infinite estimatedDurationMs values", () => {
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        planBalancedShards(
          [
            {
              id: "bad",
              path: "tests/bad.spec.ts",
              estimatedDurationMs: invalid,
            },
          ],
          { totalShards: 2, shardIndex: 1 },
        ),
      ).toThrow(RangeError);
    }
  });
});
