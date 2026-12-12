import { z } from "zod";
import { referenceSchema } from "../schema/reference";
import {
  cleanupDiagnosticsSchema,
  v2ApprovalSchema,
  v2BindingSchema,
  v2CleanupStatus,
  v2Failures,
  v2InputsSchema,
  v2LifecycleSchema,
  v2RejectedSchema,
  v2RequestSchema,
  v2Statuses,
  v2TargetSchema,
} from "./v2-schemas";

export const v2StepName = z.enum([
  "the synthetic reviewed page is open",
  "I open owned local account registration",
  "the owned local account registration page is visible",
  "I return from owned local account registration to sign in",
  "the owned local sign in page is visible",
]);
const reason = z.enum([
  "The business step failed; raw error details are withheld.",
  "The step is pending and did not execute.",
  "No step implementation matched; the step did not execute.",
  "The step was skipped after an earlier unfinished step.",
  "Multiple step implementations matched; no successful result is claimed.",
  "Cucumber did not provide a recognized step outcome.",
]);
const reportScenario = z
  .object({
    scenarioId: z.literal("local-demo-navigation"),
    featureName: z.literal("Execute reviewed synthetic scenarios").optional(),
    scenarioName: z
      .literal("A visitor opens account registration and returns to sign in")
      .optional(),
    status: v2Statuses,
    executionState: z.enum(["executed", "not_executed", "unknown"]),
    evidenceStatus: z.enum(["available", "unavailable"]),
    evidenceReason: z
      .enum([
        "Cucumber scenario evidence contained an unapproved reference and was rejected.",
        "Cucumber scenario evidence was unavailable; no artifact was fabricated.",
      ])
      .optional(),
    cleanupStatus: v2CleanupStatus,
    steps: z
      .array(
        z
          .object({
            name: v2StepName,
            status: z.enum([
              "passed",
              "failed",
              "skipped",
              "pending",
              "undefined",
              "ambiguous",
              "unknown",
            ]),
            reason: reason.optional(),
          })
          .strict(),
      )
      .max(5),
  })
  .strict();
const counts = z
  .object({
    passed: z.number().int().min(0).max(1),
    passed_after_retry: z.literal(0),
    failed: z.number().int().min(0).max(1),
    incomplete: z.number().int().min(0).max(1),
    timed_out: z.number().int().min(0).max(1),
    cancelled: z.number().int().min(0).max(1),
  })
  .strict();
const reportSchema = z
  .object({
    schemaVersion: z.literal(1),
    label: z.literal("SYNTHETIC — NOT CUSTOMER ACCEPTANCE"),
    runReference: z.uuid(),
    sourceRevision: referenceSchema,
    status: v2Statuses,
    totals: z
      .object({
        countedUnit: z.literal("scenarios"),
        scenarioCount: z.number().int().min(0).max(1),
        attemptCount: z.number().int().min(0).max(1),
        notExecutedScenarioCount: z.number().int().min(0).max(1),
        scenarioOutcomes: counts,
        attemptOutcomes: counts,
      })
      .strict(),
    scenarios: z.array(reportScenario).max(1),
    attempts: z
      .array(
        z
          .object({
            attemptNumber: z.literal(1),
            diagnosticReference: z.uuid(),
            status: v2Statuses,
            scenarios: z.array(reportScenario).max(1),
          })
          .strict(),
      )
      .max(1),
    artifacts: z
      .object({
        status: z.literal("withheld"),
        types: z.tuple([
          z.literal("screenshots"),
          z.literal("logs"),
          z.literal("traces"),
        ]),
        reason: z.literal(
          "Screenshots, logs, and traces are not collected or attached by this local reporting slice.",
        ),
      })
      .strict(),
  })
  .strict();
export const v2AcceptedSchema = z
  .object({
    version: z.literal(2),
    accepted: z.literal(true),
    run: v2RequestSchema.shape.run,
    target: v2TargetSchema,
    binding: v2BindingSchema,
    callerId: referenceSchema,
    approval: v2ApprovalSchema,
    inputs: v2InputsSchema,
    report: reportSchema,
    lifecycle: v2LifecycleSchema
      .extend({
        attempts: z
          .array(
            v2LifecycleSchema
              .extend({
                attemptNumber: z.literal(1),
                diagnosticReference: z.uuid(),
                scenarios: z
                  .array(
                    z
                      .object({
                        scenarioId: z.literal("local-demo-navigation"),
                        cleanupStatus: v2CleanupStatus,
                        cleanupFailures: v2Failures,
                        workerStopped: z.boolean(),
                      })
                      .strict(),
                  )
                  .max(1),
              })
              .strict(),
          )
          .max(1),
      })
      .strict(),
  })
  .strict();
export const v2DiagnosticEnvelopeSchema = z
  .object({
    diagnosticsVersion: z.literal(1),
    result: z.union([v2AcceptedSchema, v2RejectedSchema]),
    cleanupDiagnostics: z
      .array(
        cleanupDiagnosticsSchema.element
          .extend({
            attemptNumber: z.literal(1),
            scenarioId: z.literal("local-demo-navigation"),
          })
          .strict(),
      )
      .max(2)
      .refine(
        (items) =>
          new Set(items.map((item) => item.phase)).size === items.length,
      ),
  })
  .strict();

export type OwnedLocalResult =
  z.infer<typeof v2AcceptedSchema> | z.infer<typeof v2RejectedSchema>;
export type OwnedLocalDiagnosticEnvelope = z.infer<
  typeof v2DiagnosticEnvelopeSchema
>;
