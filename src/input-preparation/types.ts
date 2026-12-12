import type {
  ApprovedDataCatalogue,
  DataReferenceSelection,
  ReviewedDataReferences,
} from "./data-references";

type CleanupOutcome = "restored" | "unrestored" | "unknown";

export type ReviewedFixtureFieldSchema =
  | { readonly type: "string"; readonly maxLength: number }
  | {
      readonly type: "string-list";
      readonly maxItems: number;
      readonly maxLength: number;
    }
  | { readonly type: "number" }
  | { readonly type: "boolean" };

export interface ReviewedFixtureFieldPolicy {
  readonly version: 1;
  readonly id: string;
  readonly revision: string;
  readonly sharedFields: Readonly<Record<string, ReviewedFixtureFieldSchema>>;
  readonly scenarioFields: Readonly<
    Record<string, Readonly<Record<string, ReviewedFixtureFieldSchema>>>
  >;
}

export interface SecretReference {
  readonly id: string;
  readonly revision?: string;
  readonly field?: "username" | "password";
}

export interface RuntimeSecretScope {
  readonly projectId: string;
  readonly runId: string;
  readonly scenarioId: string;
  readonly dataBinding: string;
  readonly environment: {
    readonly id: string;
    readonly revision: string;
    readonly approvedOrigin: string;
  };
}

export interface RuntimeSecretProvider {
  resolve(
    reference: SecretReference,
    scope?: RuntimeSecretScope,
  ): Promise<string>;
  dispose?(): void;
}

interface PreparedScenarioInputs {
  readonly id: string;
  readonly tags: readonly string[];
  readonly dataReference?: DataReferenceSelection["rows"][number];
  readonly values: Readonly<
    Record<string, string | number | boolean | readonly string[]>
  >;
  readonly account: {
    readonly reference: string;
    readonly secretReference: SecretReference;
  };
  readonly cleanup: {
    readonly requested: true;
    readonly authorizationStatus: "unverified";
    readonly reference: string;
    readonly requestedRevision: string;
    readonly outcome: CleanupOutcome;
  };
}

export interface PreparedInputDescriptor {
  readonly version: 1;
  readonly environment: {
    readonly id: string;
    readonly revision: string;
    readonly approvedOrigin: string;
    readonly initialTargetUrl: string;
  };
  readonly review: {
    readonly sourceRevision: string;
    readonly featureRevision: string;
    readonly implementationRevision: string;
  };
  readonly fixturePolicy: {
    readonly id: string;
    readonly revision: string;
  };
  readonly fixtureRevision: string;
  readonly dataReferences?: ReviewedDataReferences;
  readonly scenarios: readonly PreparedScenarioInputs[];
}

export interface ReviewedDataReferenceInput {
  readonly selection: DataReferenceSelection;
  readonly approvedCatalogue: ApprovedDataCatalogue;
  readonly binding: string;
  readonly approvedEnvironment: {
    readonly id: string;
    readonly revision: string;
    readonly approvedOrigin: string;
  };
}

export type InputPreparationErrorCode =
  | "invalid-json"
  | "input-too-large"
  | "invalid-environment"
  | "target-outside-approved-origin"
  | "invalid-scenario-data"
  | "invalid-account-reference"
  | "invalid-selection"
  | "invalid-fixture-policy"
  | "invalid-data-reference";

export class InputPreparationError extends Error {
  constructor(
    readonly code: InputPreparationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "InputPreparationError";
  }
}

export function failPreparation(
  code: InputPreparationErrorCode,
  message: string,
): never {
  throw new InputPreparationError(code, message);
}
