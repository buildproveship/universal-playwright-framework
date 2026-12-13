// One-shot Playwright container entrypoint logic (RRDPLAT-96).
// Never logs secrets, tokens, or URL paths/queries; writes JUnit, Cucumber JSON, traces/videos, and summary.json.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunnerEnv } from "./env";
import {
  buildSummary,
  exitCodeFor,
  parseCucumberJsonReport,
  type Totals,
} from "./summary";
import {
  resolveRunnerConfig,
  RunnerConfigError,
  type ResolvedRunnerConfig,
} from "./target";

interface SuiteExecutionResult {
  readonly spawnError?: string;
  readonly processExitCode: number | null;
  readonly totals: Totals;
}

export interface RunnerDependencies {
  readonly executeSuite: (
    config: ResolvedRunnerConfig,
    runDir: string,
    env: RunnerEnv,
  ) => Promise<SuiteExecutionResult>;
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

function defaultRepositoryRoot(): string {
  return resolve(__dirname, "../../../..");
}

function resolveCucumberBin(repoRoot: string): string {
  const candidates = [
    join(repoRoot, "node_modules/@cucumber/cucumber/bin/cucumber-js"),
    join(repoRoot, "node_modules/@cucumber/cucumber/bin/cucumber.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return join(repoRoot, "node_modules/.bin/cucumber-js");
}

function readTotalsFallback(
  reportPath: string,
  processExitCode: number | null,
): Totals {
  if (existsSync(reportPath)) {
    try {
      return parseCucumberJsonReport(readFileSync(reportPath, "utf8"));
    } catch {
      return { total: 1, passed: 0, failed: 1, skipped: 0 };
    }
  }
  return processExitCode === 0
    ? { total: 0, passed: 0, failed: 0, skipped: 0 }
    : { total: 1, passed: 0, failed: 1, skipped: 0 };
}

async function defaultExecuteSuite(
  config: ResolvedRunnerConfig,
  runDir: string,
  env: RunnerEnv,
): Promise<SuiteExecutionResult> {
  const repoRoot = defaultRepositoryRoot();
  const cucumberBin = resolveCucumberBin(repoRoot);
  if (!existsSync(cucumberBin)) {
    return {
      spawnError: "Cucumber executable is missing from node_modules.",
      processExitCode: null,
      totals: { total: 0, passed: 0, failed: 0, skipped: 0 },
    };
  }
  const reportPath = join(runDir, "cucumber-report.json");
  const junitPath = join(runDir, "junit.xml");
  const args = [
    cucumberBin,
    "--config",
    "cucumber.json",
    "--profile",
    config.suite,
    "--format",
    "progress",
    "--format",
    `json:${reportPath}`,
    "--format",
    `junit:${junitPath}`,
  ];
  if (config.workers > 1) {
    args.push("--parallel", String(config.workers));
  }
  if (config.tags !== undefined) {
    args.push("--tags", config.tags);
  }

  return await new Promise<SuiteExecutionResult>((resolveResult) => {
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      shell: false,
      stdio: "inherit",
      env: {
        ...env,
        RR_BASE_URL: config.target.toString(),
        RR_OUT_DIR: runDir,
        RR_RUN_ID: config.runId,
      },
    });
    child.once("error", (err) => {
      resolveResult({
        spawnError: err.message,
        processExitCode: null,
        totals: { total: 0, passed: 0, failed: 0, skipped: 0 },
      });
    });
    child.once("close", (code) => {
      resolveResult({
        processExitCode: code,
        totals: readTotalsFallback(reportPath, code),
      });
    });
  });
}

function ensureOutputDirectories(runDir: string): void {
  mkdirSync(runDir, { recursive: true });
  for (const sub of ["allure-results", "traces", "videos"]) {
    mkdirSync(join(runDir, sub), { recursive: true });
  }
}

export async function runRunner(
  env: RunnerEnv,
  dependencies: RunnerDependencies = {
    executeSuite: defaultExecuteSuite,
    stdout: (line) => {
      process.stdout.write(`${line}\n`);
    },
    stderr: (line) => {
      process.stderr.write(`${line}\n`);
    },
  },
): Promise<0 | 1 | 2> {
  let config: ResolvedRunnerConfig;
  try {
    config = resolveRunnerConfig(env);
  } catch (error) {
    const message =
      error instanceof RunnerConfigError
        ? error.message
        : "Invalid runner configuration.";
    dependencies.stderr(`Config error: ${message}`);
    return exitCodeFor("config-error");
  }

  const runDir = join(config.outDir, config.runId);
  try {
    ensureOutputDirectories(runDir);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Unable to create output directory.";
    dependencies.stderr(`Config error: ${message}`);
    return exitCodeFor("config-error");
  }

  dependencies.stdout(
    `Run ${config.runId}: suite ${config.suite} (workers=${String(config.workers)}) against ${config.target.origin}`,
  );

  const started = Date.now();
  const execution = await dependencies.executeSuite(config, runDir, env);
  if (execution.spawnError !== undefined) {
    dependencies.stderr(`Config error: ${execution.spawnError}`);
    return exitCodeFor("config-error");
  }

  const summary = buildSummary({
    runId: config.runId,
    target: config.target,
    suite: config.suite,
    workers: config.workers,
    totals: execution.totals,
    durationMs: Date.now() - started,
  });
  writeFileSync(
    join(runDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  dependencies.stdout(
    `Run ${config.runId}: ${String(summary.totals.passed)} passed, ${String(summary.totals.failed)} failed, exit ${String(summary.exitCode)}`,
  );
  return summary.exitCode;
}
