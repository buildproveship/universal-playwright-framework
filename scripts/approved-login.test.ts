// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises the login contract against owned local transport fixtures with synthetic credentials; no real customer login or external traffic is performed.
import { APPROVED_TARGET } from "./fixtures/runtime-entry-data";
import { fake } from "./fixtures/fake-playwright";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Browser,
  type BrowserContext,
  type Route,
  type WebSocketRoute,
} from "@playwright/test";
import type { RuntimeSecretProvider } from "../src/input-preparation";
import {
  RuntimeLoginFailure,
  RUNTIME_LOGIN_FAILURE_STAGES,
  RUNTIME_LOGIN_CLEANUP_STATUSES,
  RUNTIME_LOGIN_POLICY_REASONS,
  consumeRuntimeLoginInputs,
} from "../src/input-preparation/runtime-login";
import {
  verifyApprovedLogin,
  approvedLoginFailureReport,
} from "../src/customer-login/approved-login";
import {
  guardLoginRequests,
  withFreshLoginPage,
} from "../src/execution/runtime-login-browser";
import { settle } from "./fixtures/settle";
import {
  assertDisposed,
  assertFailure,
  canary,
  fixture,
  noop,
} from "./fixtures/approved-login-helpers";

test("failure reports allowlist both dimensions and never serialize arbitrary errors or causes", () => {
  for (const stage of RUNTIME_LOGIN_FAILURE_STAGES) {
    for (const status of RUNTIME_LOGIN_CLEANUP_STATUSES) {
      const error = new RuntimeLoginFailure(stage, status);
      Object.assign(error, {
        message: canary.password,
        cause: new Error(canary.username),
        request: canary,
      });
      assert.deepEqual(approvedLoginFailureReport(error), {
        status: "not-verified",
        failureStage: stage,
        failureClassification: "unknown",
        cleanupStatus: status,
        automaticRetryAttempted: false,
      });
    }
  }
  for (const value of [
    canary.password,
    new Error(canary.password, { cause: canary.username }),
    { failureStage: canary.username, cleanupStatus: canary.password },
    undefined,
  ]) {
    assert.deepEqual(approvedLoginFailureReport(value), {
      status: "not-verified",
      failureStage: "unclassified",
      failureClassification: "unknown",
      cleanupStatus: "unconfirmed",
      automaticRetryAttempted: false,
    });
    const error = new RuntimeLoginFailure(value, value);
    assertFailure(error, "unclassified", "unconfirmed");
    const poisoned = Object.assign(
      new RuntimeLoginFailure("navigation", "confirmed"),
      { failureStage: value, cleanupStatus: value },
    );
    assert.deepEqual(
      approvedLoginFailureReport(poisoned),
      approvedLoginFailureReport(undefined),
    );
  }
});

test("policy reason accepts only primitive allowlisted values and ignores poisoned accessors", () => {
  let invoked = 0;
  const poison = {
    toString() {
      invoked += 1;
      throw new Error(canary.password);
    },
    toJSON() {
      invoked += 1;
      return canary.password;
    },
  };
  for (const value of [
    canary.password,
    `http-redirect ${canary.username}`,
    "https://owned.invalid/private",
    ["off-origin"],
    poison,
    new String("websocket"),
    null,
    undefined,
  ]) {
    assertFailure(
      new RuntimeLoginFailure("request-policy", "confirmed", value),
      "request-policy",
      "confirmed",
    );
    const poisoned = Object.assign(
      new RuntimeLoginFailure("request-policy", "confirmed"),
      { policyReason: value, cause: new Error(canary.password) },
    );
    assertFailure(
      RuntimeLoginFailure.fromUnknown(poisoned),
      "request-policy",
      "confirmed",
    );
  }
  const accessor = new RuntimeLoginFailure(
    "request-policy",
    "confirmed",
    "off-origin",
  );
  for (const key of [
    "failureStage",
    "cleanupStatus",
    "policyReason",
    "failureClassification",
  ]) {
    Object.defineProperty(accessor, key, {
      get() {
        invoked += 1;
        throw new Error(canary.password);
      },
    });
  }
  assert.deepEqual(
    approvedLoginFailureReport(accessor),
    approvedLoginFailureReport(undefined),
  );
  const proxy = new Proxy(accessor, {
    getOwnPropertyDescriptor() {
      throw new Error(canary.password);
    },
  });
  assert.deepEqual(
    approvedLoginFailureReport(proxy),
    approvedLoginFailureReport(undefined),
  );
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.deepEqual(
    approvedLoginFailureReport(revoked.proxy),
    approvedLoginFailureReport(undefined),
  );
  assert.equal(invoked, 0);
});

