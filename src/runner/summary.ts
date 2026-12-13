// Parses Cucumber JSON results and builds origin-only summary.json for S3 evidence upload.

export interface Totals {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

interface RunnerArtifacts {
  readonly junit: string;
  readonly cucumberJson: string;
  readonly allureResultsDir: string;
  readonly tracesDir: string;
  readonly videosDir: string;
}

export interface RunnerSummary {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly target: string;
  readonly suite: string;
  readonly workers: number;
  readonly totals: Totals;
  readonly durationMs: number;
  readonly artifacts: RunnerArtifacts;
  readonly exitCode: 0 | 1;
}

interface CucumberStep {
  readonly result?: {
    readonly status?: string;
  };
}

interface CucumberElement {
  readonly type?: string;
  readonly steps?: readonly CucumberStep[];
  readonly before?: readonly CucumberStep[];
  readonly after?: readonly CucumberStep[];
}

interface CucumberFeature {
  readonly elements?: readonly CucumberElement[];
}

const FAILED_STATUSES = new Set(["failed", "ambiguous", "undefined"]);

function classifyScenario(
  element: CucumberElement,
): "passed" | "failed" | "skipped" {
  const entries = [
    ...(element.before ?? []),
    ...(element.steps ?? []),
    ...(element.after ?? []),
  ];
  if (entries.length === 0) {
    return "skipped";
  }
  const statuses = entries.map((entry) => entry.result?.status ?? "skipped");
  if (statuses.some((status) => FAILED_STATUSES.has(status))) {
    return "failed";
  }
  if (statuses.every((status) => status === "passed")) {
    return "passed";
  }
  return "skipped";
}

export function parseCucumberJsonReport(jsonText: string): Totals {
  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) {
    throw new Error("Cucumber JSON report must be an array");
  }
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const feature of parsed as readonly CucumberFeature[]) {
    for (const element of feature.elements ?? []) {
      if (element.type === "background") {
        continue;
      }
      const outcome = classifyScenario(element);
      if (outcome === "passed") {
        passed += 1;
      } else if (outcome === "failed") {
        failed += 1;
      } else {
        skipped += 1;
      }
    }
  }
  return {
    total: passed + failed + skipped,
    passed,
    failed,
    skipped,
  };
}

/** 0 all passed (at least 1 scenario, 0 skipped, child exited 0), 1 failures, 2 config/setup error. */
export function exitCodeFor(
  outcome: Totals | "config-error",
  processExitCode: number | null = 0,
): 0 | 1 | 2 {
  if (outcome === "config-error" || processExitCode === 2) {
    return 2;
  }
  if (processExitCode !== 0) {
    return 1;
  }
  return outcome.failed === 0 && outcome.skipped === 0 && outcome.passed > 0
    ? 0
    : 1;
}

export function buildSummary(input: {
  readonly runId: string;
  readonly target: URL;
  readonly suite: string;
  readonly workers: number;
  readonly totals: Totals;
  readonly durationMs: number;
  readonly processExitCode?: number | null;
}): RunnerSummary {
  const processExitCode =
    input.processExitCode === undefined ? 0 : input.processExitCode;
  const code = exitCodeFor(input.totals, processExitCode);
  return {
    schemaVersion: 1,
    runId: input.runId,
    target: input.target.origin,
    suite: input.suite,
    workers: input.workers,
    totals: input.totals,
    durationMs: input.durationMs,
    artifacts: {
      junit: "junit.xml",
      cucumberJson: "cucumber-report.json",
      allureResultsDir: "allure-results",
      tracesDir: "traces",
      videosDir: "videos",
    },
    exitCode: code === 0 ? 0 : 1,
  };
}
