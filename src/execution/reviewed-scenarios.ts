import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  validateFeatureFile,
  type ReviewedStepManifest,
} from "../validation/feature-validator";
import type { ScenarioApproval } from "../validation/scenario-selector";
import type { ReviewedFixtureFieldPolicy } from "../input-preparation";

function resolveRepositoryRoot(startDir: string): string {
  for (const relative of ["../../../..", "../.."]) {
    const candidate = path.resolve(startDir, relative);
    if (existsSync(path.join(candidate, "cucumber-execution.json"))) {
      return candidate;
    }
  }
  return path.resolve(startDir, "../../../..");
}

export const REPOSITORY_ROOT = resolveRepositoryRoot(__dirname);
export const REVIEWED_FEATURE_PATH =
  "fixtures/execution/reviewed-scenarios.feature";
export const INPUT_FIXTURE_PATH = "fixtures/execution/approved-inputs.json";

export const REVIEWED_SOURCE_REVISION = "rr207-synthetic-source-2";
const REVIEWED_FEATURE_REVISION =
  "8abf6f3bbe87011a681f2a6468e27004b133967fa1ea98bcc60debbbe7c7e41f";
export const REVIEWED_IMPLEMENTATION_REVISION =
  "f815234b2a59db41a2c82d3f6b47f8156d873af0b266d6655e479a5da8249ba3";

const stepManifest: ReviewedStepManifest = {
  implementationRevision: REVIEWED_IMPLEMENTATION_REVISION,
  steps: [
    {
      id: "explore-owned-demo",
      expression: "I open owned local account registration",
    },
    {
      id: "confirm-owned-demo",
      expression: "the owned local account registration page is visible",
    },
    {
      id: "leave-owned-demo",
      expression: "I return from owned local account registration to sign in",
    },
    {
      id: "confirm-owned-signin",
      expression: "the owned local sign in page is visible",
    },
    {
      id: "open-synthetic-page",
      expression: "the synthetic reviewed page is open",
    },
    {
      id: "enter-prepared-name",
      expression: "I enter the prepared display name",
    },
    {
      id: "confirm-prepared-name",
      expression: "the synthetic page confirms the prepared display name",
    },
    { id: "confirm-status", expression: "the synthetic status says {string}" },
    {
      id: "retry-status",
      expression: "the synthetic status matches its retry attempt",
    },
    { id: "pending-step", expression: "the scenario is explicitly pending" },
    { id: "bounded-wait", expression: "I wait for {int} milliseconds" },
    {
      id: "unapproved-redirect",
      expression: "I follow a redirect to an unapproved target",
    },
    {
      id: "blocked-navigation",
      expression: "the unapproved navigation was blocked",
    },
  ],
};

function approveScenario(id: string, acceptanceTag: string) {
  return {
    id,
    tags: [
      "@web-safe-execution",
      `@scenario-id=${id}`,
      `@web-safe-execution-${acceptanceTag}`,
    ],
  };
}

const reviewedApproval: ScenarioApproval = {
  featurePath: REVIEWED_FEATURE_PATH,
  sourceRevision: REVIEWED_SOURCE_REVISION,
  featureRevision: REVIEWED_FEATURE_REVISION,
  implementationRevision: REVIEWED_IMPLEMENTATION_REVISION,
  scenarios: [
    approveScenario("browser-flow", "S01"),
    approveScenario("local-demo-navigation", "S04"),
    approveScenario("retry-assertion-flow", "S03"),
    approveScenario("assertion-failure", "S02"),
    approveScenario("pending-flow", "S02"),
    approveScenario("undefined-flow", "S02"),
    approveScenario("timeout-flow", "S03"),
    approveScenario("redirect-flow", "S03"),
  ],
};

export const reviewedFixturePolicy: ReviewedFixtureFieldPolicy = {
  version: 1,
  id: "rrdweb4-synthetic-fixtures",
  revision: "synthetic-field-policy-1",
  sharedFields: {},
  scenarioFields: {
    "local-demo-navigation": { displayName: { type: "string", maxLength: 64 } },
    "browser-flow": { displayName: { type: "string", maxLength: 64 } },
    "retry-assertion-flow": { displayName: { type: "string", maxLength: 64 } },
    "assertion-failure": { displayName: { type: "string", maxLength: 64 } },
    "pending-flow": { displayName: { type: "string", maxLength: 64 } },
    "undefined-flow": { displayName: { type: "string", maxLength: 64 } },
    "timeout-flow": { displayName: { type: "string", maxLength: 64 } },
    "redirect-flow": { displayName: { type: "string", maxLength: 64 } },
  },
};

