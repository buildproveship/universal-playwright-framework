// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-46 local run records, content-hashed evidence capture and failure honesty, header/field redaction, and JSON + self-contained XSS-safe HTML reporting.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createLocalRunRecord,
  saveEvidenceArtifact,
  writeLocalRunReport,
} from "../../src/local-report/v1";

describe("BPSRUN-46 local run record and evidence", () => {
  it("records full test metadata, content-hashed evidence, redaction, and writes JSON + HTML", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-local-report-"));
    const canary = "SYNTHETIC_TOKEN_CANARY_46";
    try {
      const logEvidence = saveEvidenceArtifact({
        outputDir: dir,
        testId: "test_checkout",
        attemptNumber: 1,
        kind: "log",
        fileName: "console.log",
        content: `Authorization: Bearer ${canary}\nstep completed`,
        redactionPolicy: { secretValues: [canary] },
      });
      const missingTrace = saveEvidenceArtifact({
        outputDir: dir,
        testId: "test_checkout",
        attemptNumber: 1,
        kind: "trace",
        fileName: "trace.zip",
        sourceFilePath: path.join(dir, "does-not-exist.zip"),
      });

      expect(logEvidence.captureStatus).toBe("captured");
      expect(missingTrace.captureStatus).toBe("unavailable");
      if (logEvidence.captureStatus === "captured") {
        const logText = readFileSync(
          path.join(dir, logEvidence.relativePath),
          "utf8",
        );
        expect(logText).not.toContain(canary);
      }

      const record = createLocalRunRecord(
        {
          runId: "run-local-1",
          startedAt: "2026-12-12T00:00:00Z",
          finishedAt: "2026-12-12T00:00:05Z",
          environment: "staging",
          applicationVersion: "1.4.0",
          environmentVersion: "env-2",
          status: "cancelled",
          results: [
            {
              testId: "test_checkout",
              testRevision: "a".repeat(64),
              title: "<script>alert(1)</script>",
              applicationVersion: "1.4.0",
              environment: "staging",
              attemptNumber: 1,
              status: "cancelled",
              durationMs: 150,
              errorSummary: `Auth failed with ${canary}`,
              metadata: {
                headers: { Authorization: `Bearer ${canary}` },
                password: "secret-password",
              },
              evidence: [logEvidence, missingTrace],
            },
          ],
        },
        { secretValues: [canary] },
      );

      expect(record.redaction.applied).toBe(true);
      expect(record.redaction.redactedCount).toBeGreaterThanOrEqual(3);
      const written = writeLocalRunReport(dir, record);
      const jsonText = readFileSync(written.jsonPath, "utf8");
      const htmlText = readFileSync(written.htmlPath, "utf8");
      expect(jsonText).not.toContain(canary);
      expect(jsonText).not.toContain("secret-password");
      expect(htmlText).not.toContain(canary);
      expect(htmlText).toContain("Redaction applied: <strong>true</strong>");
      expect(htmlText).not.toContain("https://");

      const bufferedLog = saveEvidenceArtifact({
        outputDir: dir,
        testId: "test_checkout",
        attemptNumber: 2,
        kind: "log",
        fileName: "buffered.log",
        content: Buffer.from(`Authorization: Bearer ${canary}`, "utf8"),
        redactionPolicy: { secretValues: [canary] },
      });
      expect(bufferedLog.captureStatus).toBe("captured");
      if (bufferedLog.captureStatus === "captured") {
        const bufferedText = readFileSync(
          path.join(dir, bufferedLog.relativePath),
          "utf8",
        );
        expect(bufferedText).not.toContain(canary);
      }

      for (const badName of ["..\\outside.log", "../escape.log", "..", "."]) {
        const rejected = saveEvidenceArtifact({
          outputDir: dir,
          testId: "test_checkout",
          attemptNumber: 2,
          kind: "log",
          fileName: badName,
          content: "safe",
        });
        expect(rejected.captureStatus).toBe("unavailable");
      }

      const forgedDir = path.join(dir, "forged-out");
      const forgedWritten = writeLocalRunReport(
        forgedDir,
        {
          schemaVersion: 1,
          runId: "run-forged-1",
          startedAt: "2026-12-12T00:00:00Z",
          finishedAt: "2026-12-12T00:00:01Z",
          environment: "staging",
          applicationVersion: "1.4.0",
          status: "failed",
          redaction: { applied: true, rulesApplied: [], redactedCount: 0 },
          results: [
            {
              testId: "test_forged",
              testRevision: "b".repeat(64),
              applicationVersion: "1.4.0",
              environment: "staging",
              attemptNumber: 1,
              status: "failed",
              durationMs: 25,
              errorSummary: `Leaked ${canary}`,
              metadata: {
                headers: { Authorization: `Bearer ${canary}` },
                password: "forged-secret-password",
              },
              evidence: [],
            },
          ],
        },
        { secretValues: [canary] },
      );
      const forgedJson = readFileSync(forgedWritten.jsonPath, "utf8");
      const forgedHtml = readFileSync(forgedWritten.htmlPath, "utf8");
      expect(forgedJson).not.toContain(canary);
      expect(forgedJson).not.toContain("forged-secret-password");
      expect(forgedHtml).not.toContain(canary);
      const parsedForged = JSON.parse(forgedJson) as {
        readonly redaction: { readonly redactedCount: number };
      };
      expect(parsedForged.redaction.redactedCount).toBe(3);

      const oversized = saveEvidenceArtifact({
        outputDir: dir,
        testId: "test_checkout",
        attemptNumber: 1,
        kind: "log",
        fileName: "big.log",
        content: "x".repeat(64),
        maxBytes: 16,
      });
      expect(oversized.captureStatus).toBe("unavailable");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
