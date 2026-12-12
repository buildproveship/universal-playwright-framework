import {
  CucumberExpression,
  ParameterTypeRegistry,
} from "@cucumber/cucumber-expressions";
import {
  DEFAULT_MAX_EXPANDED_SCENARIOS,
  DEFAULT_MAX_EXPANDED_STEPS,
  MAX_CONFIGURABLE_EXPANDED_SCENARIOS,
  MAX_CONFIGURABLE_EXPANDED_STEPS,
  SCENARIO_ID_TAG,
  STABLE_ID_PATTERN,
  type CompiledReviewedStep,
  type EffectiveFeatureValidationLimits,
  type FeatureValidationLimits,
  type ParsedFeature,
  type ReviewedStepManifest,
  type ScenarioNode,
} from "./feature-types";
import { isList, untrusted } from "./untrusted";

export function makeIdGenerator(): () => string {
  let nextId = 0;
  return () => String(++nextId);
}

function getParseLocation(error: unknown): { line?: number; column?: number } {
  if (typeof error !== "object" || error === null || !("errors" in error)) {
    return {};
  }
  const errors = error.errors;
  if (!Array.isArray(errors) || errors.length === 0) {
    return {};
  }
  const firstError: unknown = errors[0];
  if (
    typeof firstError !== "object" ||
    firstError === null ||
    !("location" in firstError)
  ) {
    return {};
  }
  const location = firstError.location;
  if (typeof location !== "object" || location === null) {
    return {};
  }
  const line = "line" in location ? location.line : undefined;
  const column = "column" in location ? location.column : undefined;
  return {
    ...(typeof line === "number" ? { line } : {}),
    ...(typeof column === "number" ? { column } : {}),
  };
}

export function parseErrorMessage(error: unknown): string {
  const location = getParseLocation(error);
  if (location.line === undefined) {
    return "Feature contains invalid Gherkin";
  }
  const column = location.column === undefined ? "" : `:${location.column}`;
  return `Feature contains invalid Gherkin at line ${location.line}${column}`;
}

export function getEffectiveLimits(
  limits: FeatureValidationLimits | undefined,
): EffectiveFeatureValidationLimits | { reason: string } {
  // Untyped callers can pass null or a primitive.
  const rawLimits: unknown = limits;
  if (
    rawLimits !== undefined &&
    (typeof rawLimits !== "object" || rawLimits === null)
  ) {
    return { reason: "Feature validation limits must be an object" };
  }
  const maxExpandedScenarios =
    limits?.maxExpandedScenarios ?? DEFAULT_MAX_EXPANDED_SCENARIOS;
  const maxExpandedSteps =
    limits?.maxExpandedSteps ?? DEFAULT_MAX_EXPANDED_STEPS;
  if (
    !Number.isSafeInteger(maxExpandedScenarios) ||
    maxExpandedScenarios < 1 ||
    maxExpandedScenarios > MAX_CONFIGURABLE_EXPANDED_SCENARIOS
  ) {
    return {
      reason: `maxExpandedScenarios must be an integer from 1 to ${MAX_CONFIGURABLE_EXPANDED_SCENARIOS}`,
    };
  }
  if (
    !Number.isSafeInteger(maxExpandedSteps) ||
    maxExpandedSteps < 1 ||
    maxExpandedSteps > MAX_CONFIGURABLE_EXPANDED_STEPS
  ) {
    return {
      reason: `maxExpandedSteps must be an integer from 1 to ${MAX_CONFIGURABLE_EXPANDED_STEPS}`,
    };
  }
  return { maxExpandedScenarios, maxExpandedSteps };
}

