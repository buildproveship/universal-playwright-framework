import { z } from "zod";
import { cleanupDiagnosticsSchema } from "../execution/cleanup-diagnostics";
import { EXECUTION_STATUSES } from "../execution/limits";
import { OWNED_LOCAL_LABEL_MAX_LENGTH } from "../execution/owned-local-labels";
import { referenceSchema } from "../schema/reference";

const reference = referenceSchema;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const v2ApprovalSchema = z
  .object({
    sourceRevision: reference,
    featureRevision: digest,
    implementationRevision: digest,
  })
  .strict();
export const v2InputsSchema = z
  .object({
    fixtureRevision: reference,
    environmentRevision: reference,
    policyRevision: reference,
  })
  .strict();
const labelSchema = z.string().min(1).max(OWNED_LOCAL_LABEL_MAX_LENGTH);
const labelsSchema = z
  .object({
    registerButton: labelSchema,
    registerHeading: labelSchema,
    signInHeading: labelSchema,
    signInReturn: labelSchema,
  })
  .partial()
  .strict()
  .describe(
    "Optional product copy the owned-local sign-in steps look for; omitted labels use BuildProveShip defaults.",
  );
export const v2TargetSchema = z
  .object({
    kind: z.literal("owned-local"),
    id: reference,
    labels: labelsSchema.optional(),
    origin: z
      .string()
      .max(100)
      .regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/)
      .describe(
        "Canonical owned loopback HTTP origin with an explicit non-default port in 1..65535; URL canonicalization is also validated at runtime.",
      )
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            url.protocol === "http:" &&
            url.hostname === "127.0.0.1" &&
            !!url.port &&
            url.origin === value
          );
        } catch {
          return false;
        }
      }),
  })
  .strict();
export const v2BindingSchema = z
  .object({
    tenantId: reference,
    projectId: reference,
    environmentId: reference,
    caseId: reference,
    caseRevision: z.number().int().positive(),
    caseSourceHash: digest,
    dataRevision: digest,
    configurationRevision: digest,
    implementationRevision: digest,
    approvalId: reference,
    attempt: z.literal(1),
  })
  .strict();
export const v2RequestSchema = z
  .object({
    version: z.literal(2),
    run: z
      .object({
        id: reference,
        gitRevision: z.string().regex(/^[a-f0-9]{40}$/),
      })
      .strict(),
    target: v2TargetSchema,
    scenarioIds: z.tuple([z.literal("local-demo-navigation")]),
    binding: v2BindingSchema,
    approval: v2ApprovalSchema,
    inputs: v2InputsSchema,
    limits: z
      .object({
        runTimeoutMs: z.number().int().min(50).max(120000),
        scenarioTimeoutMs: z.number().int().min(50).max(60000),
        maxConcurrentScenarios: z.literal(1),
        retryCount: z.literal(0),
      })
      .strict(),
  })
  .strict();
export const v2ContextSchema = z
  .object({
    version: z.literal(2),
    authorization: z.literal("owned-local"),
    callerId: reference,
    request: v2RequestSchema,
    approval: z
      .object({ active: z.boolean(), expiresAt: z.number().int().positive() })
      .strict(),
    browserExecutablePath: z.literal("/usr/bin/chromium").optional(),
  })
  .strict();

export type OwnedLocalRequest = z.infer<typeof v2RequestSchema>;
export type OwnedLocalContext = z.infer<typeof v2ContextSchema>;
export type TrustedOwnedLocalContext = OwnedLocalContext;

export const v2Statuses = z.enum(EXECUTION_STATUSES);
export const v2CleanupStatus = z.enum([
  "not_required",
  "confirmed",
  "failed",
  "unknown",
]);
export const v2Failures = z
  .array(
    z.enum([
      "execution-evidence-unavailable",
      "browser-process-state-unknown",
      "browser-launch-state-unknown",
      "temporary-report-cleanup",
      "attempt-cleanup-hook",
      "fixture-server-state-unknown",
      "fixture-server-close",
      "redirect-server-state-unknown",
      "redirect-server-close",
      "owned-process-terminated",
      "owned-process-state-unknown",
      "worker-start",
      "cleanup-evidence-missing",
      "prepared-input-missing",
      "scenario-not-started",
      "context-close",
      "browser-close",
      "cleanup-report",
    ]),
  )
  .max(20);
export const v2LifecycleSchema = z
  .object({
    resourceCleanup: z
      .object({
        status: v2CleanupStatus,
        failures: v2Failures,
        browserProcessStopped: z.boolean().nullable(),
        blockedTargetRequestCount: z.number().int().nonnegative(),
      })
      .strict(),
    dataRestoration: z
      .object({
        status: z.literal("unknown"),
        operationPerformed: z.literal(false),
      })
      .strict(),
  })
  .strict();
export const v2ErrorMessages = {
  INVALID_REQUEST: "Use the bounded owned-local v2 request.",
  INVALID_CONTEXT:
    "Obtain an active execution approval for these exact references.",
  STALE_REVIEW:
    "Restore or review the installed implementation before execution.",
} as const;
export const v2RejectedSchema = z
  .object({
    version: z.literal(2),
    accepted: z.literal(false),
    resourceAcquisition: z.literal("not_started"),
    error: z
      .object({
        code: z.enum(["INVALID_REQUEST", "INVALID_CONTEXT", "STALE_REVIEW"]),
        message: z.enum(Object.values(v2ErrorMessages)),
      })
      .strict(),
  })
  .strict();
export { cleanupDiagnosticsSchema };
