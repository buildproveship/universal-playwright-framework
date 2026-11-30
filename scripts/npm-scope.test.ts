// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Fails when a tracked file still uses the old npm scope for a package name; history docs and changelogs are exempt, and email addresses are not package names.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// `git grep` (tracked files, exit 1 on no match) is the platform tool for this; no library needed.
const OLD_SCOPE = ["@release", "ready"].join("");

test("no tracked file uses the old npm scope outside history docs", () => {
  const { stdout, status } = spawnSync(
    "git",
    [
      "grep",
      "-lIE",
      "-e",
      `${OLD_SCOPE}[/:]`,
      "--",
      ".",
      ":(exclude,glob)**/CHANGELOG.md",
      ":!docs/history",
      ":!.claude",
    ],
    { encoding: "utf8" },
  );
  assert.equal(status, 1, `old npm scope found in:\n${stdout}`);
});

// The shared config package and its tools were renamed (RRDPLAT-136); the old names must not return.
const OLD_PACKAGE_NAMES = [
  ["@build", "proveship/config"].join(""),
  ["build", "proveship/config"].join(""),
  ["release", "ready-guardrails"].join(""),
  ["release", "ready-hooks"].join(""),
];

test("no tracked file names the old shared-config package or its old tool names", () => {
  const { stdout, status } = spawnSync(
    "git",
    [
      "grep",
      "-lIE",
      ...OLD_PACKAGE_NAMES.flatMap((name) => ["-e", name]),
      "--",
      ".",
      ":(exclude,glob)**/CHANGELOG.md",
      ":(exclude,glob)**/package-lock.json",
      ":!docs/history",
      ":!scripts/npm-scope.test.ts",
    ],
    { encoding: "utf8" },
  );
  assert.equal(
    status,
    1,
    `old shared-config package name found in:\n${stdout}`,
  );
});
