// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Static contract tests for Dockerfile, .dockerignore, docker/run.sh, cucumber.json, and .github/workflows/docker.yml.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPOSITORY_ROOT } from "../../src/execution/reviewed-scenarios";

const read = (relativePath: string): string =>
  readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8");

describe("RRDPLAT-96 Playwright runner image and workflow contracts", () => {
  it("pins every Dockerfile FROM stage to the package.json Playwright version by digest and runs as pwuser", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const playwrightVersion =
      pkg.dependencies?.["@playwright/test"] ??
      pkg.devDependencies?.["@playwright/test"];
    expect(playwrightVersion).toBeTruthy();
    expect(pkg.dependencies?.typescript).toBeTruthy();
    expect(pkg.devDependencies?.typescript).toBeUndefined();
    const dockerfile = read("Dockerfile");
    const froms = dockerfile.match(/^FROM .+$/gm) ?? [];
    expect(froms.length).toBeGreaterThanOrEqual(2);
    for (const line of froms) {
      expect(line).toMatch(
        new RegExp(
          `^FROM mcr\\.microsoft\\.com/playwright:v${String(playwrightVersion).replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}( AS \\w+)?$`,
        ),
      );
    }
    expect(dockerfile).toMatch(/^USER pwuser$/m);
    expect(dockerfile).toMatch(/^ENTRYPOINT \["\/app\/docker\/run\.sh"\]$/m);
    expect(dockerfile).not.toMatch(/NODE_AUTH_TOKEN|secret|userconfig/i);
  });

  it("ships an executable POSIX entrypoint, safe regression paths, and .dockerignore exclusions", () => {
    const mode = statSync(path.join(REPOSITORY_ROOT, "docker/run.sh")).mode;
    expect(mode & 0o111).not.toBe(0);
    const runSh = read("docker/run.sh");
    expect(runSh).toMatch(/^#!\/bin\/sh\b/);
    expect(runSh).toContain("exec node /app/dist/cucumber/src/runner/main.js");

    const ignore = read(".dockerignore");
    for (const entry of [".git", "node_modules", "dist", ".env", "reports"]) {
      expect(ignore).toMatch(new RegExp(`^${entry.replace(".", "\\.")}$`, "m"));
    }

    const cucumber = JSON.parse(read("cucumber.json")) as {
      regression: { paths?: string[] };
      smoke: { paths?: string[] };
    };
    expect(cucumber.regression.paths).toEqual(["features/synthetic.feature"]);
    expect(cucumber.smoke.paths).toEqual(["features/runner-smoke.feature"]);
  });

  it("uses only GitHub-owned SHA-pinned actions in docker.yml, scans amd64 on PRs, and publishes arm64 only from main", () => {
    const workflow = read(".github/workflows/docker.yml");
    const uses = workflow.match(/uses:\s+[^\s#]+/g) ?? [];
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const line of uses) {
      expect(line).toMatch(/^uses:\s+actions\/[^@]+@[0-9a-f]{40}$/);
    }
    expect(workflow).toContain("docker build --platform linux/amd64");
    expect(workflow).toContain("runs-on: ubuntu-24.04-arm");
    expect(workflow).toContain("github.ref == 'refs/heads/main'");
    expect(workflow).toContain("TRIVY_SHA256_LINUX_X64");
    expect(workflow).toContain("AWS_ECR_PUSH_ROLE_ARN");
    expect(workflow).toContain("buildproveship/runner-playwright");
    expect(workflow).toContain(":main-arm64");
    expect(workflow).toContain("- src/**");
    expect(workflow).toContain("- features/**");
    expect(workflow).toContain("- fixtures/**");
    expect(workflow).not.toMatch(/releaseready/i);

    const smokeHooks = read("features/support/runner-smoke-hooks.ts");
    expect(smokeHooks).toContain("context.route");
    expect(smokeHooks).toContain("settleApprovedRoute(route,");
    expect(smokeHooks).not.toContain("route.continue(");
    expect(smokeHooks).toContain("requestOrigin !== approvedOrigin");
  });
});