function hashFile(relativePath: string): string {
  return createHash("sha256")
    .update(readFileSync(path.join(REPOSITORY_ROOT, relativePath)))
    .digest("hex");
}

const RUNTIME_DEPENDENCIES = [
  "@cucumber/cucumber",
  "@cucumber/cucumber-expressions",
  "@cucumber/gherkin",
  "@playwright/test",
  "p-queue",
  "p-retry",
  "playwright",
  "playwright-core",
  "zod",
] as const;

export function runtimePackagePath(name: string): string {
  let directory = path.dirname(
    require.resolve(name, { paths: [REPOSITORY_ROOT] }),
  );
  while (directory !== path.dirname(directory)) {
    const manifest = path.join(directory, "package.json");
    if (existsSync(manifest)) {
      const identity = JSON.parse(readFileSync(manifest, "utf8")) as {
        name?: string;
        version?: string;
      };
      if (identity.name === name && typeof identity.version === "string")
        return manifest;
    }
    directory = path.dirname(directory);
  }
  throw new Error("Reviewed runtime package manifest is unavailable");
}

/**
 * The only parts of package.json that change runtime behaviour. Scripts,
 * devDependencies, version and metadata are deliberately excluded so that they
 * cannot invalidate a recorded implementation review.
 */
export function runtimeManifestDigestInput(): string {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"),
  ) as {
    dependencies?: unknown;
    peerDependencies?: unknown;
    exports?: unknown;
  };
  return JSON.stringify({
    dependencies: manifest.dependencies,
    peerDependencies: manifest.peerDependencies,
    exports: manifest.exports,
  });
}

export function calculateReviewedImplementationRevision(): string {
  const hash = createHash("sha256");
  for (const relativePath of [
    "cucumber-execution.json",
    "tsconfig.cucumber.json",
    "src/adapter/v1.ts",
    "src/adapter/v2.ts",
    "src/adapter/v2-schemas.ts",
    "src/adapter/v2-report-schemas.ts",
    "src/adapter/v2-validation.ts",
    "dist/cucumber/src/adapter/v2.js",
    "dist/cucumber/src/adapter/v2-schemas.js",
    "dist/cucumber/src/adapter/v2-report-schemas.js",
    "dist/cucumber/src/adapter/v2-validation.js",
    "dist/cucumber/src/adapter/v1.js",
    "src/execution/index.ts",
    "src/execution/types.ts",
    "src/execution/options.ts",
    "src/execution/scenario-worker.ts",
    "src/execution/attempt-runner.ts",
    "src/execution/fixture-server.ts",
    "src/execution/process-control.ts",
    "src/execution/cucumber-report.ts",
    "src/execution/limits.ts",
    "src/execution/cleanup-diagnostics.ts",
    "src/execution/guarded-route.ts",
    "src/execution/owned-evidence.ts",
    "src/execution/owned-evidence-formatter.ts",
    "src/execution/owned-local-labels.ts",
    "src/reporting/index.ts",
    "src/reporting/output.ts",
    "features/execution/steps.ts",
    "features/execution/support/hooks.ts",
    "features/execution/support/world.ts",
    "features/support/step-timeout.ts",
    "src/input-preparation/index.ts",
    "src/input-preparation/types.ts",
    "src/input-preparation/schemas.ts",
    "src/input-preparation/policy-check.ts",
    "src/input-preparation/data-references.ts",
    "src/input-preparation/runtime-login.ts",
    "src/input-preparation/operator-prompt.ts",
    "src/validation/feature-validator.ts",
    "src/validation/feature-types.ts",
    "src/validation/feature-io.ts",
    "src/validation/feature-limits.ts",
    "src/validation/scenario-selector.ts",
    "dist/cucumber/src/execution/index.js",
    "dist/cucumber/src/execution/types.js",
    "dist/cucumber/src/execution/options.js",
    "dist/cucumber/src/execution/scenario-worker.js",
    "dist/cucumber/src/execution/attempt-runner.js",
    "dist/cucumber/src/execution/fixture-server.js",
    "dist/cucumber/src/execution/process-control.js",
    "dist/cucumber/src/execution/cucumber-report.js",
    "dist/cucumber/src/execution/limits.js",
    "dist/cucumber/src/execution/cleanup-diagnostics.js",
    "dist/cucumber/src/execution/guarded-route.js",
    "dist/cucumber/src/execution/owned-evidence.js",
    "dist/cucumber/src/execution/owned-evidence-formatter.js",
    "dist/cucumber/src/execution/owned-local-labels.js",
    "dist/cucumber/src/execution/cli.js",
    "dist/cucumber/src/execution/reviewed-scenarios.js",
    "dist/cucumber/src/reporting/index.js",
    "dist/cucumber/src/reporting/output.js",
    "dist/cucumber/src/input-preparation/index.js",
    "dist/cucumber/src/input-preparation/types.js",
    "dist/cucumber/src/input-preparation/schemas.js",
    "dist/cucumber/src/input-preparation/policy-check.js",
    "dist/cucumber/src/input-preparation/data-references.js",
    "dist/cucumber/src/input-preparation/runtime-login.js",
    "dist/cucumber/src/input-preparation/operator-prompt.js",
    "dist/cucumber/src/validation/feature-validator.js",
    "dist/cucumber/src/validation/feature-types.js",
    "dist/cucumber/src/validation/feature-io.js",
    "dist/cucumber/src/validation/feature-limits.js",
    "dist/cucumber/src/validation/scenario-selector.js",
    "dist/cucumber/features/execution/steps.js",
    "dist/cucumber/features/execution/support/hooks.js",
    "dist/cucumber/features/execution/support/world.js",
    "dist/cucumber/features/support/step-timeout.js",
  ]) {
    hash.update(relativePath).update("\0");
    const bytes = readFileSync(path.join(REPOSITORY_ROOT, relativePath));
    const normalized =
      relativePath === "dist/cucumber/src/execution/reviewed-scenarios.js"
        ? bytes
            .toString("utf8")
            .replace(REVIEWED_IMPLEMENTATION_REVISION, "<PINNED-REVISION>")
        : bytes;
    hash.update(normalized).update("\0");
  }
  hash.update("package.json#runtime").update("\0");
  hash.update(runtimeManifestDigestInput()).update("\0");
  for (const name of RUNTIME_DEPENDENCIES) {
    hash.update(name).update("\0");
    hash.update(readFileSync(runtimePackagePath(name))).update("\0");
  }
  hash.update(JSON.stringify(stepManifest.steps)).update("\0");
  hash.update(JSON.stringify(reviewedFixturePolicy)).update("\0");
  hash.update(readFileSync(path.join(REPOSITORY_ROOT, INPUT_FIXTURE_PATH)));
  return hash.digest("hex");
}

