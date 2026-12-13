// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Cucumber steps that validate synthetic reviewed scenarios and prepare their inputs and data references in memory; no browser or customer data.
import assert from "node:assert/strict";
import { Given, Then, When } from "@cucumber/cucumber";
import {
  InputPreparationError,
  prepareScenarioInputs,
} from "../../src/input-preparation";
import { reviewDataReferences } from "../../src/input-preparation/data-references";
import {
  InputPreparationWorld,
  approvedScenarioIds,
  changeFixture,
  loadReviewedScenarios,
  reviewedFixturePolicy,
  setupSelectedOwnedDatasetRows,
  useApprovedFixture,
} from "./world";

Given(
  "the approved synthetic fixture and reviewed scenarios",
  async function (this: InputPreparationWorld) {
    useApprovedFixture(this);
    await loadReviewedScenarios(this);
  },
);

Given(
  "two selected owned dataset rows have reviewed references",
  async function (this: InputPreparationWorld) {
    await setupSelectedOwnedDatasetRows(this);
  },
);

When(
  "the selected dataset revision changes without a new review",
  function (this: InputPreparationWorld) {
    assert.ok(this.dataReferenceInput);
    const selection = structuredClone(this.dataReferenceInput.selection);
    selection.rows[0].dataset.revision = "v2";
    this.dataReferenceInput = {
      ...this.dataReferenceInput,
      selection,
      approvedCatalogue: {
        ...this.dataReferenceInput.approvedCatalogue,
        datasets: [
          ...this.dataReferenceInput.approvedCatalogue.datasets,
          {
            ...this.dataReferenceInput.approvedCatalogue.datasets[0],
            revision: "v2",
          },
        ],
      },
    };
  },
);

When(
  "the selected data references omit one runnable scenario",
  function (this: InputPreparationWorld) {
    assert.ok(this.dataReferenceInput);
    const selection = {
      ...this.dataReferenceInput.selection,
      rows: this.dataReferenceInput.selection.rows.slice(1),
    };
    const reviewed = reviewDataReferences(
      selection,
      this.dataReferenceInput.approvedCatalogue,
    );
    this.dataReferenceInput = {
      ...this.dataReferenceInput,
      selection,
      binding: reviewed.binding,
    };
  },
);

When(
  "the selected data references are missing",
  function (this: InputPreparationWorld) {
    assert.ok(this.dataReferenceInput);
    this.dataReferenceInput = {
      ...this.dataReferenceInput,
      selection: { version: 1, rows: [] },
    };
  },
);

When(
  "a fixture row names a different selected dataset row",
  function (this: InputPreparationWorld) {
    const input = JSON.parse(this.inputJson) as {
      scenarios: {
        id: string;
        dataReference?: { rowId: string };
      }[];
    };
    const fixture = input.scenarios.find(
      (scenario) => scenario.id === "approved-outline/row-a",
    );
    assert.ok(fixture?.dataReference);
    fixture.dataReference.rowId = "row-b";
    this.inputJson = JSON.stringify(input);
  },
);

When(
  "the selected environment revision differs from the reviewed environment",
  function (this: InputPreparationWorld) {
    assert.ok(this.dataReferenceInput);
    this.dataReferenceInput = {
      ...this.dataReferenceInput,
      approvedEnvironment: {
        ...this.dataReferenceInput.approvedEnvironment,
        revision: "environment-2",
      },
    };
  },
);

