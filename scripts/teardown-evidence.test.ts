// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Owned worker evidence and cleanup guards; no customer case approval.
import { createHash } from "node:crypto";
import { errors } from "playwright-core";
import {
  classifyCleanupError,
  cleanupDiagnosticsSchema,
} from "../src/execution/cleanup-diagnostics";
import {
  withIsolatedReviewedPackage,
  assertOriginalReviewUnaffected,
} from "./isolated-reviewed-package";
import {
  executeOwnedLocalAdapterWithDiagnostics,
  ownedLocalResultJsonSchema,
} from "../src/adapter/v2";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  parseOwnedEvidence,
  readOwnedEvidence,
} from "../src/execution/owned-evidence";
import { settle } from "./fixtures/settle";

import { names, executionEnvironment } from "./fixtures/teardown";
const root = path.resolve(__dirname, "../../..");
test("partial, repeated, mismatched and oversized snapshots fail closed", () => {
  const valid = JSON.stringify({
    schemaVersion: 1,
    scenarioId: "local-demo-navigation",
    steps: names.map(() => "passed"),
  });
  assert.equal(parseOwnedEvidence(valid, "browser-flow"), undefined);
  for (const raw of [
    "",
    "{",
    valid + valid,
    valid.replace('"passed"', '"forged"'),
    valid.replace("schemaVersion", "unexpected"),
    JSON.stringify({
      schemaVersion: 1,
      scenarioId: "local-demo-navigation",
      steps: ["passed"],
    }),
    " ".repeat(1025) + valid,
  ]) {
    assert.equal(parseOwnedEvidence(raw, "local-demo-navigation"), undefined);
  }
});

test("snapshot shape accepts all six top-level key orders", () => {
  const entries: [string, unknown][] = [
    ["schemaVersion", 1],
    ["scenarioId", "local-demo-navigation"],
    ["steps", names.map(() => "passed")],
  ];
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    const raw = JSON.stringify(
      Object.fromEntries(order.map((index) => entries[index])),
    );
    assert.deepEqual(
      parseOwnedEvidence(raw, "local-demo-navigation")?.steps,
      names.map((name) => ({ name, status: "passed" })),
    );
  }
});

test("snapshot shape rejects non-objects, missing or extra keys and deceptive property names", () => {
  const entries: [string, unknown][] = [
    ["schemaVersion", 1],
    ["scenarioId", "local-demo-navigation"],
    ["steps", names.map(() => "passed")],
  ];
  const valid = Object.fromEntries(entries);
  const invalid: unknown[] = [
    null,
    false,
    true,
    1,
    "scenarioId,schemaVersion,steps",
    [],
    [valid],
    {},
    { ...valid, schemaVersion: "1" },
    { ...valid, schemaVersion: 2 },
    { ...valid, scenarioId: "browser-flow" },
    { ...valid, steps: { length: 5 } },
    { ...valid, steps: ["passed", "passed", null, "passed", "passed"] },
  ];
  for (let omitted = 0; omitted < entries.length; omitted++) {
    const remaining = entries.filter((_, index) => index !== omitted);
    invalid.push(Object.fromEntries(remaining));
    for (const key of [
      "",
      "extra",
      "__proto__",
      "constructor",
      "toString",
      "scenarioId,schemaVersion,steps",
      "schemaVersion\u0000",
      "SchemaVersion",
      "\uff53chemaVersion",
    ]) {
      // fromEntries preserves __proto__ as an own data key in the JSON input.
      invalid.push(Object.fromEntries([...remaining, [key, 1]]));
      invalid.push(Object.fromEntries([...entries, [key, 1]]));
    }
  }
  for (const value of invalid) {
    assert.equal(
      parseOwnedEvidence(JSON.stringify(value), "local-demo-navigation"),
      undefined,
    );
  }
});

