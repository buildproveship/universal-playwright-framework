// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Validates fail-closed runner environment parsing, safe-target URL rules, worker ceiling, and suite/tag allowlists.
import { describe, expect, it } from "vitest";
import {
  resolveRunnerConfig,
  RunnerConfigError,
} from "../../src/runner/target";

describe("RRDPLAT-96 runner configuration and target safety", () => {
  it("allows loopback HTTP targets without RR_ALLOWED_TARGET_HOSTS and applies defaults", () => {
    const config = resolveRunnerConfig({
      RR_BASE_URL: "http://127.0.0.1:8080/health?ignored=1",
    });
    expect(config.target.origin).toBe("http://127.0.0.1:8080");
    expect(config.suite).toBe("regression");
    expect(config.workers).toBe(2);
    expect(config.outDir).toBe("/out");
    expect(config.runId).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/);
  });

  it("refuses missing, invalid, credentialed, or non-HTTPS non-loopback targets", () => {
    for (const env of [
      {},
      { RR_BASE_URL: "not-a-url" },
      { RR_BASE_URL: "file:///etc/passwd" },
      { RR_BASE_URL: "https://user:pass@uat.buildproveship.com" },
      {
        RR_BASE_URL: "http://uat.buildproveship.com",
        RR_ALLOWED_TARGET_HOSTS: "uat.buildproveship.com",
      },
      { RR_BASE_URL: "https://uat.buildproveship.com" },
      {
        RR_BASE_URL: "https://uat.buildproveship.com",
        RR_ALLOWED_TARGET_HOSTS: "*.buildproveship.com",
      },
    ]) {
      expect(() => resolveRunnerConfig(env)).toThrow(RunnerConfigError);
    }
  });

  it("allows an exact non-loopback HTTPS host listed in RR_ALLOWED_TARGET_HOSTS", () => {
    const config = resolveRunnerConfig({
      RR_BASE_URL: "https://uat.buildproveship.com/app",
      RR_ALLOWED_TARGET_HOSTS: "example.invalid, uat.buildproveship.com",
      RR_SUITE: "smoke",
      RR_WORKERS: "1",
      RR_TAGS: "@runner-smoke",
      RR_RUN_ID: "uat-run-01",
      RR_OUT_DIR: "/var/lib/bps/out",
    });
    expect(config.target.origin).toBe("https://uat.buildproveship.com");
    expect(config.suite).toBe("smoke");
    expect(config.workers).toBe(1);
    expect(config.tags).toBe("@runner-smoke");
    expect(config.runId).toBe("uat-run-01");
    expect(config.outDir).toBe("/var/lib/bps/out");
  });

  it("enforces the ADR-003 worker ceiling, approved suite list, and safe runId/tags", () => {
    expect(() =>
      resolveRunnerConfig({
        RR_BASE_URL: "http://localhost:3000",
        RR_WORKERS: "3",
      }),
    ).toThrow(RunnerConfigError);
    expect(() =>
      resolveRunnerConfig({
        RR_BASE_URL: "http://localhost:3000",
        RR_WORKERS: "0",
      }),
    ).toThrow(RunnerConfigError);
    expect(() =>
      resolveRunnerConfig({
        RR_BASE_URL: "http://localhost:3000",
        RR_SUITE: "../etc/passwd",
      }),
    ).toThrow(RunnerConfigError);
    expect(() =>
      resolveRunnerConfig({
        RR_BASE_URL: "http://localhost:3000",
        RR_RUN_ID: "../escape",
      }),
    ).toThrow(RunnerConfigError);
    expect(() =>
      resolveRunnerConfig({
        RR_BASE_URL: "http://localhost:3000",
        RR_TAGS: "@smoke\n--format",
      }),
    ).toThrow(RunnerConfigError);
  });
});
