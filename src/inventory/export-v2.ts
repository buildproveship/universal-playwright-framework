import type { TestInventory } from "./digest";

export type SourceTestCategory =
  "unit" | "contract" | "component" | "integration" | "e2e";

export interface SourceTestV2Item {
  readonly sourceTestId: string;
  readonly title: string;
  readonly suite: string;
  readonly journey: string;
  readonly category: SourceTestCategory;
  readonly runner: string;
  readonly sourceFormat: "gherkin" | "typescript";
  readonly path: string;
  readonly line: number;
  readonly endLine?: number;
  readonly contentDigest: string;
  readonly discoveryState: "identified" | "unresolved";
  readonly executionConfiguration:
    "configured" | "manual" | "planned" | "unknown";
  readonly limitations: readonly string[];
}

export interface SourceTestsV2ImportPayload {
  readonly schemaVersion: 2;
  readonly configuration: {
    readonly applicationVersion: number;
    readonly environmentVersion: number;
  };
  readonly importKey: string;
  readonly source: {
    readonly repositoryId: string;
    readonly revision: string;
  };
  readonly items: readonly SourceTestV2Item[];
}

export function toSourceTestsV2Import(
  inventory: TestInventory,
  options: {
    readonly applicationVersion: number;
    readonly environmentVersion: number;
    readonly importKey: string;
    readonly defaultJourney?: string;
    readonly defaultCategory?: SourceTestCategory;
    readonly executionConfiguration?: SourceTestV2Item["executionConfiguration"];
  },
): SourceTestsV2ImportPayload {
  const journey = options.defaultJourney ?? "default";
  const category = options.defaultCategory ?? "e2e";
  const executionConfiguration = options.executionConfiguration ?? "configured";

  return {
    schemaVersion: 2,
    configuration: {
      applicationVersion: options.applicationVersion,
      environmentVersion: options.environmentVersion,
    },
    importKey: options.importKey,
    source: {
      repositoryId: inventory.repositoryId,
      revision: inventory.commitRevision,
    },
    items: inventory.items.map((item) => ({
      sourceTestId: item.id,
      title: item.title,
      suite: item.suite || item.path,
      journey,
      category,
      runner: item.runner === "cucumber" ? "cucumber-js" : "playwright-test",
      sourceFormat: item.sourceFormat,
      path: item.path,
      line: item.line,
      ...(item.endLine !== undefined ? { endLine: item.endLine } : {}),
      contentDigest: item.sourceDigest,
      discoveryState: item.stable ? "identified" : "unresolved",
      executionConfiguration,
      limitations: item.stable ? [] : ["Needs permanent source test ID"],
    })),
  };
}