function dependenciesMatchPackage(): boolean {
  try {
    const manifest = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"),
    ) as {
      dependencies: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    return RUNTIME_DEPENDENCIES.every((name) => {
      const installed = JSON.parse(
        readFileSync(runtimePackagePath(name), "utf8"),
      ) as { version?: string };
      if (name === "@cucumber/cucumber") {
        const peerRange = manifest.peerDependencies?.[name];
        return (
          peerRange === "^13.0.0" &&
          typeof installed.version === "string" &&
          /^13\.\d+\.\d+$/.test(installed.version)
        );
      }
      // The review digest above also binds the exact installed package manifest.
      if (name === "@cucumber/gherkin") {
        return (
          manifest.dependencies[name] === "^43" &&
          typeof installed.version === "string" &&
          /^43\.\d+\.\d+$/.test(installed.version)
        );
      }
      const pinnedVersion =
        manifest.dependencies[
          name === "playwright" || name === "playwright-core"
            ? "@playwright/test"
            : name
        ];
      return (
        typeof pinnedVersion === "string" && installed.version === pinnedVersion
      );
    });
  } catch {
    return false;
  }
}

export async function loadReviewedScenarios(): Promise<{
  readonly approval: ScenarioApproval;
  readonly validation: Awaited<ReturnType<typeof validateFeatureFile>>;
}> {
  if (
    !dependenciesMatchPackage() ||
    hashFile(REVIEWED_FEATURE_PATH) !== REVIEWED_FEATURE_REVISION ||
    calculateReviewedImplementationRevision() !==
      REVIEWED_IMPLEMENTATION_REVISION
  ) {
    throw new Error("Pinned synthetic scenario review is stale");
  }
  const validation = await validateFeatureFile({
    workspaceRoot: REPOSITORY_ROOT,
    featurePath: REVIEWED_FEATURE_PATH,
    sourceRevision: REVIEWED_SOURCE_REVISION,
    manifest: stepManifest,
  });
  if (
    !validation.valid ||
    validation.featureRevision !== REVIEWED_FEATURE_REVISION
  ) {
    throw new Error("Pinned synthetic scenarios could not be validated");
  }
  return { approval: reviewedApproval, validation };
}