for (const reason of RUNTIME_LOGIN_POLICY_REASONS) {
  test(`offline ${reason} propagates through guard, cleanup and input disposal without raw data`, async () => {
    const { descriptor, request, provider } = fixture();
    let handleRequest!: (route: Route) => Promise<void>;
    let handleSocket!: (socket: WebSocketRoute) => void;
    let fetched = 0;
    let aborted = 0;
    let disposed = 0;
    let socketClosed = 0;
    const context = fake<BrowserContext>({
      route: (_pattern: string, handler: typeof handleRequest) => {
        handleRequest = handler;
        return Promise.resolve();
      },
      routeWebSocket: (_pattern: string, handler: typeof handleSocket) => {
        handleSocket = handler;
        return Promise.resolve();
      },
    });
    const login = "http://127.0.0.1:1/";
    const assertAllowed = await guardLoginRequests(
      context,
      new URL(login).origin,
      login,
    );
    const route = fake<Route>({
      request: () => ({
        url: () =>
          reason === "off-origin"
            ? `http://127.0.0.1:2/${canary.password}`
            : reason === "document-destination"
              ? `${login}${canary.password}`
              : login,
        isNavigationRequest: () => true,
      }),
      abort: () => {
        aborted += 1;
        return Promise.resolve();
      },
      fetch: (options: unknown) =>
        settle(() => {
          fetched += 1;
          assert.deepEqual(options, { maxRedirects: 0 });
          if (reason === "transport-error")
            throw new Error(canary.password, { cause: canary.username });
          return {
            status: () => 302,
            dispose: () => {
              disposed += 1;
              return Promise.resolve();
            },
          };
        }),
      fulfill: () =>
        settle(() => assert.fail("Blocked response must not be fulfilled")),
    });
    if (reason === "websocket")
      handleSocket(
        fake<WebSocketRoute>({
          close: () => {
            socketClosed += 1;
          },
        }),
      );
    else await handleRequest(route);
    assert.equal(
      fetched,
      ["http-redirect", "transport-error"].includes(reason) ? 1 : 0,
    );
    assert.equal(disposed, reason === "http-redirect" ? 1 : 0);
    assert.equal(aborted, reason === "websocket" ? 0 : 1);
    assert.equal(socketClosed, reason === "websocket" ? 1 : 0);
    // A later failure must not replace the first category.
    await handleRequest(
      fake<Route>({
        ...route,
        fetch: () => Promise.reject(new Error(canary.password)),
        request: () => ({ url: () => login, isNavigationRequest: () => false }),
      }),
    );
    let closes = 0;
    let launches = 0;
    await assert.rejects(
      consumeRuntimeLoginInputs(
        descriptor,
        request,
        {
          resolve: provider.resolve.bind(provider),
          dispose: () => {
            provider.dispose();
            throw new Error(canary.password);
          },
        },
        async () =>
          withFreshLoginPage(
            (_page, setStage) =>
              settle(() => {
                setStage("request-policy");
                assertAllowed();
              }),
            {
              launchBrowser: () => {
                launches += 1;
                return Promise.resolve(
                  fake<Browser>({
                    close: () => {
                      closes += 1;
                      return Promise.resolve();
                    },
                    newContext: () =>
                      Promise.resolve({
                        setOffline: () => Promise.resolve(),
                        close: () => {
                          closes += 1;
                          return Promise.resolve();
                        },
                        newPage: () =>
                          Promise.resolve({
                            setDefaultTimeout: noop,
                            setDefaultNavigationTimeout: noop,
                          }),
                      }),
                  }),
                );
              },
            },
          ),
      ),
      (error) => assertFailure(error, "request-policy", "confirmed", reason),
    );
    assert.equal(launches, 1);
    assert.equal(closes, 2);
    await assertDisposed(provider, request);
  });
}

