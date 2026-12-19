// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-40 off-by-default behavior, settings-only activation preserving declared test IDs, outage spooling and replay, and unreviewed revision classification.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyReviewStates,
  createPortalConnector,
  readConnectorConfig,
  type PortalTransport,
} from "../../src/connector/v1";
import { createLocalRunRecord } from "../../src/local-report/v1";

describe("BPSRUN-40 optional portal connector", () => {
  it("is off by default and sends nothing when settings are absent", async () => {
    const cfg = readConnectorConfig({});
    expect(cfg.enabled).toBe(false);
    let called = 0;
    const connector = createPortalConnector({
      ...cfg,
      transport: () => {
        called += 1;
        return Promise.resolve({ ok: true, status: 200 });
      },
    });
    const record = createLocalRunRecord({
      runId: "run-off",
      startedAt: "2026-12-12T00:00:00Z",
      finishedAt: "2026-12-12T00:00:01Z",
      environment: "dev",
      applicationVersion: "1.0.0",
      status: "passed",
      results: [],
    });
    const res = await connector.submitRunRecord(record);
    expect(res.enabled).toBe(false);
    expect(res.delivered).toBe(false);
    expect(called).toBe(0);
  });

  it("delivers with preserved IDs, spools on outage, replays later, and flags unreviewed revisions", async () => {
    const spoolDir = mkdtempSync(path.join(tmpdir(), "upf-connector-spool-"));
    if (process.platform !== "win32") {
      chmodSync(spoolDir, 0o755);
    }
    try {
      let online = false;
      const deliveredBodies: string[] = [];
      const transport: PortalTransport = ({ body }) => {
        if (!online) {
          return Promise.resolve({ ok: false, status: 503 });
        }
        deliveredBodies.push(body);
        return Promise.resolve({ ok: true, status: 201 });
      };

      const cfg = readConnectorConfig({
        BPS_PORTAL_ENDPOINT: "https://portal.example.test",
        BPS_PORTAL_TOKEN: "SYNTHETIC_PROJECT_TOKEN",
        BPS_PROJECT_ID: "proj-1",
        BPS_SPOOL_DIR: spoolDir,
      });
      const connector = createPortalConnector({ ...cfg, transport });

      const record = createLocalRunRecord({
        runId: "run-100",
        startedAt: "2026-12-12T00:00:00Z",
        finishedAt: "2026-12-12T00:00:02Z",
        environment: "staging",
        applicationVersion: "2.0.0",
        status: "passed",
        results: [
          {
            testId: "perm_id_1",
            testRevision: "rev_unapproved",
            applicationVersion: "2.0.0",
            environment: "staging",
            attemptNumber: 1,
            status: "passed",
            durationMs: 100,
          },
        ],
      });

      const failedDelivery = await connector.submitRunRecord(record, {
        approvedRevisions: { perm_id_1: "rev_approved" },
      });
      expect(failedDelivery.delivered).toBe(false);
      expect(failedDelivery.spooled).toBe(true);
      if (process.platform !== "win32" && failedDelivery.spoolPath) {
        expect(statSync(spoolDir).mode & 0o777).toBe(0o700);
        expect(statSync(failedDelivery.spoolPath).mode & 0o777).toBe(0o600);
      }
      expect(deliveredBodies).toHaveLength(0);

      online = true;
      const flushed = await connector.flushSpool();
      expect(flushed).toEqual({
        flushedCount: 1,
        remainingCount: 0,
        quarantinedCount: 0,
      });
      expect(deliveredBodies).toHaveLength(1);
      expect(deliveredBodies[0]).toContain("perm_id_1");
      expect(deliveredBodies[0]).toContain('"reviewStatus":"unreviewed"');
      expect(deliveredBodies[0]).toContain('"acceptedForRelease":false');

      const reviewStates = classifyReviewStates(record.results, {
        perm_id_1: "rev_approved",
      });
      expect(reviewStates[0].reviewStatus).toBe("unreviewed");
      expect(reviewStates[0].acceptedForRelease).toBe(false);
    } finally {
      rmSync(spoolDir, { recursive: true, force: true });
    }
  });

  it("rejects non-HTTPS endpoints when no custom transport is provided", () => {
    expect(() =>
      createPortalConnector({
        enabled: true,
        endpoint: "http://portal.example.test",
        token: "SYNTHETIC_PROJECT_TOKEN",
      }),
    ).toThrow(/https:\/\//);
  });

  if (process.platform !== "win32") {
    it("rejects symlinked spool directories instead of writing through them", async () => {
      const root = mkdtempSync(path.join(tmpdir(), "upf-connector-sym-"));
      try {
        const realTarget = path.join(root, "real-spool");
        const linkPath = path.join(root, "sym-spool");
        mkdirSync(realTarget, { recursive: true });
        symlinkSync(realTarget, linkPath);
        const connector = createPortalConnector({
          enabled: true,
          endpoint: "https://portal.example.test",
          token: "SYNTHETIC_PROJECT_TOKEN",
          spoolDir: linkPath,
          transport: () => Promise.resolve({ ok: false, status: 503 }),
        });
        const record = createLocalRunRecord({
          runId: "run-sym",
          startedAt: "2026-12-12T00:00:00Z",
          finishedAt: "2026-12-12T00:00:01Z",
          environment: "dev",
          applicationVersion: "1.0.0",
          status: "passed",
          results: [],
        });
        const symOutcome = await connector.submitRunRecord(record);
        expect(symOutcome.delivered).toBe(false);
        expect(symOutcome.spooled).toBe(false);
        expect(symOutcome.reason).toContain("status 503");
        expect(symOutcome.reason).toMatch(/real directory/i);

        writeFileSync(
          path.join(realTarget, "1700000000000-entry.json"),
          JSON.stringify({
            schemaVersion: 1,
            id: "1700000000000-entry",
            kind: "run-record",
            endpointPath: "/api/v1/runs",
            payload: { leaked: true },
            createdAt: "2026-12-12T00:00:00Z",
          }),
          "utf8",
        );
        let replayCalled = false;
        const replayConnector = createPortalConnector({
          enabled: true,
          endpoint: "https://portal.example.test",
          token: "SYNTHETIC_PROJECT_TOKEN",
          spoolDir: linkPath,
          transport: () => {
            replayCalled = true;
            return Promise.resolve({ ok: true, status: 200 });
          },
        });
        await expect(replayConnector.flushSpool()).rejects.toThrow(
          /real directory/i,
        );
        expect(replayCalled).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it("never treats Object.prototype keys in approvedRevisions as approved revisions", () => {
    const states = classifyReviewStates(
      [
        {
          testId: "toString",
          testRevision: "rev-proto",
          status: "passed",
        },
        {
          testId: "__proto__",
          testRevision: "rev-proto",
          status: "passed",
        },
        {
          testId: "constructor",
          testRevision: "anything",
          status: "passed",
        },
      ],
      {},
    );
    expect(states[0].reviewStatus).toBe("unreviewed");
    expect(states[0].acceptedForRelease).toBe(false);
    expect(states[1].reviewStatus).toBe("unreviewed");
    expect(states[1].acceptedForRelease).toBe(false);
  });

  it("rejects unsafe projectId identifiers and dot-segment spool endpointPaths", async () => {
    for (const badId of ["../admin", "proj/sub", "proj?a=1", "proj#frag"]) {
      expect(() =>
        createPortalConnector({
          enabled: true,
          endpoint: "https://portal.example.test",
          token: "SYNTHETIC_PROJECT_TOKEN",
          projectId: badId,
        }),
      ).toThrow(/projectId/i);
    }

    const spoolDir = mkdtempSync(path.join(tmpdir(), "upf-spool-path-"));
    try {
      const badPaths = [
        "/../admin",
        "/api/./runs",
        "/%2e%2e/admin",
        "/runs?foo=bar",
      ];
      badPaths.forEach((endpointPath, idx) => {
        writeFileSync(
          path.join(spoolDir, `170000000000${String(idx)}-bad.json`),
          JSON.stringify({
            schemaVersion: 1,
            id: `170000000000${String(idx)}-bad`,
            kind: "run-record",
            endpointPath,
            payload: {},
            createdAt: "2026-12-12T00:00:00Z",
          }),
          "utf8",
        );
      });
      let sent = 0;
      const connector = createPortalConnector({
        enabled: true,
        endpoint: "https://portal.example.test",
        token: "SYNTHETIC_PROJECT_TOKEN",
        spoolDir,
        transport: () => {
          sent += 1;
          return Promise.resolve({ ok: true, status: 200 });
        },
      });
      const flushed = await connector.flushSpool();
      expect(flushed).toEqual({
        flushedCount: 0,
        remainingCount: 0,
        quarantinedCount: badPaths.length,
      });
      expect(sent).toBe(0);
    } finally {
      rmSync(spoolDir, { recursive: true, force: true });
    }
  });

  it("quarantines corrupt JSON, 4xx poison entries, keeps 5xx retryable, honors AbortSignal, rejects bad URLs, and preserves transport error on writeSpoolEntry failure", async () => {
    for (const badUrl of [
      "https://user:pass@portal.example.test",
      "https://portal.example.test?foo=bar",
      "https://portal.example.test#frag",
    ]) {
      expect(() =>
        createPortalConnector({
          enabled: true,
          endpoint: badUrl,
          token: "SYNTHETIC_PROJECT_TOKEN",
        }),
      ).toThrow(/credentials|query|fragment/i);
    }

    const spoolDir = mkdtempSync(path.join(tmpdir(), "upf-spool-poison-"));
    try {
      // Corrupt JSON
      writeFileSync(path.join(spoolDir, "1-corrupt.json"), "{not-json", "utf8");
      // Valid entry returning 422 (non-retryable poison)
      writeFileSync(
        path.join(spoolDir, "2-422.json"),
        JSON.stringify({
          schemaVersion: 1,
          id: "2-422",
          kind: "run-record",
          endpointPath: "/runs/local-records",
          payload: { id: "poison" },
          createdAt: "2026-12-12T00:00:00Z",
        }),
        "utf8",
      );
      // Valid entry returning 503 (transient, must stay in spool)
      writeFileSync(
        path.join(spoolDir, "3-503.json"),
        JSON.stringify({
          schemaVersion: 1,
          id: "3-503",
          kind: "run-record",
          endpointPath: "/runs/local-records",
          payload: { id: "transient" },
          createdAt: "2026-12-12T00:00:00Z",
        }),
        "utf8",
      );
      let calls = 0;
      const connector = createPortalConnector({
        enabled: true,
        endpoint: "https://portal.example.test",
        token: "SYNTHETIC_PROJECT_TOKEN",
        spoolDir,
        transport: ({ body }) => {
          calls += 1;
          if (body.includes("poison")) {
            return Promise.resolve({ ok: false, status: 422 });
          }
          return Promise.resolve({ ok: false, status: 503 });
        },
      });
      const flushed = await connector.flushSpool();
      expect(flushed).toEqual({
        flushedCount: 0,
        remainingCount: 1,
        quarantinedCount: 2,
      });
      expect(calls).toBe(3); // 1 attempt for 422 (no retry), 2 attempts for 503 (1 retry)

      // Pre-aborted signal must not call transport or quarantine
      const ac = new AbortController();
      ac.abort();
      const abortedFlush = await connector.flushSpool(ac.signal);
      expect(abortedFlush).toEqual({
        flushedCount: 0,
        remainingCount: 1,
        quarantinedCount: 0,
      });
      expect(calls).toBe(3);

      // Default fetch transport applies timeoutMs via AbortSignal
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(
              Object.assign(new Error("timed out"), { name: "TimeoutError" }),
            );
          });
        });
      try {
        const timeoutConnector = createPortalConnector({
          enabled: true,
          endpoint: "https://portal.example.test",
          token: "SYNTHETIC_PROJECT_TOKEN",
          timeoutMs: 25,
        });
        const record = createLocalRunRecord({
          runId: "run-timeout",
          startedAt: "2026-12-12T00:00:00Z",
          finishedAt: "2026-12-12T00:00:01Z",
          environment: "dev",
          applicationVersion: "1.0.0",
          status: "passed",
          results: [],
        });
        const timeoutOutcome = await timeoutConnector.submitRunRecord(record);
        expect(timeoutOutcome.delivered).toBe(false);
        expect(timeoutOutcome.spooled).toBe(false);
        expect(timeoutOutcome.reason).toMatch(/timed out/i);
      } finally {
        globalThis.fetch = originalFetch;
      }

      // writeSpoolEntry failure preserves original transport error context
      const fileAsSpoolDir = path.join(spoolDir, "not-a-dir");
      writeFileSync(fileAsSpoolDir, "block", "utf8");
      const failingSpoolConnector = createPortalConnector({
        enabled: true,
        endpoint: "https://portal.example.test",
        token: "SYNTHETIC_PROJECT_TOKEN",
        spoolDir: fileAsSpoolDir,
        transport: () => Promise.resolve({ ok: false, status: 503 }),
      });
      const record = createLocalRunRecord({
        runId: "run-spool-write-fail",
        startedAt: "2026-12-12T00:00:00Z",
        finishedAt: "2026-12-12T00:00:01Z",
        environment: "dev",
        applicationVersion: "1.0.0",
        status: "passed",
        results: [],
      });
      const writeFailOutcome =
        await failingSpoolConnector.submitRunRecord(record);
      expect(writeFailOutcome.delivered).toBe(false);
      expect(writeFailOutcome.spooled).toBe(false);
      expect(writeFailOutcome.reason).toContain("status 503");
      expect(writeFailOutcome.reason).toContain("spool write failed:");
    } finally {
      rmSync(spoolDir, { recursive: true, force: true });
    }
  });
});
