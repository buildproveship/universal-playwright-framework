import { orderedSecrets } from "../secret-values";
// One-shot Playwright container entrypoint logic (RRDPLAT-96).
// Never logs secrets, tokens, or URL paths/queries; writes JUnit, Cucumber JSON, traces/videos, and summary.json.
import { MAX_RUN_TIMEOUT_MS } from "../execution/limits";
import { terminateOwnedProcess } from "../execution/process-control";
import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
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
  readonly stopDiagnostic?: string;
  readonly spawnError?: string;
  readonly processExitCode: number | null;
  readonly totals: Totals;
}

export interface RunnerDependencies {
  readonly executeSuite: (
    config: ResolvedRunnerConfig,
    runDir: string,
    env: RunnerEnv,
    signal?: AbortSignal,
  ) => Promise<SuiteExecutionResult>;
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

const SENSITIVE_ENV_KEY = /token|secret|password|key|auth|cookie/i;

export function collectSensitiveValues(env: RunnerEnv): readonly string[] {
  return orderedSecrets(
    Object.entries(env)
      .filter(([key]) => SENSITIVE_ENV_KEY.test(key))
      .map(([, value]) => value),
  );
}

export function sanitizeChildOutput(
  text: string,
  secrets: readonly string[],
): string {
  let clean = text
    .replace(
      /(https?:\/\/[^\s"'<>/?#]+)((?:\/[^\s"'<>?#]+|\?[^\s"'<>#]*|#[^\s"'<>]*)+)/gi,
      "$1/[REDACTED]",
    )
    .replace(/(^|[\s"'<])(\?[^\s"'<>#]+)/g, "$1?[REDACTED]");
  for (const secret of orderedSecrets(secrets)) {
    clean = clean.split(secret).join("[REDACTED]");
  }
  return clean;
}

export function createSanitizingLineWriter(
  secrets: readonly string[],
  write: (text: string) => void,
): { push: (chunk: string) => void; flush: () => void } {
  let droppingLine = false;
  const maxBuffer = 64 * 1024;
  let buffer = "";

  const flushSegment = (segment: string) => {
    if (segment.length > 0) {
      write(sanitizeChildOutput(segment, secrets));
    }
  };

  return {
    push(chunk: string) {
      if (droppingLine) {
        const newline = chunk.indexOf("\n");
        if (newline === -1) return;
        droppingLine = false;
        buffer = chunk.slice(newline + 1);
      } else buffer += chunk;
      const lastNewline = buffer.lastIndexOf("\n");
      if (lastNewline !== -1) {
        const ready = buffer.slice(0, lastNewline + 1);
        buffer = buffer.slice(lastNewline + 1);
        flushSegment(ready);
      }
      if (buffer.length > maxBuffer) {
        // A partial write could expose a suffix of a secret or URL across chunks.
        write("[REDACTED oversized line]\n");
        droppingLine = true;
        buffer = "";
      }
    },
    flush() {
      flushSegment(buffer);
      buffer = "";
    },
  };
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
  signal?: AbortSignal,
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
  return runCucumberProcess(
    args,
    repoRoot,
    reportPath,
    {
      ...env,
      RR_BASE_URL: config.target.toString(),
      RR_OUT_DIR: runDir,
      RR_RUN_ID: config.runId,
    },
    signal,
  );
}

export async function runCucumberProcess(
  args: string[],
  repoRoot: string,
  reportPath: string,
  env: RunnerEnv,
  signal?: AbortSignal,
  timeoutMs = MAX_RUN_TIMEOUT_MS,
): Promise<SuiteExecutionResult> {
  const stopped = {
    processExitCode: null,
    totals: { total: 1, passed: 0, failed: 1, skipped: 0 },
  };
  const secrets = collectSensitiveValues(env);
  if (signal?.aborted)
    return { ...stopped, stopDiagnostic: "Cucumber cancelled before spawn." };

  return await new Promise<SuiteExecutionResult>((resolveResult) => {
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env,
      detached: process.platform !== "win32",
    });
    const stdoutWriter = createSanitizingLineWriter(secrets, (text) => {
      process.stdout.write(text);
    });
    const stderrWriter = createSanitizingLineWriter(secrets, (text) => {
      process.stderr.write(text);
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutWriter.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderrWriter.push(chunk);
    });
    let settled = false;
    const finish = (result: SuiteExecutionResult) => {
      stdoutWriter.flush();
      stderrWriter.flush();
      resolveResult(result);
    };
    const claim = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      return true;
    };
    const stop = () => {
      if (!claim()) return;
      const cause = signal?.aborted ? "cancelled" : "timed out";
      const complete = (confirmed: boolean) => {
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish({
          ...stopped,
          stopDiagnostic: `Cucumber ${cause}. ${confirmed ? "Process stopped." : "Process cleanup unconfirmed."}`,
        });
      };
      void terminateOwnedProcess(child).then(complete, () => {
        complete(false);
      });
    };
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", (err) => {
      if (claim())
        finish({
          ...stopped,
          spawnError: sanitizeChildOutput(err.message, secrets),
        });
    });
    child.once("close", (code) => {
      if (claim())
        finish({
          processExitCode: code,
          totals: readTotalsFallback(reportPath, code),
        });
    });
  });
}

function ensureOutputDirectories(outDir: string, runId: string): string {
  if (existsSync(outDir)) {
    const stat = lstatSync(outDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new RunnerConfigError(
        "RR_OUT_DIR must be a regular directory, not a symlink.",
      );
    }
  } else {
    mkdirSync(outDir, { recursive: true });
    if (lstatSync(outDir).isSymbolicLink()) {
      throw new RunnerConfigError("RR_OUT_DIR must not be a symlink.");
    }
  }

  const realOutDir = realpathSync(outDir);
  const runDir = join(realOutDir, runId);
  const rel = relative(realOutDir, runDir);
  if (
    !rel ||
    isAbsolute(rel) ||
    rel === ".." ||
    rel.startsWith("..") ||
    rel.includes("/") ||
    rel.includes("\\")
  ) {
    throw new RunnerConfigError("RR_RUN_ID escapes the output directory.");
  }
  mkdirSync(runDir);
  if (lstatSync(runDir).isSymbolicLink()) {
    throw new RunnerConfigError("Run output directory must not be a symlink.");
  }
  for (const sub of ["allure-results", "traces", "videos"]) {
    mkdirSync(join(runDir, sub));
  }
  return runDir;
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
  signal?: AbortSignal,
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

  let runDir: string;
  try {
    runDir = ensureOutputDirectories(config.outDir, config.runId);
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
  const execution = await dependencies.executeSuite(
    config,
    runDir,
    env,
    signal,
  );
  if (execution.stopDiagnostic) dependencies.stderr(execution.stopDiagnostic);
  if (execution.spawnError !== undefined) {
    dependencies.stderr(`Config error: ${execution.spawnError}`);
    return exitCodeFor("config-error");
  }
  if (execution.processExitCode === 2) {
    dependencies.stderr("Config error: Cucumber exited with setup error (2).");
    return exitCodeFor("config-error");
  }

  const summary = buildSummary({
    runId: config.runId,
    target: config.target,
    suite: config.suite,
    workers: config.workers,
    totals: execution.totals,
    durationMs: Date.now() - started,
    processExitCode: execution.processExitCode,
  });
  try {
    writeFileSync(
      join(runDir, "summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
      { flag: "wx" },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to write summary.json.";
    dependencies.stderr(`Config error: ${message}`);
    return exitCodeFor("config-error");
  }
  dependencies.stdout(
    `Run ${config.runId}: ${String(summary.totals.passed)} passed, ${String(summary.totals.failed)} failed, exit ${String(summary.exitCode)}`,
  );
  return summary.exitCode;
}
