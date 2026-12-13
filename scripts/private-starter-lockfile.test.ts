// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Dependency reachability and public starter lock resolution without installation.
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { readFileSync } from "node:fs";
import {
  readPnpmLockAsNpmLock,
  starterDependencyGraph,
  starterLockPackages,
} from "./private-starter-lockfile";

test("starter lock keeps exactly the entries its own dependencies reach, resolved as Node resolves them", () => {
  const packages = {
    "": { name: "source" },
    "node_modules/runtime": {
      dependencies: { shared: "1.0.0", nested: "2.0.0" },
      optionalDependencies: { "absent-optional": "1.0.0" },
    },
    "node_modules/runtime/node_modules/nested": {
      peerDependencies: { peer: "1.0.0" },
    },
    "node_modules/nested": { version: "1.0.0" },
    "node_modules/shared": {},
    "node_modules/peer": {},
    "node_modules/lint-only": { dependencies: { "lint-helper": "1.0.0" } },
    "node_modules/lint-helper": {},
  };
  assert.deepEqual(Object.keys(starterLockPackages(packages, ["runtime"])), [
    "",
    "node_modules/runtime",
    "node_modules/runtime/node_modules/nested",
    "node_modules/shared",
    "node_modules/peer",
  ]);
});

test("the starter built from this repository's lock needs nothing from GitHub Packages", () => {
  const root = path.resolve(__dirname, "../../..");
  const manifest = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8"),
  ) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const lock = readPnpmLockAsNpmLock(path.join(root, "pnpm-lock.yaml"));
  assert.ok("@pamirascent/code-governance" in manifest.devDependencies);
  const graph = starterDependencyGraph(manifest, lock.packages);
  assert.equal("@pamirascent/code-governance" in graph.devDependencies, false);
  for (const name of [
    ...Object.keys(manifest.dependencies),
    "typescript",
    "@types/node",
  ]) {
    assert.ok(`node_modules/${name}` in graph.packages, name);
  }
  const fromGitHubPackages = Object.entries(graph.packages).filter(
    ([, entry]) =>
      (entry as { resolved?: string } | undefined)?.resolved?.startsWith(
        "https://npm.pkg.github.com/",
      ) === true,
  );
  assert.deepEqual(fromGitHubPackages, []);
});

test("the generated npm graph resolves every edge to its pinned version", () => {
  const { packages } = readPnpmLockAsNpmLock(
    path.resolve(__dirname, "../../../pnpm-lock.yaml"),
  );
  assert.deepEqual(
    Object.keys(packages).filter((key) =>
      key.endsWith("node_modules/@cucumber/gherkin"),
    ),
    ["node_modules/@cucumber/gherkin"],
  );
  for (const [location, value] of Object.entries(packages)) {
    const entry = value as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    for (const [name, version] of Object.entries({
      ...entry.dependencies,
      ...entry.optionalDependencies,
    })) {
      const nested = packages[`${location}/node_modules/${name}`];
      const dep = nested ?? packages[`node_modules/${name}`];
      assert.equal(
        (dep as { version: string }).version,
        version,
        `${location} needs ${name}`,
      );
    }
  }
});