export function getExpansionLimitError(
  feature: ParsedFeature,
  limits: EffectiveFeatureValidationLimits,
): string | undefined {
  const featureBackgroundStepCount =
    feature.children.find((child) => child.background)?.background?.steps
      .length ?? 0;
  let expandedScenarios = 0;
  let expandedSteps = 0;

  const countScenario = (
    scenario: ScenarioNode,
    ruleBackgroundStepCount: number,
  ): string | undefined => {
    const rowCount =
      scenario.examples.length === 0
        ? 1
        : scenario.examples.reduce(
            (total, examples) => total + examples.tableBody.length,
            0,
          );
    if (expandedScenarios + rowCount > limits.maxExpandedScenarios) {
      return `Expanded scenario count exceeds the configured limit of ${limits.maxExpandedScenarios}`;
    }

    const stepsPerRow =
      featureBackgroundStepCount +
      ruleBackgroundStepCount +
      scenario.steps.length;
    const addedSteps = rowCount * stepsPerRow;
    if (
      !Number.isSafeInteger(addedSteps) ||
      expandedSteps + addedSteps > limits.maxExpandedSteps
    ) {
      return `Expanded step count exceeds the configured limit of ${limits.maxExpandedSteps}`;
    }
    expandedScenarios += rowCount;
    expandedSteps += addedSteps;
    return undefined;
  };

  for (const child of feature.children) {
    if (child.scenario) {
      const error = countScenario(child.scenario, 0);
      if (error) return error;
    }
    if (child.rule) {
      const ruleBackgroundStepCount =
        child.rule.children.find((ruleChild) => ruleChild.background)
          ?.background?.steps.length ?? 0;
      for (const ruleChild of child.rule.children) {
        if (ruleChild.scenario) {
          const error = countScenario(
            ruleChild.scenario,
            ruleBackgroundStepCount,
          );
          if (error) return error;
        }
      }
    }
  }
  return undefined;
}

export function compileManifest(
  manifest: ReviewedStepManifest,
): { steps: readonly CompiledReviewedStep[] } | { reason: string } {
  // Untyped callers can pass anything, so each level is checked before it is read.
  const rawManifest: unknown = manifest;
  if (typeof rawManifest !== "object" || rawManifest === null) {
    return { reason: "A reviewed step manifest is required" };
  }
  if (
    typeof manifest.implementationRevision !== "string" ||
    manifest.implementationRevision.trim() === ""
  ) {
    return {
      reason: "Reviewed step manifest needs an implementation revision",
    };
  }
  const manifestSteps = untrusted(manifest.steps);
  if (!isList(manifestSteps)) {
    return { reason: "Reviewed step manifest needs a step list" };
  }

  const ids = new Set<string>();
  const registry = new ParameterTypeRegistry();
  const steps: CompiledReviewedStep[] = [];
  for (const step of manifestSteps) {
    if (
      typeof step !== "object" ||
      step === null ||
      typeof step.id !== "string" ||
      step.id.trim() === "" ||
      typeof step.expression !== "string" ||
      step.expression.trim() === ""
    ) {
      return { reason: "Reviewed step manifest contains an invalid entry" };
    }
    if (ids.has(step.id)) {
      return { reason: "Reviewed step manifest contains a duplicate step ID" };
    }
    ids.add(step.id);
    try {
      steps.push({
        id: step.id,
        expression: new CucumberExpression(step.expression, registry),
      });
    } catch {
      return {
        reason: `Reviewed step manifest contains an invalid expression for ${step.id}`,
      };
    }
  }
  return { steps };
}

export function stableScenarioId(tags: readonly { name: string }[]): {
  id: string | null;
  issue?: string;
} {
  const ids = tags
    .map((tag) => tag.name)
    .filter((name) => name.startsWith(SCENARIO_ID_TAG))
    .map((name) => name.slice(SCENARIO_ID_TAG.length));
  if (ids.length !== 1 || !STABLE_ID_PATTERN.test(ids[0] ?? "")) {
    return {
      id: null,
      issue: "Scenario needs exactly one valid @scenario-id=<stable-id> tag",
    };
  }
  return { id: ids[0] };
}
