// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Shared loopback-server and reviewed-fixture helpers with synthetic inputs; it does not run a browser or customer journey.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  createOutlineFixtureFields,
  createValidationManifest,
} from "../fixtures/input-preparation/reviewed-fixtures";
import { createServer } from "node:http";
import {
  closeLoopbackServer,
  listenOnLoopback,
  withLoopbackServer,
} from "./fixtures/loopback-server";

test("owned loopback fixtures close on both successful and failing consumers", async () => {
  for (const fail of [false, true]) {
    let url = "";
    const failure = new Error("Owned fixture assertion failed");
    const run = withLoopbackServer(
      (_request, response) => response.end("owned"),
      async (target) => {
        url = target;
        assert.equal(await (await fetch(url)).text(), "owned");
        if (fail) throw failure;
      },
    );
    if (fail) await assert.rejects(run, (error) => error === failure);
    else await run;
    await assert.rejects(fetch(url));
  }
});

test("test servers start and stop only through the shared loopback helpers", () => {
  // Guard for RRDSCRUM-353: hand-written listen/close sequences leak sockets
  // because they skip server.closeAllConnections().
  const scriptsDir = join(__dirname, "..", "..", "..", "scripts");
  const files = [
    ...readdirSync(scriptsDir).map((name) => join(scriptsDir, name)),
    ...readdirSync(join(scriptsDir, "fixtures")).map((name) =>
      join(scriptsDir, "fixtures", name),
    ),
  ].filter(
    (file) => file.endsWith(".ts") && !file.endsWith("loopback-server.ts"),
  );
  assert.ok(files.length > 10);
  const offenders = files.filter((file) =>
    /\.listen\(\s*0\b/.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(offenders, []);
});

test("closing a loopback server ends connections a handler never finished", async () => {
  // Guard for the closeAllConnections() call: without it close() waits for the held request forever.
  const server = createServer(() => {
    // Deliberately never responds: models a held keep-alive request.
  });
  const url = await listenOnLoopback(server);
  const held = fetch(url).then(
    () => "completed",
    () => "dropped",
  );
  await new Promise<void>((resolve) => server.once("connection", resolve));
  const closing = closeLoopbackServer(server);
  let timer: NodeJS.Timeout | undefined;
  const closed = await Promise.race([
    closing.then(() => "closed"),
    new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        resolve("timed out");
      }, 5_000);
    }),
  ]);
  clearTimeout(timer);
  if (closed !== "closed") {
    // Bounded failure: drop the held socket so the process can exit, then report.
    server.closeAllConnections();
    await closing;
  }
  assert.equal(closed, "closed");
  assert.equal(await held, "dropped");
});

test("every script test file starts with its classification header", () => {
  const scriptsDir = join(__dirname, "..", "..", "..", "scripts");
  const files = readdirSync(scriptsDir).filter((name) =>
    name.endsWith(".test.ts"),
  );
  assert.ok(files.length > 10);
  const offenders = files.filter((name) => {
    const text = readFileSync(join(scriptsDir, name), "utf8");
    const head = /^(?:\/\/[^\n]*\n)+|^\/\*\*[\s\S]*?\*\//.exec(text)?.[0];
    return !(
      head &&
      /Test classification: (unit|component|contract|integration|e2e)\b/.test(
        head,
      ) &&
      head.includes("Review status: Not Reviewed") &&
      /Evidence: (synthetic|real)\b/.test(head) &&
      /Scope: \S/.test(head)
    );
  });
  assert.deepEqual(offenders, []);
});

test("reviewed test fixture factories return independent copies without broadening approval", () => {
  const manifest = createValidationManifest("review-a");
  const fields = createOutlineFixtureFields();
  assert.notEqual(manifest.steps, createValidationManifest("review-a").steps);
  assert.notEqual(
    fields["approved-outline/row-a"],
    createOutlineFixtureFields()["approved-outline/row-a"],
  );
  assert.equal(
    createValidationManifest("review-b").implementationRevision,
    "review-b",
  );
  assert.deepEqual(Object.keys(fields), [
    "approved-outline/row-a",
    "approved-outline/row-b",
  ]);
});
