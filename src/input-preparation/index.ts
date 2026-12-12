import type { FeatureValidation } from "../validation/feature-validator";
import {
  selectApprovedScenarios,
  type ScenarioApproval,
  type ScenarioSelectionFilters,
} from "../validation/scenario-selector";
import {
  copyValues,
  fixtureFieldsMatchPolicy,
  isRecord,
  parseOrigin,
  resolveReviewedDataReferences,
} from "./policy-check";
import {
  environmentSchema,
  fixturePolicySchema,
  fixtureRevisionSchema,
  identifierSchema,
  MAX_INPUT_DOCUMENT_BYTES,
  MAX_PREPARED_SCENARIOS,
  revisionSchema,
} from "./schemas";
import {
  failPreparation,
  InputPreparationError,
  type PreparedInputDescriptor,
  type ReviewedDataReferenceInput,
  type ReviewedFixtureFieldPolicy,
  type RuntimeSecretProvider,
  type RuntimeSecretScope,
  type SecretReference,
} from "./types";

export {
  InputPreparationError,
  type PreparedInputDescriptor,
  type ReviewedDataReferenceInput,
  type ReviewedFixtureFieldPolicy,
  type RuntimeSecretProvider,
  type RuntimeSecretScope,
  type SecretReference,
};

export function prepareScenarioInputs(
  inputJson: string,
  validation: FeatureValidation,
  approval: ScenarioApproval,
  fixturePolicyInput: ReviewedFixtureFieldPolicy,
  filters: ScenarioSelectionFilters = {},
  dataReferenceInput?: ReviewedDataReferenceInput,
): PreparedInputDescriptor {
  const fixturePolicyResult = fixturePolicySchema.safeParse(fixturePolicyInput);
  if (!fixturePolicyResult.success) {
    return failPreparation(
      "invalid-fixture-policy",
      "Reviewed fixture field policy is missing or invalid",
    );
  }

  if (typeof inputJson !== "string") {
    return failPreparation("invalid-json", "Input must be valid JSON text");
  }
  if (Buffer.byteLength(inputJson, "utf8") > MAX_INPUT_DOCUMENT_BYTES) {
    return failPreparation(
      "input-too-large",
      "Input document exceeds the 64 KiB limit",
    );
  }

  let document: unknown;
  try {
    document = JSON.parse(inputJson) as unknown;
  } catch {
    return failPreparation("invalid-json", "Input document is malformed JSON");
  }
  if (!isRecord(document)) {
    return failPreparation(
      "invalid-scenario-data",
      "Scenario fixture fields or account references are missing or invalid",
    );
  }

  const environmentResult = environmentSchema.safeParse(document.environment);
  if (!environmentResult.success) {
    return failPreparation(
      "invalid-environment",
      "Approved environment settings are missing or invalid",
    );
  }
  const origin = parseOrigin(environmentResult.data.approvedOrigin);
  if (!origin) {
    return failPreparation(
      "invalid-environment",
      "Approved environment origin must be an HTTP(S) origin",
    );
  }
  const reviewedDataReferences = resolveReviewedDataReferences(
    dataReferenceInput,
    environmentResult.data,
    origin,
  );
  let target: URL | undefined;
  try {
    target = new URL(environmentResult.data.initialTargetUrl);
  } catch {
    target = undefined;
  }
  if (
    !target ||
    !["http:", "https:"].includes(target.protocol) ||
    target.origin !== origin.origin ||
    target.username !== "" ||
    target.password !== "" ||
    target.search !== "" ||
    target.hash !== ""
  ) {
    return failPreparation(
      "target-outside-approved-origin",
      "Initial target must be an HTTP(S) URL on the approved origin without query or fragment",
    );
  }

  const fixtureResult = fixtureRevisionSchema.safeParse(document);
  if (!fixtureResult.success) {
    return failPreparation(
      "invalid-scenario-data",
      "Scenario fixture fields or account references are missing or invalid",
    );
  }

  const selection = selectApprovedScenarios(validation, approval, filters);
  if (!validation.valid) {
    return failPreparation(
      "invalid-selection",
      "Input preparation requires a valid, bounded approved scenario selection",
    );
  }
  if (
    !selection.runnable ||
    selection.scenarios.length > MAX_PREPARED_SCENARIOS
  ) {
    return failPreparation(
      "invalid-selection",
      "Input preparation requires a valid, bounded approved scenario selection",
    );
  }

  // The selector only returns scenarios that carry an identifier.
  const selectedIds = selection.scenarios.map((scenario) => scenario.id);
  const selectedIdSet = new Set(selectedIds);
  if (
    reviewedDataReferences &&
    (reviewedDataReferences.rows.length !== selectedIds.length ||
      reviewedDataReferences.rows.some(
        (row) => !selectedIdSet.has(row.scenarioId),
      ))
  ) {
    return failPreparation(
      "invalid-data-reference",
      "Data references must exactly match the approved scenario selection",
    );
  }
  const scenarioInputs = fixtureResult.data.scenarios;
  if (
    !reviewedDataReferences &&
    scenarioInputs.some((scenario) => scenario.dataReference !== undefined)
  ) {
    return failPreparation(
      "invalid-data-reference",
      "Fixture data references require an approved data reference review",
    );
  }
  if (
    reviewedDataReferences?.rows.some((reference) => {
      const fixture = scenarioInputs.find(
        (scenario) => scenario.id === reference.scenarioId,
      );
      return (
        fixture?.dataReference?.rowId !== reference.rowId ||
        fixture.dataReference.dataset.id !== reference.dataset.id ||
        fixture.dataReference.dataset.revision !== reference.dataset.revision ||
        fixture.dataReference.secret?.id !== reference.secret?.id ||
        fixture.dataReference.secret?.revision !== reference.secret?.revision
      );
    })
  ) {
    return failPreparation(
      "invalid-data-reference",
      "Fixture rows do not match the reviewed dataset references",
    );
  }
  if (
    scenarioInputs.length !== selectedIds.length ||
    new Set(scenarioInputs.map((scenario) => scenario.id)).size !==
      scenarioInputs.length ||
    scenarioInputs.some((scenario) => !selectedIdSet.has(scenario.id))
  ) {
    return failPreparation(
      "invalid-scenario-data",
      "Scenario fixture data must exactly match the approved selection",
    );
  }
  const fixturePolicy = fixturePolicyResult.data as ReviewedFixtureFieldPolicy;
  if (
    selectedIds.some((id) => {
      const scenario = scenarioInputs.find((candidate) => candidate.id === id);
      return (
        !scenario ||
        !fixtureFieldsMatchPolicy(scenario.values, fixturePolicy, id)
      );
    })
  ) {
    return failPreparation(
      "invalid-scenario-data",
      "Scenario fixture fields do not match the reviewed field policy",
    );
  }

  const accounts = new Map(
    fixtureResult.data.accounts.map((account) => [account.reference, account]),
  );
  if (accounts.size !== fixtureResult.data.accounts.length) {
    return failPreparation(
      "invalid-account-reference",
      "Account references must be valid and unique",
    );
  }

  const usedAccountReferences = new Set<string>();
  const preparedScenarios = selection.scenarios.map((scenario) => {
    const fixture = scenarioInputs.find(
      (candidate) => candidate.id === scenario.id,
    );
    if (!fixture) {
      return failPreparation(
        "invalid-scenario-data",
        "Scenario fixture data must exactly match the approved selection",
      );
    }
    const dataReference = reviewedDataReferences?.rows.find(
      (reference) => reference.scenarioId === scenario.id,
    );
    if (reviewedDataReferences && !dataReference) {
      return failPreparation(
        "invalid-data-reference",
        "Data references must exactly match the approved scenario selection",
      );
    }
    const account = accounts.get(fixture.accountReference);
    if (
      !account ||
      !identifierSchema.safeParse(fixture.accountReference).success ||
      usedAccountReferences.has(fixture.accountReference)
    ) {
      return failPreparation(
        "invalid-account-reference",
        "Each approved scenario requires its own valid account reference",
      );
    }
    if (
      dataReference?.secret &&
      account.secretReference !== dataReference.secret.id
    ) {
      return failPreparation(
        "invalid-account-reference",
        "Account secret does not match the reviewed data reference",
      );
    }
    usedAccountReferences.add(fixture.accountReference);
    return {
      id: scenario.id,
      tags: [...scenario.tags],
      ...(dataReference ? { dataReference } : {}),
      values: copyValues(fixture.values),
      account: {
        reference: account.reference,
        secretReference: {
          id: account.secretReference,
          ...(dataReference?.secret
            ? { revision: dataReference.secret.revision }
            : {}),
        },
      },
      cleanup: {
        requested: true as const,
        authorizationStatus: "unverified" as const,
        reference: fixture.cleanup.reference,
        requestedRevision: fixture.cleanup.authorizationRevision,
        outcome: "unknown" as const,
      },
    };
  });

  if (
    !revisionSchema.safeParse(validation.sourceRevision).success ||
    !revisionSchema.safeParse(validation.featureRevision).success ||
    !revisionSchema.safeParse(validation.implementationRevision).success
  ) {
    return failPreparation(
      "invalid-selection",
      "Reviewed scenario revisions must be safe identifiers",
    );
  }

  return {
    version: 1,
    environment: {
      id: environmentResult.data.id,
      revision: environmentResult.data.revision,
      approvedOrigin: origin.origin,
      initialTargetUrl: target.href,
    },
    review: {
      sourceRevision: validation.sourceRevision,
      featureRevision: validation.featureRevision,
      implementationRevision: validation.implementationRevision,
    },
    fixturePolicy: {
      id: fixturePolicy.id,
      revision: fixturePolicy.revision,
    },
    fixtureRevision: fixtureResult.data.fixtureRevision,
    ...(reviewedDataReferences
      ? { dataReferences: reviewedDataReferences }
      : {}),
    scenarios: preparedScenarios,
  };
}
