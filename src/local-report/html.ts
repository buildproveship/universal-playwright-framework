import { z } from "zod";
import { EXECUTION_STATUSES } from "../execution/limits";

const evidenceArtifactSchema = z.discriminatedUnion("captureStatus", [
  z
    .object({
      kind: z.enum(["trace", "screenshot", "video", "log"]),
      captureStatus: z.literal("captured"),
      relativePath: z.string().min(1),
      contentHash: z.string().regex(/^[a-f0-9]{64}$/),
      byteSize: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.enum(["trace", "screenshot", "video", "log"]),
      captureStatus: z.literal("unavailable"),
      reason: z.string().min(1),
    })
    .strict(),
]);

export const localTestResultSchema = z
  .object({
    testId: z.string().min(1),
    testRevision: z.string().min(1),
    title: z.string().min(1).optional(),
    applicationVersion: z.string().min(1),
    environment: z.string().min(1),
    attemptNumber: z.number().int().positive(),
    status: z.enum(EXECUTION_STATUSES),
    durationMs: z.number().nonnegative(),
    environmentProfile: z.string().min(1).optional(),
    errorSummary: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    evidence: z.array(evidenceArtifactSchema).default([]),
  })
  .strict();

export const localRunRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: z.string().min(1),
    startedAt: z.string().min(1),
    finishedAt: z.string().min(1),
    environment: z.string().min(1),
    applicationVersion: z.string().min(1),
    environmentVersion: z.string().min(1).optional(),
    status: z.enum(EXECUTION_STATUSES),
    redaction: z
      .object({
        applied: z.literal(true),
        rulesApplied: z.array(z.string()),
        redactedCount: z.number().int().nonnegative(),
      })
      .strict(),
    results: z.array(localTestResultSchema),
  })
  .strict();

export type LocalTestResult = z.input<typeof localTestResultSchema>;
export type LocalRunRecord = z.infer<typeof localRunRecordSchema>;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderLocalHtmlReport(record: LocalRunRecord): string {
  const rows = record.results
    .map((item) => {
      const evidenceSummary =
        item.evidence.length === 0
          ? "none"
          : item.evidence
              .map((ev) =>
                ev.captureStatus === "captured"
                  ? `${ev.kind}: ${escapeHtml(ev.relativePath)} (${ev.contentHash.slice(0, 12)})`
                  : `${ev.kind}: unavailable (${escapeHtml(ev.reason)})`,
              )
              .join("<br/>");
      return `<tr>
        <td><code>${escapeHtml(item.testId)}</code></td>
        <td><code>${escapeHtml(item.testRevision.slice(0, 16))}</code></td>
        <td>${escapeHtml(item.environment)}${item.environmentProfile ? ` (${escapeHtml(item.environmentProfile)})` : ""}</td>
        <td>${String(item.attemptNumber)}</td>
        <td><strong>${escapeHtml(item.status)}</strong></td>
        <td>${String(item.durationMs)} ms</td>
        <td>${evidenceSummary}</td>
      </tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Local Run Report - ${escapeHtml(record.runId)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; color: #111827; background: #f9fafb; }
  .card { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; background: #ffffff; }
  th, td { border: 1px solid #e5e7eb; padding: 8px 10px; text-align: left; font-size: 13px; vertical-align: top; }
  th { background: #f3f4f6; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Run ${escapeHtml(record.runId)} — ${escapeHtml(record.status)}</h1>
    <p>Environment: <strong>${escapeHtml(record.environment)}</strong> | App version: <code>${escapeHtml(record.applicationVersion)}</code> | Started: ${escapeHtml(record.startedAt)} | Finished: ${escapeHtml(record.finishedAt)}</p>
    <p>Redaction applied: <strong>${String(record.redaction.applied)}</strong> (${String(record.redaction.redactedCount)} redactions; rules: ${escapeHtml(record.redaction.rulesApplied.join(", ") || "default")})</p>
  </div>
  <table>
    <thead>
      <tr><th>Test ID</th><th>Revision</th><th>Environment</th><th>Attempt</th><th>Status</th><th>Duration</th><th>Evidence</th></tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>
</body>
</html>
`;
}
