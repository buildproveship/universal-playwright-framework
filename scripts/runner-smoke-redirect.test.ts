// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Drives the actual Chromium smoke profile against two owned origins and counts redirect destination requests.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runRunner } from "../src/runner/cli";
import { withLoopbackServer } from "./fixtures/loopback-server";

test("smoke allows the approved page but never contacts a redirect destination", async () => {
  let blockedHits = 0;
  let redirects = 0;
  const directory = mkdtempSync(join(tmpdir(), "smoke-origin-"));
  try {
    await withLoopbackServer(
      (_, response) => {
        blockedHits++;
        response.end("unexpected");
      },
      async (destination) => {
        await withLoopbackServer(
          (request, response) => {
            if (request.url === "/redirect") {
              redirects++;
              response.writeHead(302, { location: destination }).end();
              return;
            }
            response
              .writeHead(200, { "content-type": "text/html" })
              .end("<title>Smoke</title><body>Healthy</body>");
          },
          async (origin) => {
            const run = (url: string) =>
              runRunner({
                ...process.env,
                RR_BASE_URL: url,
                RR_RUN_ID: undefined,
                RR_OUT_DIR: directory,
                RR_SUITE: "smoke",
                RR_WORKERS: "1",
              });
            assert.equal(await run(origin), 0);
            assert.equal(await run(new URL("redirect", origin).href), 1);
            assert.ok(redirects > 0);
            assert.equal(blockedHits, 0);
          },
        );
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