test("snapshot reader rejects unsafe filesystem types and size before reading", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rr139-evidence-input-"));
  try {
    const file = path.join(directory, "evidence"),
      link = path.join(directory, "link"),
      fifo = path.join(directory, "fifo");
    writeFileSync(file, "x".repeat(1025));
    symlinkSync(file, link);
    assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
    // Bound any accidental FIFO blocking in a subprocess rather than the test runner.
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const assert=require("node:assert/strict");
      const {readOwnedEvidence}=require(${JSON.stringify(path.join(root, "dist/cucumber/src/execution/owned-evidence.js"))});
      for(const file of ${JSON.stringify([file, link, fifo, directory])}) assert.equal(readOwnedEvidence(file,"local-demo-navigation"),undefined);
    `,
      ],
      { timeout: 3000, stdio: "ignore" },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0);
    assert.equal(
      readOwnedEvidence(
        path.join(directory, "missing"),
        "local-demo-navigation",
      ),
      undefined,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("formatter refuses identity mismatch, incomplete results and retries; emits once", async () => {
  const { EventEmitter } = await import("node:events");
  const { default: OwnedEvidenceFormatter } =
    await import("../src/execution/owned-evidence-formatter");
  const base = {
    attempt: 0,
    willBeRetried: false,
    pickle: {
      uri: "fixtures/execution/reviewed-scenarios.feature",
      name: "A visitor opens account registration and returns to sign in",
      tags: [{ name: "@scenario-id=local-demo-navigation" }],
      steps: names.map((text, i) => ({ id: String(i), text })),
    },
    gherkinDocument: {
      feature: { name: "Execute reviewed synthetic scenarios" },
    },
    testCase: {
      testSteps: names.map((_, i) => ({
        id: String(i),
        pickleStepId: String(i),
      })),
    },
    stepResults: Object.fromEntries(
      names.map((_, i) => [
        String(i),
        { status: "PASSED", message: "SYNTHETIC_PRIVATE_CANARY" },
      ]),
    ),
  };
  const variants = [
    { ...base, willBeRetried: true },
    { ...base, attempt: 1 },
    { ...base, pickle: { ...base.pickle, uri: "unapproved" } },
    { ...base, pickle: { ...base.pickle, name: "SYNTHETIC_PRIVATE_CANARY" } },
    { ...base, pickle: { ...base.pickle, steps: base.pickle.steps.slice(1) } },
    { ...base, stepResults: {} },
  ];
  for (const attempt of [...variants, base]) {
    const events = new EventEmitter(),
      output: string[] = [];
    new OwnedEvidenceFormatter({
      parsedArgvOptions: {},
      eventBroadcaster: events,
      eventDataCollector: { getTestCaseAttempt: () => attempt },
      log: (line: string) => output.push(line),
    } as never);
    events.emit("envelope", {
      testCaseFinished: { testCaseStartedId: "synthetic" },
    });
    events.emit("envelope", {
      testCaseFinished: { testCaseStartedId: "synthetic" },
    });
    assert.equal(output.length, attempt === base ? 1 : 0);
    assert.equal(output.join("").includes("SYNTHETIC_PRIVATE_CANARY"), false);
  }
});

test("new source and runtime helpers are fingerprinted; changed artifacts reject stale review", async () => {
  await withIsolatedReviewedPackage(async (isolated) => {
    const { calculateReviewedImplementationRevision, loadReviewedScenarios } =
      (await import(
        path.join(isolated, "dist/cucumber/src/execution/reviewed-scenarios.js")
      )) as typeof import("../src/execution/reviewed-scenarios");
    await loadReviewedScenarios();
    const baseline = calculateReviewedImplementationRevision();
    for (const file of [
      "src/execution/owned-evidence.ts",
      "src/execution/guarded-route.ts",
      "src/execution/owned-evidence-formatter.ts",
      "dist/cucumber/src/execution/owned-evidence.js",
      "dist/cucumber/src/execution/guarded-route.js",
      "dist/cucumber/src/execution/owned-evidence-formatter.js",
    ]) {
      const full = path.join(isolated, file),
        original = readFileSync(full);
      try {
        writeFileSync(
          full,
          Buffer.concat([
            original,
            Buffer.from("\n// synthetic identity mutation\n"),
          ]),
        );
        assert.notEqual(calculateReviewedImplementationRevision(), baseline);
        await assert.rejects(loadReviewedScenarios(), /review is stale/);
        assertOriginalReviewUnaffected(file, isolated, original);
      } finally {
        writeFileSync(full, original);
      }
      assert.equal(calculateReviewedImplementationRevision(), baseline);
      await loadReviewedScenarios();
    }
  });
});

test("isolated package is removed even when a mutation assertion fails", async () => {
  let owned = "";
  await assert.rejects(
    withIsolatedReviewedPackage((isolated) =>
      settle(() => {
        owned = isolated;
        writeFileSync(
          path.join(isolated, "src/execution/owned-evidence.ts"),
          "synthetic mutation",
        );
        throw new Error("synthetic assertion failure");
      }),
    ),
    /synthetic assertion failure/,
  );
  assert.equal(existsSync(owned), false);
  const { loadReviewedScenarios } =
    await import("../src/execution/reviewed-scenarios");
  await loadReviewedScenarios();
});

test("cleanup diagnostic classifier never reads error values or trusts error names", () => {
  const phase = "context-close";
  assert.deepEqual(
    classifyCleanupError(phase, new errors.TimeoutError("PRIVATE_CANARY")),
    { phase, category: "playwright-timeout" },
  );
  const hostile = new Proxy(
    {},
    {
      get() {
        throw Error("PRIVATE_CANARY");
      },
      getPrototypeOf() {
        throw Error("PRIVATE_CANARY");
      },
    },
  );
  for (const error of [
    undefined,
    null,
    false,
    0,
    "PRIVATE_CANARY",
    { name: "TimeoutError", message: "PRIVATE_CANARY" },
    new Error("PRIVATE_CANARY"),
    hostile,
  ]) {
    assert.deepEqual(classifyCleanupError(phase, error), {
      phase,
      category: "unclassified",
    });
  }
});

test("cleanup diagnostic schema rejects values, extra keys, duplicates and unbounded arrays", () => {
  const entry = { phase: "context-close", category: "unclassified" };
  assert.equal(cleanupDiagnosticsSchema.safeParse([entry]).success, true);
  for (const value of [
    null,
    {},
    [null],
    [{ ...entry, phase: "PRIVATE_CANARY" }],
    [{ ...entry, category: "Error" }],
    [{ ...entry, message: "PRIVATE_CANARY" }],
    [entry, entry],
    [entry, entry, entry],
  ]) {
    assert.equal(cleanupDiagnosticsSchema.safeParse(value).success, false);
  }
});

test("actual cleanup hooks preserve sanitized throws and failure precedence with classified errors", () => {
  const directory = mkdtempSync(
    path.join(tmpdir(), "rr139-cleanup-diagnostic-"),
  );
  try {
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const Module = require("node:module");
      const original = Module._load;
      const {errors} = require("playwright-core");
      const callbacks = {};
      const timeout = new errors.TimeoutError("PRIVATE_CANARY");
      const browser = { close: async () => {throw timeout;} };
      const cucumber = Object.fromEntries(["Before", "BeforeAll", "After", "AfterAll"].map(name => [name, fn => callbacks[name] = fn]));
      Object.assign(cucumber, {World: class {}, setWorldConstructor() {}, setDefaultTimeout() {}});
      Module._load = function(name, ...args) {
        if(name === "@cucumber/cucumber") return cucumber;
        if(name === "@playwright/test") return {chromium: {connect: async () => browser}};
        return original.call(this, name, ...args);
      };
      try { require(${JSON.stringify(path.join(root, "dist/cucumber/features/execution/support/hooks.js"))}); }
      finally {Module._load = original;}
      (async () => {
        await callbacks.BeforeAll();
        await assert.rejects(callbacks.After.call({context: {close: async () => {throw timeout;}}}), error => error !== timeout && error.message === "Scenario context cleanup failed" && !error.stack.includes("PRIVATE_CANARY"));
        await assert.rejects(callbacks.AfterAll(), error => error !== timeout && error.message === "Execution resource cleanup failed" && !error.stack.includes("PRIVATE_CANARY"));
        const bytes = fs.readFileSync(process.env.WEB_EXECUTION_CLEANUP_PATH, "utf8");
        assert.equal(bytes.includes("PRIVATE_CANARY"), false);
        assert.deepEqual(JSON.parse(bytes), {status:"unknown", failures:["context-close","browser-close"], diagnostics:[{phase:"context-close",category:"playwright-timeout"},{phase:"browser-close",category:"playwright-timeout"}]});
        // A report write failure retains its existing precedence over cleanup failures.
        await assert.rejects(callbacks.AfterAll(), error => error.message === "Execution cleanup report could not be written");
      })().catch(() => {process.exitCode=1;});
    `,
      ],
      {
        cwd: root,
        timeout: 10000,
        encoding: "utf8",
        env: executionEnvironment(path.join(directory, "cleanup.json")),
      },
    );
    assert.equal(child.error, undefined);
    assert.equal(
      child.status,
      0,
      "hook identity and sanitized report assertions must pass",
    );
    assert.equal(child.stdout.includes("PRIVATE_CANARY"), false);
    assert.equal(child.stderr.includes("PRIVATE_CANARY"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("opt-in diagnostic invocations have isolated empty envelopes for rejected input", async () => {
  let admissions = 0;
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      executeOwnedLocalAdapterWithDiagnostics({}, {}, undefined, () => {
        admissions++;
        return Promise.resolve();
      }),
    ),
  );
  assert.equal(admissions, 0);
  for (const result of results) {
    assert.equal(result.result.accepted, false);
    assert.deepEqual(result.cleanupDiagnostics, []);
  }
  assert.notEqual(results[0].cleanupDiagnostics, results[1].cleanupDiagnostics);
  results[0].cleanupDiagnostics.push({
    attemptNumber: 1,
    scenarioId: "local-demo-navigation",
    phase: "context-close",
    category: "unclassified",
  });
  assert.deepEqual(results[1].cleanupDiagnostics, []);
});

test("v2 registration-navigation evidence retains its exact strict contract", () => {
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(ownedLocalResultJsonSchema))
      .digest("hex"),
    "31cffdcde85ed9279c2149f883cfaf5fd0ad5bb94c9e3698ec5e14cff09212e4",
  );
});
