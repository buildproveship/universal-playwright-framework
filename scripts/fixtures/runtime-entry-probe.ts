// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Cold-process probe for the public runtime-login entry: no browser loading while inputs are consumed, guards and root identity; it does not sign in to any site.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import Module, { createRequire } from "node:module";
import type * as RuntimeEntry from "../../src/runtime-login/v1";

const publicRequire = createRequire(__filename);
const [mode] = parseArgs({ allowPositionals: true }).positionals;

// Each probe starts a cold Node process. No browser modules are preloaded by tests.
const loader = Module as typeof Module & {
  _load: (
    this: unknown,
    request: string,
    parent: unknown,
    isMain: boolean,
  ) => unknown;
};
const originalLoad = loader._load;
let browserLoads = 0;
let browserAllowed = false;
loader._load = function (request, parent, isMain) {
  if (
    /(?:^|[/\\])(?:@playwright|playwright|playwright-core)(?:[/\\]|$)/.test(
      request,
    )
  ) {
    browserLoads += 1;
    assert.ok(
      browserAllowed,
      `Browser dependency loaded before consumption: ${request}`,
    );
  }
  return originalLoad.call(this, request, parent, isMain);
};
const api = publicRequire(
  "@buildproveship/playwright-framework/runtime-login/v1",
) as typeof RuntimeEntry;
// Type-only imports above disappear; the fixture has no browser dependency.
const { runtimeEntryFixture } = publicRequire(
  "./runtime-entry-data",
) as typeof import("./runtime-entry-data");
const { descriptor, request } = runtimeEntryFixture();
const values = {
  username: "OWNED_ENTRY_USER",
  password: "OWNED_ENTRY_PASSWORD",
};

function noBrowserGraph(): void {
  assert.equal(browserLoads, 0);
  assert.ok(
    !Object.keys(require.cache).some((file) =>
      /node_modules[/\\](?:@playwright|playwright|playwright-core)[/\\]/.test(
        file,
      ),
    ),
  );
}

async function main(): Promise<void> {
  noBrowserGraph();
  if (mode === "pending") {
    let rejectProvider: ((reason: unknown) => void) | undefined;
    let disposed = 0;
    let consumed = 0;
    const provider: RuntimeEntry.RuntimeSecretProvider = {
      resolve: async () =>
        new Promise<string>((_resolve, reject) => {
          rejectProvider = reject;
          process.send?.({ stage: "pending", browserLoads });
        }),
      dispose() {
        disposed += 1;
      },
    };
    process.once("message", (message) => {
      assert.equal(message, "cancel");
      noBrowserGraph();
      rejectProvider?.(new api.RuntimeLoginError("runtime-input-unavailable"));
    });
    await assert.rejects(
      api.consumeRuntimeLoginInputs(descriptor, request, provider, () => {
        consumed += 1;
        return Promise.resolve();
      }),
      (error) =>
        error instanceof api.RuntimeLoginError &&
        error.code === "runtime-input-unavailable",
    );
    assert.equal(disposed, 1);
    assert.equal(consumed, 0);
    noBrowserGraph();
  } else if (mode === "guards") {
    let consumed = false;
    await assert.rejects(
      api.withOperatorLoginInputs(descriptor, request, () => {
        consumed = true;
        return Promise.resolve();
      }),
      (error) =>
        error instanceof api.RuntimeLoginError &&
        error.code === "runtime-input-unavailable",
    );
    const provider = new api.InMemoryRuntimeSecretProvider(request, values);
    await assert.rejects(
      api.consumeRuntimeLoginInputs(
        descriptor,
        { ...request, expiresAt: Date.now() - 1 },
        provider,
        () => {
          consumed = true;
          return Promise.resolve();
        },
      ),
      (error) => error instanceof api.RuntimeLoginError,
    );
    assert.equal(consumed, false);
    noBrowserGraph();
  } else if (mode === "root") {
    browserAllowed = true;
    const root = publicRequire(
      "@buildproveship/playwright-framework",
    ) as Record<string, unknown>;
    for (const [name, value] of Object.entries(api))
      assert.equal(root[name], value, `${name} identity changed`);
    const error = new api.RuntimeLoginFailure(
      "navigation",
      "confirmed",
      undefined,
      "navigation",
    );
    assert.ok(
      error instanceof
        (root.RuntimeLoginFailure as typeof api.RuntimeLoginFailure),
    );
    const normalized = (
      root.RuntimeLoginFailure as typeof api.RuntimeLoginFailure
    ).fromUnknown(error);
    assert.ok(normalized instanceof api.RuntimeLoginFailure);
    assert.equal(normalized.failureStage, error.failureStage);
    assert.equal(normalized.cleanupStatus, error.cleanupStatus);
  } else {
    throw new Error("Unknown probe mode");
  }
  loader._load = originalLoad;
  process.send?.({ stage: "completed", mode, browserLoads });
  process.stdout.write(JSON.stringify({ mode, browserLoads }) + "\n");
  if (process.connected) process.disconnect();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