Given(
  "the synthetic fixture has no environment settings",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      delete input.environment;
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "a scenario refers to an unavailable account",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      scenarios[0].accountReference = "synthetic-secret-that-must-not-leak";
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "a scenario has an unreviewed non-sensitive field",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      const values = scenarios[0].values as Record<string, unknown>;
      values.nickname = {
        classification: "non-sensitive",
        value: "Synthetic Alias",
      };
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "a reviewed fixture list exceeds its policy bound",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      const values = scenarios[0].values as Record<string, unknown>;
      (values.genres as Record<string, unknown>).value = [
        "ambient",
        "jazz",
        "folk",
        "rock",
        "pop",
        "blues",
      ];
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "the fixture policy attempts to approve credential field {string}",
  async function (this: InputPreparationWorld, field: string) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      const values = scenarios[0].values as Record<string, unknown>;
      values[field] = {
        classification: "non-sensitive",
        value: "synthetic-secret-value",
      };
    });
    const scenarioFields = {
      ...reviewedFixturePolicy.scenarioFields,
      "approved-basic": {
        ...reviewedFixturePolicy.scenarioFields["approved-basic"],
        [field]: { type: "string" as const, maxLength: 64 },
      },
    };
    this.fixturePolicy = {
      ...reviewedFixturePolicy,
      scenarioFields,
    };
    await loadReviewedScenarios(this);
  },
);

Given(
  "a reviewed fixture field is labelled secret",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      const values = scenarios[0].values as Record<string, unknown>;
      (values.displayName as Record<string, unknown>).classification = "secret";
      (values.displayName as Record<string, unknown>).value =
        "synthetic-secret-value";
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "cleanup input claims it is authorized",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      const cleanup = scenarios[0].cleanup as Record<string, unknown>;
      cleanup.authorized = true;
      cleanup.requested = true;
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "cleanup input contains an arbitrary authorization claim",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      const cleanup = scenarios[0].cleanup as Record<string, unknown>;
      delete cleanup.requested;
      cleanup.authorized = true;
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "the initial target uses a same-origin blob URL",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const environment = input.environment as Record<string, unknown>;
      environment.initialTargetUrl =
        "blob:https://synthetic.example.test/example";
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "the initial target contains a synthetic secret query",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const environment = input.environment as Record<string, unknown>;
      environment.initialTargetUrl =
        "https://synthetic.example.test/demo?access_token=synthetic-secret-value";
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "the initial target contains a fragment",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const environment = input.environment as Record<string, unknown>;
      environment.initialTargetUrl =
        "https://synthetic.example.test/demo#synthetic-fragment";
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "a scenario has no fixture fields",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const scenarios = input.scenarios as Record<string, unknown>[];
      scenarios[0].values = {};
    });
    await loadReviewedScenarios(this);
  },
);

Given(
  "the initial target uses an unapproved origin",
  async function (this: InputPreparationWorld) {
    changeFixture(this, (input) => {
      const environment = input.environment as Record<string, unknown>;
      environment.initialTargetUrl = "https://outside.example.test/demo";
    });
    await loadReviewedScenarios(this);
  },
);

When("I prepare the scenario inputs", function (this: InputPreparationWorld) {
  assert.ok(this.validation);
  assert.ok(this.approval);
  try {
    this.descriptor = prepareScenarioInputs(
      this.inputJson,
      this.validation,
      this.approval,
      this.fixturePolicy,
      this.filters,
      this.dataReferenceInput,
    );
  } catch (error) {
    this.error = error;
  }
});

Then(
  "the prepared descriptor contains only safe revisions and selected values",
  function (this: InputPreparationWorld) {
    assert.ok(this.descriptor);
    assert.equal(this.descriptor.version, 1);
    assert.deepEqual(this.descriptor.fixturePolicy, {
      id: "synthetic-fixture-policy",
      revision: "fixture-policy-review-1",
    });
    assert.equal(
      this.descriptor.environment.initialTargetUrl,
      "https://synthetic.example.test/demo",
    );
    assert.deepEqual(this.descriptor.review, {
      sourceRevision: "synthetic-source-1",
      featureRevision: this.validation?.valid
        ? this.validation.featureRevision
        : "",
      implementationRevision: "synthetic-steps-1",
    });
    assert.deepEqual(
      this.descriptor.scenarios.map((scenario) => scenario.id),
      approvedScenarioIds,
    );
    assert.equal(
      this.descriptor.scenarios[0].values.displayName,
      "Synthetic Visitor",
    );
    assert.deepEqual(this.descriptor.scenarios[0].values.genres, [
      "ambient",
      "jazz",
    ]);
  },
);

