import { createHash } from "node:crypto";
import path from "node:path";
import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
  compile,
} from "@cucumber/gherkin";
import { readFeatureFile } from "./feature-io";
import {
  compileManifest,
  getEffectiveLimits,
  getExpansionLimitError,
  makeIdGenerator,
  parseErrorMessage,
  stableScenarioId,
} from "./feature-limits";
import {
  DEFAULT_MAX_EXPANDED_SCENARIOS,
  DEFAULT_MAX_EXPANDED_STEPS,
  MAX_FEATURE_BYTES,
  STABLE_ID_PATTERN,
  type ExampleRowMetadata,
  type FeatureChild,
  type FeatureValidation,
  type ReviewedStepManifest,
  type ScenarioMetadata,
  type ScenarioNode,
  type ValidateFeatureInput,
  type ValidatedScenario,
  type ValidatedStep,
} from "./feature-types";

export {
  DEFAULT_MAX_EXPANDED_SCENARIOS,
  DEFAULT_MAX_EXPANDED_STEPS,
  MAX_FEATURE_BYTES,
  type FeatureValidation,
  type ReviewedStepManifest,
  type ValidateFeatureInput,
  type ValidatedScenario,
};

export async function validateFeatureFile(
  input: ValidateFeatureInput,
): Promise<FeatureValidation> {
  if (
    typeof input.sourceRevision !== "string" ||
    input.sourceRevision.trim() === ""
  ) {
    return { valid: false, reason: "A source revision is required" };
  }

  const limits = getEffectiveLimits(input.limits);
  if ("reason" in limits) {
    return { valid: false, reason: limits.reason };
  }

  const compiledManifest = compileManifest(input.manifest);
  if ("reason" in compiledManifest) {
    return { valid: false, reason: compiledManifest.reason };
  }

  const file = await readFeatureFile(input);
  if ("reason" in file) {
    return { valid: false, reason: file.reason };
  }

  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
  } catch {
    return { valid: false, reason: "Feature file is not valid UTF-8" };
  }

  const featurePath = path
    .relative(file.workspacePath, file.canonicalPath)
    .split(path.sep)
    .join("/");
  const parserIds = makeIdGenerator();
  let document;
  try {
    const parser = new Parser(
      new AstBuilder(parserIds),
      new GherkinClassicTokenMatcher(),
    );
    document = parser.parse(source);
    if (!document.feature) {
      return {
        valid: false,
        reason: "Feature file does not contain a Feature",
      };
    }
  } catch (error) {
    return { valid: false, reason: parseErrorMessage(error) };
  }

  const expansionLimitError = getExpansionLimitError(document.feature, limits);
  if (expansionLimitError) {
    return { valid: false, reason: expansionLimitError };
  }

  let pickles;
  try {
    pickles = compile(document, featurePath, makeIdGenerator());
  } catch (error) {
    return { valid: false, reason: parseErrorMessage(error) };
  }

  const scenarioMetadataByNodeId = new Map<string, ScenarioMetadata>();
  const exampleRowsByNodeId = new Map<string, ExampleRowMetadata>();
  const scenarioIdCounts = new Map<string, number>();
  const rowIdCounts = new Map<string, number>();

  const inspectScenario = (scenario: ScenarioNode): void => {
    const identity = stableScenarioId(scenario.tags);
    const metadata: ScenarioMetadata = {
      id: identity.id,
      ...(identity.issue ? { identityIssue: identity.issue } : {}),
      isOutline: scenario.examples.length > 0,
    };
    scenarioMetadataByNodeId.set(scenario.id, metadata);
    if (identity.id) {
      scenarioIdCounts.set(
        identity.id,
        (scenarioIdCounts.get(identity.id) ?? 0) + 1,
      );
    }

    for (const examples of scenario.examples) {
      const headers =
        examples.tableHeader?.cells.map((cell) => cell.value) ?? [];
      const caseIdIndexes = headers.flatMap((header, index) =>
        header === "case_id" ? [index] : [],
      );
      const caseIdIndex = caseIdIndexes.length === 1 ? caseIdIndexes[0] : -1;
      for (const row of examples.tableBody) {
        const values = Object.fromEntries(
          headers.map((header, index) => [
            header,
            row.cells[index]?.value ?? "",
          ]),
        );
        const caseId =
          caseIdIndex >= 0 ? (row.cells[caseIdIndex]?.value ?? null) : null;
        const rowMetadata: ExampleRowMetadata = {
          caseId,
          values,
          scenarioNodeId: scenario.id,
          duplicateCaseId: false,
        };
        exampleRowsByNodeId.set(row.id, rowMetadata);
        if (identity.id && caseId && STABLE_ID_PATTERN.test(caseId)) {
          const rowIdentity = `${identity.id}/${caseId}`;
          rowIdCounts.set(rowIdentity, (rowIdCounts.get(rowIdentity) ?? 0) + 1);
        }
      }
    }
  };

  const inspectRuleChildren = (
    children: readonly NonNullable<FeatureChild["rule"]>["children"][number][],
  ): void => {
    for (const child of children) {
      if (child.scenario) {
        inspectScenario(child.scenario);
      }
    }
  };

  for (const child of document.feature.children) {
    if (child.scenario) {
      inspectScenario(child.scenario);
    }
    if (child.rule) {
      inspectRuleChildren(child.rule.children);
    }
  }

  for (const [nodeId, row] of exampleRowsByNodeId) {
    const scenarioId = scenarioMetadataByNodeId.get(row.scenarioNodeId)?.id;
    const rowIdentity =
      scenarioId && row.caseId ? `${scenarioId}/${row.caseId}` : null;
    exampleRowsByNodeId.set(nodeId, {
      ...row,
      duplicateCaseId:
        rowIdentity !== null && (rowIdCounts.get(rowIdentity) ?? 0) > 1,
    });
  }

  const scenarios: ValidatedScenario[] = pickles.map((pickle) => {
    const scenarioNodeId = pickle.astNodeIds.find((id) =>
      scenarioMetadataByNodeId.has(id),
    );
    const metadata = scenarioNodeId
      ? scenarioMetadataByNodeId.get(scenarioNodeId)
      : undefined;
    const exampleRowNodeId = pickle.astNodeIds.find((id) => {
      const row = exampleRowsByNodeId.get(id);
      return row?.scenarioNodeId === scenarioNodeId;
    });
    const rowMetadata = exampleRowNodeId
      ? exampleRowsByNodeId.get(exampleRowNodeId)
      : undefined;
    const id =
      metadata?.id && metadata.isOutline && rowMetadata?.caseId
        ? `${metadata.id}/${rowMetadata.caseId}`
        : metadata?.id && !metadata.isOutline
          ? metadata.id
          : null;
    const issues: string[] = [];

    if (metadata?.identityIssue) {
      issues.push(metadata.identityIssue);
    }
    if (metadata?.id && (scenarioIdCounts.get(metadata.id) ?? 0) > 1) {
      issues.push("Scenario identifier is not unique in this feature");
    }
    if (metadata?.isOutline) {
      if (!rowMetadata?.caseId || !STABLE_ID_PATTERN.test(rowMetadata.caseId)) {
        issues.push("Scenario Outline row needs a valid case_id value");
      } else if (rowMetadata.duplicateCaseId) {
        issues.push("Scenario Outline row case_id is not unique");
      }
    }

    const steps: ValidatedStep[] = pickle.steps.map((step, index) => {
      const matches = compiledManifest.steps.filter((reviewedStep) =>
        reviewedStep.expression.match(step.text),
      );
      if (matches.length === 1) {
        return {
          index,
          text: step.text,
          type: step.type ?? "Unknown",
          implementationId: matches[0].id,
        };
      }
      if (matches.length === 0) {
        issues.push(
          `Step ${index + 1} has no reviewed implementation: ${step.text}`,
        );
        return {
          index,
          text: step.text,
          type: step.type ?? "Unknown",
          issue: "undefined",
        };
      }
      issues.push(
        `Step ${index + 1} has ambiguous reviewed implementations: ${step.text}`,
      );
      return {
        index,
        text: step.text,
        type: step.type ?? "Unknown",
        issue: "ambiguous",
      };
    });

    return {
      id,
      name: pickle.name,
      tags: pickle.tags.map((tag) => tag.name),
      ...(rowMetadata
        ? {
            exampleRow: {
              caseId: rowMetadata.caseId,
              values: rowMetadata.values,
            },
          }
        : {}),
      steps,
      issues,
      runnable: issues.length === 0,
    };
  });

  return {
    valid: true,
    featurePath,
    sourceRevision: input.sourceRevision,
    featureRevision: createHash("sha256").update(file.bytes).digest("hex"),
    implementationRevision: input.manifest.implementationRevision,
    scenarios,
  };
}
