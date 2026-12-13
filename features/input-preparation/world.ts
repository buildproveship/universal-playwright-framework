// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Cucumber World and fixture helpers for input-preparation steps; no browser or customer data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { World, setWorldConstructor } from "@cucumber/cucumber";
import type {
  PreparedInputDescriptor,
  ReviewedDataReferenceInput,
  ReviewedFixtureFieldPolicy,
} from "../../src/input-preparation";
import { reviewDataReferences } from "../../src/input-preparation/data-references";
import {
  validateFeatureFile,
  type FeatureValidation,
} from "../../src/validation/feature-validator";
import {
  createOutlineFixtureFields,
  createValidationManifest,
} from "../../fixtures/input-preparation/reviewed-fixtures";
import type {
  ScenarioApproval,
  ScenarioSelectionFilters,
} from "../../src/validation/scenario-selector";

export const repositoryRoot = path.resolve(__dirname, "../../../..");
const inputFixturePath = path.join(
  repositoryRoot,
  "fixtures/input-preparation/approved-scenarios.json",
);
export const featurePath = "fixtures/validation/reviewed-scenarios.feature";
export const manifest = createValidationManifest("synthetic-steps-1");
export const approvedScenarioIds = [
  "approved-basic",
  "approved-outline/row-a",
  "approved-outline/row-b",
];
export const reviewedFixturePolicy: ReviewedFixtureFieldPolicy = {
  version: 1,
  id: "synthetic-fixture-policy",
  revision: "fixture-policy-review-1",
  sharedFields: {},
  scenarioFields: {
    "approved-basic": {
      displayName: { type: "string", maxLength: 64 },
      genres: { type: "string-list", maxItems: 5, maxLength: 32 },
    },
    ...createOutlineFixtureFields(),
  },
};

export class InputPreparationWorld extends World {
  inputJson = "";
  validation?: FeatureValidation;
  approval?: ScenarioApproval;
  fixturePolicy = reviewedFixturePolicy;
  filters?: ScenarioSelectionFilters;
  dataReferenceInput?: ReviewedDataReferenceInput;
  descriptor?: PreparedInputDescriptor;
  error?: unknown;
}

setWorldConstructor(InputPreparationWorld);

export async function loadReviewedScenarios(
  world: InputPreparationWorld,
): Promise<void> {
  const validation = await validateFeatureFile({
    workspaceRoot: repositoryRoot,
    featurePath,
    sourceRevision: "synthetic-source-1",
    manifest,
  });
  assert.equal(validation.valid, true);

  const scenarios = approvedScenarioIds.map((id) => {
    const scenario = validation.scenarios.find(
      (candidate) => candidate.id === id,
    );
    assert.ok(scenario);
    return { id, tags: scenario.tags };
  });
  world.validation = validation;
  world.approval = {
    featurePath,
    sourceRevision: validation.sourceRevision,
    featureRevision: validation.featureRevision,
    implementationRevision: validation.implementationRevision,
    scenarios,
  };
}

export function useApprovedFixture(world: InputPreparationWorld): void {
  world.inputJson = readFileSync(inputFixturePath, "utf8");
  world.fixturePolicy = reviewedFixturePolicy;
  world.filters = undefined;
  world.dataReferenceInput = undefined;
  world.descriptor = undefined;
  world.error = undefined;
}

export function changeFixture(
  world: InputPreparationWorld,
  change: (input: Record<string, unknown>) => void,
): void {
  useApprovedFixture(world);
  const input = JSON.parse(world.inputJson) as Record<string, unknown>;
  change(input);
  world.inputJson = JSON.stringify(input);
}

export async function setupSelectedOwnedDatasetRows(
  world: InputPreparationWorld,
): Promise<void> {
  useApprovedFixture(world);
  await loadReviewedScenarios(world);
  const selection = {
    version: 1 as const,
    rows: ["row-a", "row-b"].map((rowId) => ({
      scenarioId: `approved-outline/${rowId}`,
      dataset: { id: "owned-demo", revision: "v1" },
      rowId,
    })),
  };
  const approvedCatalogue = {
    datasets: [{ id: "owned-demo", revision: "v1", rows: ["row-a", "row-b"] }],
    secrets: [],
  };
  const reviewed = reviewDataReferences(selection, approvedCatalogue);
  world.dataReferenceInput = {
    selection,
    approvedCatalogue,
    binding: reviewed.binding,
    approvedEnvironment: {
      id: "synthetic-review",
      revision: "environment-1",
      approvedOrigin: "https://synthetic.example.test",
    },
  };
  world.filters = {
    scenarioIds: ["approved-outline/row-a", "approved-outline/row-b"],
  };
  const input = JSON.parse(world.inputJson) as {
    scenarios: {
      id: string;
      dataReference?: {
        dataset: { id: string; revision: string };
        rowId: string;
      };
    }[];
  };
  input.scenarios = input.scenarios.filter((scenario) =>
    selection.rows.some((reference) => reference.scenarioId === scenario.id),
  );
  for (const reference of selection.rows) {
    const fixture = input.scenarios.find(
      (scenario) => scenario.id === reference.scenarioId,
    );
    assert.ok(fixture);
    fixture.dataReference = {
      dataset: { ...reference.dataset },
      rowId: reference.rowId,
    };
  }
  world.inputJson = JSON.stringify(input);
}