Then(
  "the descriptor records the reviewed dataset revision and rows",
  function (this: InputPreparationWorld) {
    assert.ok(this.descriptor?.dataReferences);
    assert.deepEqual(
      this.descriptor.dataReferences.rows.map((row) => ({
        scenarioId: row.scenarioId,
        dataset: row.dataset,
        rowId: row.rowId,
      })),
      [
        {
          scenarioId: "approved-outline/row-a",
          dataset: { id: "owned-demo", revision: "v1" },
          rowId: "row-a",
        },
        {
          scenarioId: "approved-outline/row-b",
          dataset: { id: "owned-demo", revision: "v1" },
          rowId: "row-b",
        },
      ],
    );
    assert.deepEqual(
      this.descriptor.scenarios.map(
        (scenario) => scenario.dataReference?.rowId,
      ),
      ["row-a", "row-b"],
    );
    assert.equal(this.descriptor.dataReferences.binding.length, 64);
  },
);

Then(
  "preparation fails safely with {string}",
  function (this: InputPreparationWorld, code: string) {
    assert.ok(this.error instanceof InputPreparationError);
    assert.equal(this.error.code, code);
    assert.doesNotMatch(
      this.error.message,
      /synthetic-secret-value|outside\.example\.test|synthetic-only-value|access_token|synthetic-fragment|Synthetic Alias/i,
    );
    assert.equal(this.descriptor, undefined);
  },
);

Then(
  "prepared account access contains references only",
  function (this: InputPreparationWorld) {
    assert.ok(this.descriptor);
    assert.deepEqual(this.descriptor.scenarios[0].account, {
      reference: "synthetic-account-basic",
      secretReference: { id: "synthetic-secret-basic" },
    });
    assert.equal(
      Object.hasOwn(this.descriptor.scenarios[0].account, "secretValue"),
      false,
    );
    assert.doesNotMatch(
      JSON.stringify(this.descriptor),
      /synthetic-only-value/,
    );
  },
);

Then(
  "mutating one scenario cannot mutate another scenario",
  function (this: InputPreparationWorld) {
    assert.ok(this.descriptor);
    const [first, second] = this.descriptor.scenarios;
    assert.ok(Array.isArray(first.values.genres));
    (first.values.genres as string[]).push("mutated");
    assert.deepEqual(second.values, {
      action: "alpha",
      expectedOutcome: "ready",
      genres: ["ambient", "jazz"],
    });
    const secondAccountReference = second.account.reference;
    (first.account as { reference: string }).reference = "mutated";
    assert.equal(second.account.reference, secondAccountReference);
    assert.notStrictEqual(first.values, second.values);
    assert.notStrictEqual(first.account, second.account);
    assert.notStrictEqual(
      first.account.secretReference,
      second.account.secretReference,
    );
  },
);

Then(
  "cleanup remains required and unknown until runtime evidence",
  function (this: InputPreparationWorld) {
    assert.ok(this.descriptor);
    for (const scenario of this.descriptor.scenarios) {
      assert.equal(scenario.cleanup.requested, true);
      assert.equal(scenario.cleanup.authorizationStatus, "unverified");
      assert.match(scenario.cleanup.reference, /^synthetic-cleanup-/);
      assert.equal(scenario.cleanup.requestedRevision, "cleanup-review-1");
      assert.equal(scenario.cleanup.outcome, "unknown");
    }
  },
);

Then(
  "preparation rejects the unauthorized cleanup claim safely",
  function (this: InputPreparationWorld) {
    assert.ok(this.error instanceof InputPreparationError);
    assert.equal(this.error.code, "invalid-scenario-data");
    assert.doesNotMatch(this.error.message, /cleanup-review|synthetic-cleanup/);
    assert.equal(this.descriptor, undefined);
  },
);
