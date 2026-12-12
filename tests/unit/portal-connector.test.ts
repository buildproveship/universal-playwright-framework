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
      expect(flushed).toEqual({ flushedCount: 1, remainingCount: 0 });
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
        await expect(connector.submitRunRecord(record)).rejects.toThrow(
          /real directory/i,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
