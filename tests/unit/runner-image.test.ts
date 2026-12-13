// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Static contract tests for Dockerfile, .dockerignore, docker/run.sh, and .github/workflows/docker.yml (digest pins, non-root pwuser, amd64 PR / arm64 main, zero retired names).
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPOSITORY_ROOT } from "../../src/execution/reviewed-scenarios";

const read = (relativePath: string): string =>
  readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8");

describe("RRDPLAT-96 Playwright runner image and workflow contracts", () => {
  it("pins every Dockerfile FROM stage to the package.json Playwright version by digest and runs as pwuser", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies: Record<string, string>;
    };
    const playwrightVersion = pkg.dependencies["@playwright/test"];
    const dockerfile = read("Dockerfile");
    const froms = dockerfile.match(/^FROM .+$/gm) ?? [];
    expect(froms.length).toBeGreaterThanOrEqual(2);
    for (const line of froms) {
      expect(line).toMatch(
        new RegExp(
          `^FROM mcr\\.microsoft\\.com/playwright:v${playwrightVersion.replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}( AS \\w+)?$`,
        ),
      );
    }
    expect(dockerfile).toMatch(/^USER pwuser$/m);
    expect(dockerfile).toMatch(/^ENTRYPOINT \["\/app\/docker\/run\.sh"\]$/m);
    expect(dockerfile).not.toMatch(/NODE_AUTH_TOKEN|secret|userconfig/i);
  });

  it("ships an executable POSIX entrypoint and excludes secrets and dev artifacts in .dockerignore", () => {
    const mode = statSync(path.join(REPOSITORY_ROOT, "docker/run.sh")).mode;
    expect(mode & 0o111).not.toBe(0);
    const runSh = read("docker/run.sh");
    expect(runSh).toMatch(/^#!\/bin\/sh\b/);
    expect(runSh).toContain("exec node /app/dist/cucumber/src/runner/main.js");

    const ignore = read(".dockerignore");
    for (const entry of [".git", "node_modules", "dist", ".env", "reports"]) {
      expect(ignore).toMatch(new RegExp(`^${entry.replace(".", "\\.")}$`, "m"));
    }
  });

  it("pins docker.yml actions by SHA, uses amd64-only on PRs, and builds arm64 for ECR on main", () => {
    const workflow = read(".github/workflows/docker.yml");
    const uses = workflow.match(/uses:\s+[^\s#]+/g) ?? [];
    expect(uses.length).toBeGreaterThanOrEqual(6);
    for (const line of uses) {
      expect(line).toMatch(/@[0-9a-f]{40}$/);
    }
    expect(workflow).toContain("docker build --platform linux/amd64");
    expect(workflow).toContain("platforms: arm64");
    expect(workflow).toContain("AWS_ECR_PUSH_ROLE_ARN");
    expect(workflow).toContain("buildproveship/runner-playwright");
    expect(workflow).not.toMatch(/releaseready/i);
  });
});
