import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ExecutionStatus } from "../execution/limits";
import {
  localRunRecordSchema,
  renderLocalHtmlReport,
  type LocalRunRecord,
  type LocalTestResult,
} from "./html";
import {
  redactRecordData,
  saveEvidenceArtifact,
  type EvidenceArtifactRecord,
  type EvidenceKind,
  type RedactionPolicy,
  type RedactionSummary,
} from "./redaction";

export {
  reportUnavailableCheck,
  type UnavailableCheckReport,
} from "../reporting/check-availability";
export {
  localRunRecordSchema,
  localTestResultSchema,
  renderLocalHtmlReport,
  type LocalRunRecord,
  type LocalTestResult,
} from "./html";
export {
  redactRecordData,
  saveEvidenceArtifact,
  type EvidenceArtifactRecord,
  type EvidenceKind,
  type RedactionPolicy,
  type RedactionSummary,
};

export function createLocalRunRecord(
  input: {
    readonly runId: string;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly environment: string;
    readonly applicationVersion: string;
    readonly environmentVersion?: string;
    readonly status: ExecutionStatus;
    readonly results: readonly LocalTestResult[];
  },
  redactionPolicy?: RedactionPolicy,
): LocalRunRecord {
  const { value: redactedResults, summary } = redactRecordData(
    input.results,
    redactionPolicy,
  );
  return localRunRecordSchema.parse({
    schemaVersion: 1,
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    environment: input.environment,
    applicationVersion: input.applicationVersion,
    ...(input.environmentVersion
      ? { environmentVersion: input.environmentVersion }
      : {}),
    status: input.status,
    redaction: summary,
    results: redactedResults,
  });
}

export function writeLocalRunReport(
  outputDir: string,
  record: LocalRunRecord,
  redactionPolicy?: RedactionPolicy,
): { readonly jsonPath: string; readonly htmlPath: string } {
  const { value: redactedResults, summary } = redactRecordData(
    record.results,
    redactionPolicy,
  );
  const existingRules = Array.isArray(record.redaction.rulesApplied)
    ? record.redaction.rulesApplied
    : [];
  const existingCount =
    typeof record.redaction.redactedCount === "number"
      ? record.redaction.redactedCount
      : 0;
  const sanitizedRecord = localRunRecordSchema.parse({
    ...record,
    redaction: {
      applied: true,
      rulesApplied: [
        ...new Set([...existingRules, ...summary.rulesApplied]),
      ].sort(),
      redactedCount: existingCount + summary.redactedCount,
    },
    results: redactedResults,
  });
  mkdirSync(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, "run-record.json");
  const htmlPath = path.join(outputDir, "report.html");
  writeFileSync(
    jsonPath,
    `${JSON.stringify(sanitizedRecord, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(htmlPath, renderLocalHtmlReport(sanitizedRecord), "utf8");
  return { jsonPath, htmlPath };
}
