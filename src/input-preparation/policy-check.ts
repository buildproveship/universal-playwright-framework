import {
  verifyDataReferenceBinding,
  type ReviewedDataReferences,
} from "./data-references";
import { dataReferencePreparationSchema, type FixtureValues } from "./schemas";
import {
  failPreparation,
  type ReviewedDataReferenceInput,
  type ReviewedFixtureFieldPolicy,
  type ReviewedFixtureFieldSchema,
} from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseOrigin(value: string): URL | undefined {
  try {
    const parsed = new URL(value);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function copyValues(
  values: FixtureValues,
): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return Object.fromEntries(
    Object.entries(values).map(([field, fixtureValue]) => [
      field,
      Array.isArray(fixtureValue.value)
        ? [...fixtureValue.value]
        : fixtureValue.value,
    ]),
  );
}

function fixtureValueMatches(
  value: string | number | boolean | string[],
  schema: ReviewedFixtureFieldSchema,
): boolean {
  switch (schema.type) {
    case "string":
      return typeof value === "string" && value.length <= schema.maxLength;
    case "string-list":
      return (
        Array.isArray(value) &&
        value.length <= schema.maxItems &&
        value.every(
          (item) => typeof item === "string" && item.length <= schema.maxLength,
        )
      );
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
  }
}

export function fixtureFieldsMatchPolicy(
  values: FixtureValues,
  policy: ReviewedFixtureFieldPolicy,
  scenarioId: string,
): boolean {
  const fieldPolicy = {
    ...policy.sharedFields,
    ...policy.scenarioFields[scenarioId],
  };
  const compareNames = (left: string, right: string): number => {
    // Preserve the original locale-independent UTF-16 code-unit ordering.
    if (left < right) return -1;
    return Number(left > right);
  };
  const fixtureNames = Object.keys(values).sort(compareNames);
  const policyNames = Object.keys(fieldPolicy).sort(compareNames);
  // Empty values are valid only for an explicitly reviewed empty scenario policy.
  if (fixtureNames.length === 0) {
    return (
      policyNames.length === 0 &&
      Object.prototype.hasOwnProperty.call(policy.scenarioFields, scenarioId)
    );
  }
  return (
    fixtureNames.length === policyNames.length &&
    fixtureNames.every((name, index) => {
      const fixtureValue = values[name];
      const fieldSchema = fieldPolicy[name];
      return (
        name === policyNames[index] &&
        fixtureValue.classification === "non-sensitive" &&
        fixtureValueMatches(fixtureValue.value, fieldSchema)
      );
    })
  );
}

export function resolveReviewedDataReferences(
  dataReferenceInput: ReviewedDataReferenceInput | undefined,
  environment: { readonly id: string; readonly revision: string },
  approvedOrigin: URL,
): ReviewedDataReferences | undefined {
  if (dataReferenceInput === undefined) {
    return undefined;
  }
  const dataReferenceResult =
    dataReferencePreparationSchema.safeParse(dataReferenceInput);
  if (!dataReferenceResult.success) {
    return failPreparation(
      "invalid-data-reference",
      "Reviewed data references are missing or invalid",
    );
  }
  const reviewedOrigin = parseOrigin(
    dataReferenceResult.data.approvedEnvironment.approvedOrigin,
  );
  if (
    dataReferenceResult.data.approvedEnvironment.id !== environment.id ||
    dataReferenceResult.data.approvedEnvironment.revision !==
      environment.revision ||
    reviewedOrigin?.origin !== approvedOrigin.origin
  ) {
    return failPreparation(
      "invalid-environment",
      "Selected environment does not match the reviewed environment",
    );
  }
  try {
    return verifyDataReferenceBinding(
      dataReferenceResult.data.selection,
      dataReferenceResult.data.approvedCatalogue,
      dataReferenceResult.data.binding,
    );
  } catch (error) {
    const message =
      error instanceof Error &&
      error.message ===
        "Data reference review is stale; review the selected data again"
        ? error.message
        : "Data references are missing, invalid or unapproved";
    return failPreparation("invalid-data-reference", message);
  }
}