test("shared boundary reconstructs only safe metadata and disposes even when disposal throws", async () => {
  const { descriptor, request, provider } = fixture();
  let disposals = 0;
  const poisoned = Object.assign(
    new RuntimeLoginFailure("navigation", "confirmed"),
    {
      message: canary.password,
      cause: new Error(canary.username),
      request: canary,
    },
  );
  const wrapped: RuntimeSecretProvider = {
    resolve: provider.resolve.bind(provider),
    dispose: () => {
      disposals += 1;
      provider.dispose();
      throw new Error(canary.password);
    },
  };
  await assert.rejects(
    consumeRuntimeLoginInputs(descriptor, request, wrapped, () =>
      Promise.reject(poisoned),
    ),
    (error) => assertFailure(error, "navigation", "confirmed"),
  );
  assert.equal(disposals, 1);
  await assertDisposed(provider, request);
});

test("provider disposal failure after consumer completion cannot produce a receipt", async () => {
  const { descriptor, request, provider } = fixture();
  let disposals = 0;
  await assert.rejects(
    consumeRuntimeLoginInputs(
      descriptor,
      request,
      {
        resolve: provider.resolve.bind(provider),
        dispose: () => {
          disposals += 1;
          provider.dispose();
          throw new Error(canary.password);
        },
      },
      () => Promise.resolve(),
    ),
    (error) => assertFailure(error, "input-disposal", "unconfirmed"),
  );
  assert.equal(disposals, 1);
  await assertDisposed(provider, request);
});

test("interrupted pending launcher cannot report not-acquired or confirmed cleanup", async () => {
  const { descriptor, request, provider } = fixture();
  const controller = new AbortController();
  let launches = 0;
  await assert.rejects(
    verifyApprovedLogin(APPROVED_TARGET, descriptor, request, provider, {
      signal: controller.signal,
      launchBrowser: async () => {
        launches += 1;
        controller.abort();
        return new Promise<Browser>(() => undefined);
      },
    }),
    (error) => assertFailure(error, "browser-startup", "unconfirmed"),
  );
  assert.equal(launches, 1);
  await assertDisposed(provider, request);
});

test("a target that is not one exact page URL and brand text is refused before any input is used", async () => {
  for (const target of [
    { url: "not a url", brandText: "Sample Shop" },
    { url: "ftp://owned-login.example.test/", brandText: "Sample Shop" },
    {
      url: "https://user:pass@owned-login.example.test/",
      brandText: "Sample Shop",
    },
    { url: "https://owned-login.example.test", brandText: "Sample Shop" },
    { url: APPROVED_TARGET.url, brandText: " " },
    { url: APPROVED_TARGET.url, brandText: "x".repeat(201) },
    { url: "https://other-login.example.test/", brandText: "Sample Shop" },
  ]) {
    const { descriptor, request, provider } = fixture();
    let launches = 0;
    await assert.rejects(
      verifyApprovedLogin(target, descriptor, request, provider, {
        launchBrowser: () => {
          launches += 1;
          return Promise.reject(new Error("must not launch"));
        },
      }),
      (error) =>
        error instanceof RuntimeLoginFailure &&
        error.cleanupStatus === "not-acquired",
    );
    assert.equal(launches, 0);
    await assertDisposed(provider, request);
  }
});
