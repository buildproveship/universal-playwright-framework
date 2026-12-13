// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Owned worker evidence and cleanup guards; no customer case approval.
import { runtimePackagePath } from "../src/execution/reviewed-scenarios";
import childProcess, { type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright-core";
import {
  executeOwnedLocalAdapter,
  executeOwnedLocalAdapterWithDiagnostics,
  validateOwnedLocalDiagnosticEnvelope,
  validateOwnedLocalEvidence,
} from "../src/adapter/v2";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, mock } from "node:test";
import { parseOwnedEvidence } from "../src/execution/owned-evidence";
import { requestFor } from "./fixtures/owned-local-request";
import { settle } from "./fixtures/settle";

import { names, executionEnvironment } from "./fixtures/teardown";
const root = path.resolve(__dirname, "../../..");
const formatter = path.join(
  root,
  "dist/cucumber/src/execution/owned-evidence-formatter.js",
);
function configureFixture(directory: string, mode: string) {
  const support = path.join(directory, "steps.cjs");
  writeFileSync(
    support,
    `
      const {Given} = require(${JSON.stringify(require.resolve("@cucumber/cucumber"))});
      const names = ${JSON.stringify(names)};
      names.forEach((name, index) => Given(name, function () {
        if (${JSON.stringify(mode)} === "interrupted" && index === 2) process.exit(23);
        if (${JSON.stringify(mode)} === "business-failure" && index === 2) throw Error("SYNTHETIC_PRIVATE_CANARY");
      }));
      const fs = require("node:fs");
      const originalWrite = fs.writeFileSync;
      fs.writeFileSync = function (file, data, ...args) {
        if (file === process.env.WEB_EXECUTION_CLEANUP_PATH && ["malformed-diagnostic", "mismatched-diagnostic"].includes(${JSON.stringify(mode)})) {
          const report = JSON.parse(data);
          report.diagnostics = ${JSON.stringify(mode)} === "malformed-diagnostic" ? [{phase:"context-close",category:"PRIVATE_CANARY"}] : [{phase:"browser-close",category:"unclassified"}];
          data = JSON.stringify(report);
        }
        return originalWrite.call(this, file, data, ...args);
      };
      const Module = require("node:module");
      const originalLoad = Module._load;
      const browser = {
        newContext: async () => ({
          routeWebSocket: async () => {}, addInitScript: async () => {}, route: async () => {},
          newPage: async () => ({ setDefaultTimeout() {}, setDefaultNavigationTimeout() {} }),
          close: async () => { if (${JSON.stringify(mode)} !== "successful-cleanup") throw Error("SYNTHETIC_PRIVATE_CANARY"); },
        }),
        close: async () => {},
      };
      try {
        Module._load = function (name, ...args) {
          if(name === "@playwright/test") return {chromium: {connect: async () => browser}};
          return originalLoad.call(this, name, ...args);
        };
        require(${JSON.stringify(path.join(root, "dist/cucumber/features/execution/support/hooks.js"))});
      } finally { Module._load = originalLoad; }
    `,
  );
  const feature =
    mode === "unavailable-business"
      ? path.join(directory, "unreviewed.feature")
      : "fixtures/execution/reviewed-scenarios.feature";
  if (mode === "unavailable-business")
    writeFileSync(
      feature,
      readFileSync(
        path.join(root, "fixtures/execution/reviewed-scenarios.feature"),
      ),
    );
  const config = path.join(directory, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      default: {
        paths: [feature],
        require: [support],
        tags: "@scenario-id=local-demo-navigation",
      },
    }),
  );
  return config;
}
function runFixture(mode: string) {
  const directory = mkdtempSync(
    path.join(tmpdir(), "rr139-teardown-evidence-"),
  );
  const snapshot = path.join(directory, "safe.json");
  const report = path.join(directory, "cucumber.json");
  const marker = path.join(directory, "cleanup.json");
  try {
    const config = configureFixture(directory, mode);
    // Keep this fixture usable against the parent tree for a real red baseline.
    const formats = existsSync(formatter)
      ? ["--format", `${formatter}:${snapshot}`]
      : [];
    const child = spawnSync(
      process.execPath,
      [
        path.join(
          path.dirname(runtimePackagePath("@cucumber/cucumber")),
          "bin/cucumber.js",
        ),
        "--config",
        path.relative(root, config),
        "--format",
        `json:${report}`,
        ...formats,
      ],
      {
        cwd: root,
        timeout: 10000,
        stdio: "ignore",
        env: executionEnvironment(marker),
      },
    );
    assert.equal(child.error, undefined);

    if (mode !== "interrupted")
      assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), {
        status: "unknown",
        failures: ["context-close"],
        diagnostics: [{ phase: "context-close", category: "unclassified" }],
      });
    assert.equal(
      child.status,
      mode === "interrupted" ? 23 : 1,
      "original worker failure is preserved",
    );
    if (mode === "interrupted") {
      assert.throws(
        () => JSON.parse(readFileSync(report, "utf8")),
        "Worker interruption before completion prevents normal JSON finalization",
      );
    } else {
      // Cucumber 13 finalizes cucumber.json even on AfterAll throw; safe.json remains the canary-free evidence snapshot.
      const parsedReport: unknown = JSON.parse(readFileSync(report, "utf8"));
      assert.ok(Array.isArray(parsedReport));
    }
    return existsSync(snapshot) ? readFileSync(snapshot, "utf8") : "";
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("completed business evidence survives a failing After and AfterAll without raw errors", () => {
  const raw = runFixture("cleanup-failure");
  const snapshot: unknown = JSON.parse(raw);
  assert.ok(
    typeof snapshot === "object" && snapshot !== null && "steps" in snapshot,
  );
  assert.deepEqual(
    snapshot.steps,
    names.map(() => "passed"),
  );
  assert.equal(raw.includes("SYNTHETIC_PRIVATE_CANARY"), false);
  assert.ok(Buffer.byteLength(raw) <= 1024);
});

