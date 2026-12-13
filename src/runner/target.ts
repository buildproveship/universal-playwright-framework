// Fail-closed runner configuration and safe-target policy (RRDPLAT-96, ADR-003).
// Loopback targets need no allowlist; non-loopback targets must use https and appear in RR_ALLOWED_TARGET_HOSTS.
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { RunnerEnv } from "./env";

export class RunnerConfigError extends Error {
  override readonly name = "RunnerConfigError";
}

const MAX_WORKERS = 2;
const DEFAULT_SUITE = "regression";
const DEFAULT_OUT_DIR = "/out";

const ALLOWED_SUITES = new Set([
  "smoke",
  "regression",
  "login-ui",
  "reporting",
  "input-preparation",
  "adapter",
  "retry-regression",
  "default",
]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export interface ResolvedRunnerConfig {
  readonly target: URL;
  readonly suite: string;
  readonly tags?: string;
  readonly workers: number;
  readonly runId: string;
  readonly outDir: string;
}

function nonEmpty(value: string | undefined, fallback: string): string {
  return value === undefined || value === "" ? fallback : value;
}

function parseAllowedHosts(value: string | undefined): readonly string[] {
  const hosts = (value ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== "");
  if (hosts.some((host) => host.includes("*"))) {
    throw new RunnerConfigError(
      "RR_ALLOWED_TARGET_HOSTS must list exact hostnames: a wildcard is refused.",
    );
  }
  return hosts;
}

function resolveRunnerTarget(env: RunnerEnv): URL {
  const raw = env.RR_BASE_URL;
  if (raw === undefined || raw === "") {
    throw new RunnerConfigError("RR_BASE_URL must be set.");
  }
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    throw new RunnerConfigError("RR_BASE_URL is not a valid URL.");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new RunnerConfigError("RR_BASE_URL must be an http or https URL.");
  }
  if (target.username !== "" || target.password !== "") {
    throw new RunnerConfigError("RR_BASE_URL must not contain credentials.");
  }
  if (target.search !== "" || target.hash !== "") {
    throw new RunnerConfigError(
      "RR_BASE_URL must not contain query parameters or fragments.",
    );
  }
  const hostname = target.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(hostname)) {
    return target;
  }
  if (target.protocol !== "https:") {
    throw new RunnerConfigError(
      "A non-loopback target must use https; RR_BASE_URL is refused.",
    );
  }
  const allowedHosts = parseAllowedHosts(env.RR_ALLOWED_TARGET_HOSTS);
  if (!allowedHosts.includes(hostname)) {
    throw new RunnerConfigError(
      "The target host is not listed in RR_ALLOWED_TARGET_HOSTS; it is refused.",
    );
  }
  return target;
}

function resolveWorkers(raw: string | undefined): number {
  const value = nonEmpty(raw, String(MAX_WORKERS));
  if (!/^[0-9]+$/.test(value)) {
    throw new RunnerConfigError(
      "RR_WORKERS must be an integer between 1 and 2.",
    );
  }
  const parsed = Number.parseInt(value, 10);
  if (parsed < 1 || parsed > MAX_WORKERS) {
    throw new RunnerConfigError(
      `RR_WORKERS must be between 1 and ${String(MAX_WORKERS)} (ADR-003 t4g ceiling).`,
    );
  }
  return parsed;
}

function resolveTags(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  if (raw.length > 512 || hasControlChars(raw)) {
    throw new RunnerConfigError(
      "RR_TAGS contains invalid characters or exceeds 512 bytes.",
    );
  }
  return raw;
}

function resolveOutDir(raw: string | undefined): string {
  const outDir = nonEmpty(raw, DEFAULT_OUT_DIR);
  if (
    outDir.includes("\0") ||
    outDir.trim() === "" ||
    !isAbsolute(outDir) ||
    outDir.split(/[\\/]/).includes("..")
  ) {
    throw new RunnerConfigError(
      "RR_OUT_DIR must be an absolute directory path without traversal segments.",
    );
  }
  return outDir;
}

export function resolveRunnerConfig(env: RunnerEnv): ResolvedRunnerConfig {
  const target = resolveRunnerTarget(env);
  const suite = nonEmpty(env.RR_SUITE, DEFAULT_SUITE);
  if (!ALLOWED_SUITES.has(suite)) {
    throw new RunnerConfigError(
      "RR_SUITE is not an approved Cucumber profile.",
    );
  }
  const runId = nonEmpty(env.RR_RUN_ID, randomUUID());
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new RunnerConfigError("RR_RUN_ID contains invalid characters.");
  }
  const outDir = resolveOutDir(env.RR_OUT_DIR);
  const workers = resolveWorkers(env.RR_WORKERS);
  const tags = resolveTags(env.RR_TAGS);
  return {
    target,
    suite,
    ...(tags === undefined ? {} : { tags }),
    workers,
    runId,
    outDir,
  };
}
