import type { Parser } from "@cucumber/gherkin";
import type { CucumberExpression } from "@cucumber/cucumber-expressions";

export const MAX_FEATURE_BYTES = 256 * 1024;
export const DEFAULT_MAX_EXPANDED_SCENARIOS = 1_000;
export const DEFAULT_MAX_EXPANDED_STEPS = 10_000;
export const MAX_CONFIGURABLE_EXPANDED_SCENARIOS = 10_000;
export const MAX_CONFIGURABLE_EXPANDED_STEPS = 100_000;
export const SCENARIO_ID_TAG = "@scenario-id=";
export const STABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface FeatureValidationLimits {
  readonly maxExpandedScenarios?: number;
  readonly maxExpandedSteps?: number;
}

interface ReviewedStep {
  readonly id: string;
  readonly expression: string;
}

export interface ReviewedStepManifest {
  readonly implementationRevision: string;
  readonly steps: readonly ReviewedStep[];
}

export interface ValidatedStep {
  readonly index: number;
  readonly text: string;
  readonly type: string;
  readonly implementationId?: string;
  readonly issue?: "undefined" | "ambiguous";
}

interface ExampleRow {
  readonly caseId: string | null;
  readonly values: Readonly<Record<string, string>>;
}

export interface ValidatedScenario {
  readonly id: string | null;
  readonly name: string;
  readonly tags: readonly string[];
  readonly exampleRow?: ExampleRow;
  readonly steps: readonly ValidatedStep[];
  readonly issues: readonly string[];
  readonly runnable: boolean;
}

export type FeatureValidation =
  | {
      readonly valid: false;
      readonly reason: string;
    }
  | {
      readonly valid: true;
      readonly featurePath: string;
      readonly sourceRevision: string;
      readonly featureRevision: string;
      readonly implementationRevision: string;
      readonly scenarios: readonly ValidatedScenario[];
    };

export interface ValidateFeatureInput {
  readonly workspaceRoot: string;
  readonly featurePath: string;
  readonly sourceRevision: string;
  readonly manifest: ReviewedStepManifest;
  readonly limits?: FeatureValidationLimits;
}

export type ParsedFeature = NonNullable<
  ReturnType<Parser<unknown>["parse"]>["feature"]
>;
export type FeatureChild = ParsedFeature["children"][number];
export type ScenarioNode = NonNullable<FeatureChild["scenario"]>;

export interface EffectiveFeatureValidationLimits {
  readonly maxExpandedScenarios: number;
  readonly maxExpandedSteps: number;
}

export interface CompiledReviewedStep {
  readonly id: string;
  readonly expression: CucumberExpression;
}

export interface ExampleRowMetadata extends ExampleRow {
  readonly scenarioNodeId: string;
  readonly duplicateCaseId: boolean;
}

export interface ScenarioMetadata {
  readonly id: string | null;
  readonly identityIssue?: string;
  readonly isOutline: boolean;
}

export type FileReadResult =
  | {
      readonly bytes: Buffer;
      readonly canonicalPath: string;
      readonly workspacePath: string;
    }
  | { readonly reason: string };
