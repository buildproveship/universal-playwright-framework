import { z } from "zod";
import { referenceSchema } from "../schema/reference";

export const MAX_INPUT_DOCUMENT_BYTES = 64 * 1024;
export const MAX_PREPARED_SCENARIOS = 100;

export const identifierSchema = referenceSchema;
export const revisionSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);
const scenarioIdSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/);
const fixtureValueContentSchema = z.union([
  z.string().max(512),
  // Zod 4 numbers already reject Infinity and NaN.
  z.number(),
  z.boolean(),
  z.array(z.string().max(512)).max(25),
]);
const fixtureValueSchema = z
  .object({
    classification: z.enum(["non-sensitive", "secret"]),
    value: fixtureValueContentSchema,
  })
  .strict();
const fixtureFieldNameSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const fixtureValuesSchema = z
  .record(fixtureFieldNameSchema, fixtureValueSchema)
  .superRefine((values, context) => {
    const entries = Object.entries(values);
    if (entries.length > 32) {
      context.addIssue({
        code: "custom",
        message: "Fixture fields are missing or exceed the limit",
      });
    }
  });
export type FixtureValues = z.infer<typeof fixtureValuesSchema>;

const fixtureFieldSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("string"),
      maxLength: z.number().int().min(1).max(512),
    })
    .strict(),
  z
    .object({
      type: z.literal("string-list"),
      maxItems: z.number().int().min(1).max(25),
      maxLength: z.number().int().min(1).max(512),
    })
    .strict(),
  z.object({ type: z.literal("number") }).strict(),
  z.object({ type: z.literal("boolean") }).strict(),
]);
const fixtureFieldMapSchema = z
  .record(fixtureFieldNameSchema, fixtureFieldSchema)
  .superRefine((fields, context) => {
    if (Object.keys(fields).length > 32) {
      context.addIssue({
        code: "custom",
        message: "Fixture field limit exceeded",
      });
    }
  });
export const fixturePolicySchema = z
  .object({
    version: z.literal(1),
    id: identifierSchema,
    revision: revisionSchema,
    sharedFields: fixtureFieldMapSchema,
    scenarioFields: z.record(scenarioIdSchema, fixtureFieldMapSchema),
  })
  .strict()
  .superRefine((policy, context) => {
    if (Object.keys(policy.scenarioFields).length > MAX_PREPARED_SCENARIOS) {
      context.addIssue({
        code: "custom",
        message: "Scenario fixture policy limit exceeded",
      });
    }
    const sharedNames = Object.keys(policy.sharedFields);
    for (const fields of Object.values(policy.scenarioFields)) {
      const fieldNames = Object.keys(fields);
      if (fieldNames.length + sharedNames.length > 32) {
        context.addIssue({
          code: "custom",
          message: "Scenario fixture field limit exceeded",
        });
      }
      if (fieldNames.some((name) => sharedNames.includes(name))) {
        context.addIssue({
          code: "custom",
          message: "Shared fixture fields cannot be redeclared",
        });
      }
    }

    const allFieldNames = [...sharedNames];
    for (const fields of Object.values(policy.scenarioFields)) {
      allFieldNames.push(...Object.keys(fields));
    }
    const credentialName =
      /password|passwd|passcode|secret|token|credential|authorization|cookie|apikey|accesskey|privatekey/;
    if (
      allFieldNames.some((name) =>
        credentialName.test(name.replace(/[^A-Za-z0-9]/g, "").toLowerCase()),
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Credential fields cannot be fixture data",
      });
    }
  });

export const environmentSchema = z
  .object({
    id: identifierSchema,
    revision: revisionSchema,
    approvedOrigin: z.string().min(1).max(2_048),
    initialTargetUrl: z.string().min(1).max(2_048),
  })
  .strict();
const environmentReferenceSchema = z
  .object({
    id: identifierSchema,
    revision: revisionSchema,
    approvedOrigin: z.string().min(1).max(2_048),
  })
  .strict();
export const dataReferencePreparationSchema = z
  .object({
    selection: z.unknown(),
    approvedCatalogue: z.unknown(),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    approvedEnvironment: environmentReferenceSchema,
  })
  .strict();
const accountSchema = z
  .object({
    reference: identifierSchema,
    secretReference: identifierSchema,
  })
  .strict();
const fixtureDataReferenceSchema = z
  .object({
    dataset: z
      .object({ id: scenarioIdSchema, revision: scenarioIdSchema })
      .strict(),
    rowId: scenarioIdSchema,
    secret: z
      .object({ id: scenarioIdSchema, revision: scenarioIdSchema })
      .strict()
      .optional(),
  })
  .strict();
const cleanupSchema = z
  .object({
    reference: identifierSchema,
    authorizationRevision: revisionSchema,
    requested: z.literal(true),
  })
  .strict();
const scenarioInputSchema = z
  .object({
    id: scenarioIdSchema,
    values: fixtureValuesSchema,
    dataReference: fixtureDataReferenceSchema.optional(),
    accountReference: z.string().max(128),
    cleanup: cleanupSchema,
  })
  .strict();
export const fixtureRevisionSchema = z
  .object({
    version: z.literal(1),
    fixtureRevision: revisionSchema,
    environment: environmentSchema,
    accounts: z.array(accountSchema).max(MAX_PREPARED_SCENARIOS),
    scenarios: z.array(scenarioInputSchema).max(MAX_PREPARED_SCENARIOS),
  })
  .strict();