test("failed business steps remain failed while later steps stay skipped", () => {
  const raw = runFixture("business-failure");
  assert.deepEqual(
    parseOwnedEvidence(raw, "local-demo-navigation")?.steps.map(
      (step) => step.status,
    ),
    ["passed", "passed", "failed", "skipped", "skipped"],
  );
  assert.equal(raw.includes("SYNTHETIC_PRIVATE_CANARY"), false);
});

test("interruption before testCaseFinished supplies no completed-case evidence", () => {
  assert.equal(
    parseOwnedEvidence(runFixture("interrupted"), "local-demo-navigation"),
    undefined,
  );
});

for (const { diagnosticsEnabled, mode } of [
  { diagnosticsEnabled: false, mode: "cleanup-failure" },
  ...[
    "cleanup-failure",
    "concurrent-cleanup-failure",
    "successful-cleanup",
    "malformed-diagnostic",
    "mismatched-diagnostic",
    "unavailable-business",
  ].map((mode) => ({ diagnosticsEnabled: true, mode })),
]) {
  test(`v2 runner retains completed steps and operational failure through actual hooks (${mode}, diagnostics=${String(diagnosticsEnabled)})`, async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "rr139-runner-evidence-"),
    );
    const config = configureFixture(directory, mode);
    const originalSpawn = childProcess.spawn;
    // Owned inert child stands in for the browser process; no browser is launched.
    const browserChildren: {
      child: ReturnType<typeof originalSpawn>;
      exited: Promise<unknown>;
    }[] = [];
    const launch = mock.method(chromium, "launchServer", () =>
      settle(() => {
        const child = originalSpawn(
          process.execPath,
          ["-e", "setInterval(()=>{},1000)"],
          { stdio: "ignore" },
        );
        const exited = once(child, "exit");
        browserChildren.push({ child, exited });
        return {
          process: () => child,
          wsEndpoint: () => "ws://127.0.0.1:3003",
          close: async () => {
            child.kill();
            await exited;
          },
          kill: async () => {
            child.kill("SIGKILL");
            await exited;
          },
        } as never;
      }),
    );
    const worker = mock.method(
      childProcess,
      "spawn",
      (command: string, args: readonly string[], options: SpawnOptions) => {
        const argv = [...args];
        const index = argv.indexOf("--config");
        assert.ok(index > 0, "only the Cucumber worker is substituted");
        argv[index + 1] = path.relative(root, config);
        return originalSpawn(command, argv, options);
      },
    );
    try {
      const request = await requestFor();
      let admissions = 0;
      const execution = diagnosticsEnabled
        ? executeOwnedLocalAdapterWithDiagnostics
        : executeOwnedLocalAdapter;
      const invocationCount = mode === "concurrent-cleanup-failure" ? 2 : 1;
      const settlements = await Promise.allSettled(
        Array.from({ length: invocationCount }, () =>
          execution(
            request,
            {
              version: 2,
              authorization: "owned-local",
              callerId: "synthetic-owner",
              request,
              approval: { active: true, expiresAt: Date.now() + 60000 },
            },
            undefined,
            () => {
              admissions++;
              return Promise.resolve();
            },
          ),
        ),
      );
      // Both invocations must settle before shared mocks or fixtures are restored.
      const outcomes = settlements.map((settlement) => {
        if (settlement.status === "rejected") throw settlement.reason;
        return settlement.value;
      });
      for (const outcome of outcomes) {
        const result =
          "diagnosticsVersion" in outcome ? outcome.result : outcome;
        if ("diagnosticsVersion" in outcome) {
          assert.equal(
            validateOwnedLocalDiagnosticEnvelope(request, outcome),
            true,
          );
          assert.deepEqual(
            outcome.cleanupDiagnostics,
            mode.endsWith("cleanup-failure")
              ? [
                  {
                    attemptNumber: 1,
                    scenarioId: "local-demo-navigation",
                    phase: "context-close",
                    category: "unclassified",
                  },
                ]
              : [],
          );
          const entry = {
            attemptNumber: 1,
            scenarioId: "local-demo-navigation",
            phase: "context-close",
            category: "unclassified",
          };
          for (const cleanupDiagnostics of [
            [{ ...entry, category: "PRIVATE_CANARY" }],
            [{ ...entry, message: "PRIVATE_CANARY" }],
            [entry, entry],
            [{ ...entry, phase: "browser-close" }],
            [{ ...entry, attemptNumber: 2 }],
          ]) {
            assert.equal(
              validateOwnedLocalDiagnosticEnvelope(request, {
                ...outcome,
                cleanupDiagnostics,
              }),
              false,
            );
          }
          assert.equal(
            validateOwnedLocalDiagnosticEnvelope(request, {
              ...outcome,
              diagnosticsVersion: 2,
            }),
            false,
          );
          assert.equal(
            JSON.stringify(outcome).includes("SYNTHETIC_PRIVATE_CANARY"),
            false,
          );
        }
        assert.equal(
          JSON.stringify(result).includes("cleanupDiagnostics"),
          false,
        );
        assert.equal(admissions, invocationCount);
        assert.equal(launch.mock.callCount(), invocationCount);
        assert.equal(worker.mock.callCount(), invocationCount);
        assert.equal(result.accepted, true);
        assert.equal(validateOwnedLocalEvidence(request, result), true);
        assert.equal(
          result.report.status,
          mode === "successful-cleanup" ? "passed" : "incomplete",
        );
        assert.equal(
          result.report.scenarios[0].status,
          mode === "successful-cleanup" ? "passed" : "incomplete",
        );
        assert.equal(
          result.report.scenarios[0].evidenceStatus,
          mode === "unavailable-business" ? "unavailable" : "available",
        );
        assert.equal(
          result.report.scenarios[0].executionState,
          mode === "unavailable-business" ? "unknown" : "executed",
        );
        assert.deepEqual(
          result.report.scenarios[0].steps.map((step) => step.status),
          mode === "unavailable-business" ? [] : names.map(() => "passed"),
        );
        assert.deepEqual(
          result.lifecycle.attempts[0].scenarios[0].cleanupFailures,
          mode === "successful-cleanup"
            ? []
            : [
                mode === "malformed-diagnostic" ||
                mode === "mismatched-diagnostic"
                  ? "cleanup-evidence-missing"
                  : "context-close",
              ],
        );
        assert.equal(
          result.lifecycle.attempts[0].scenarios[0].workerStopped,
          true,
        );
        // Existing engine behavior: process termination confirms resource cleanup,
        // while the earlier context-close failure and incomplete outcome stay visible.
        assert.equal(result.lifecycle.resourceCleanup.status, "confirmed");
        assert.equal(
          result.lifecycle.resourceCleanup.browserProcessStopped,
          true,
        );
        assert.equal(
          JSON.stringify(result).includes("SYNTHETIC_PRIVATE_CANARY"),
          false,
        );
      }
      if (
        outcomes.length === 2 &&
        "diagnosticsVersion" in outcomes[0] &&
        "diagnosticsVersion" in outcomes[1]
      ) {
        assert.notEqual(
          outcomes[0].cleanupDiagnostics,
          outcomes[1].cleanupDiagnostics,
        );
        outcomes[0].cleanupDiagnostics.length = 0;
        assert.equal(outcomes[1].cleanupDiagnostics.length, 1);
      }
    } finally {
      worker.mock.restore();
      launch.mock.restore();
      for (const { child, exited } of browserChildren) {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await exited;
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
