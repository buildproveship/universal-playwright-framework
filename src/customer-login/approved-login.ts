import type {
  PreparedInputDescriptor,
  RuntimeSecretProvider,
} from "../input-preparation";
import {
  consumeRuntimeLoginInputs,
  RuntimeLoginError,
  RuntimeLoginFailure,
  type RuntimeLoginAccount,
  type RuntimeLoginRequest,
  type RuntimeLoginResult,
  type RuntimeLoginFailureReport,
} from "../input-preparation/runtime-login";
import { withOperatorLoginInputs } from "../input-preparation/operator-prompt";
import { untrusted } from "../validation/untrusted";
import {
  withFreshLoginPage,
  guardLoginRequests,
  type RuntimeLoginBrowserOptions,
} from "../execution/runtime-login-browser";

import {
  APPROVED_AUTHENTICATION_ONLY_POLICY,
  createAuthenticationOnlyPolicy,
  assertSignInMode,
  assertNoAdditionalInteraction,
  type AuthenticationOnlyBinding,
} from "./authentication-only";

/** The one approved sign-in page: supplied by the caller's reviewed configuration, never by this package. */
export interface ApprovedLoginTarget {
  /** Exact URL of the sign-in page; the page must stay on it after sign-in. */
  readonly url: string;
  /** Exact text of the page's `#brandLogo` element after sign-in. */
  readonly brandText: string;
}

export interface ApprovedLoginOptions extends RuntimeLoginBrowserOptions {
  /** Trusted reviewed composition only. Does not authorize a run or transmission. */
  readonly authenticationOnlyPolicy?: AuthenticationOnlyBinding;
}
export interface ApprovedLoginResult extends RuntimeLoginResult {
  readonly authenticationOnly?: ReturnType<
    ReturnType<typeof createAuthenticationOnlyPolicy>["snapshot"]
  > & { readonly cleanupStatus: "confirmed" };
}

function validatePolicy(options: ApprovedLoginOptions): ApprovedLoginOptions {
  // Untyped JavaScript callers can pass any binding, so its fields are compared as unknown values.
  const binding:
    { readonly id?: unknown; readonly revision?: unknown } | undefined =
    options.authenticationOnlyPolicy;
  if (
    binding !== undefined &&
    (binding.id !== APPROVED_AUTHENTICATION_ONLY_POLICY.id ||
      binding.revision !== APPROVED_AUTHENTICATION_ONLY_POLICY.revision)
  ) {
    throw new RuntimeLoginError("runtime-scope-mismatch");
  }
  return {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    launchBrowser: options.launchBrowser,
    ...(binding
      ? { authenticationOnlyPolicy: APPROVED_AUTHENTICATION_ONLY_POLICY }
      : {}),
  };
}

function checkedTarget(value: ApprovedLoginTarget): ApprovedLoginTarget {
  // Untyped JavaScript callers can pass anything, so every field is checked before it is used.
  const target = untrusted(value);
  const url = target?.url;
  const brandText = target?.brandText;
  if (
    typeof url !== "string" ||
    typeof brandText !== "string" ||
    brandText.trim() === "" ||
    brandText.length > 200
  )
    throw new RuntimeLoginError("runtime-scope-mismatch");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RuntimeLoginError("runtime-scope-mismatch");
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.href !== url ||
    parsed.username !== "" ||
    parsed.password !== ""
  )
    throw new RuntimeLoginError("runtime-scope-mismatch");
  return Object.freeze({ url, brandText });
}

export async function verifyApprovedLogin(
  target: ApprovedLoginTarget,
  descriptor: PreparedInputDescriptor,
  request: RuntimeLoginRequest,
  provider: RuntimeSecretProvider,
  options: ApprovedLoginOptions = {},
): Promise<ApprovedLoginResult> {
  return withSafeFailure(async () => {
    let selected: ApprovedLoginOptions;
    let approved: ApprovedLoginTarget;
    try {
      approved = checkedTarget(target);
      selected = validatePolicy(options);
    } catch (error) {
      provider.dispose?.();
      throw error;
    }
    let evidence: ApprovedLoginResult["authenticationOnly"];
    const result = await consumeRuntimeLoginInputs(
      descriptor,
      request,
      provider,
      loginConsumer(approved, descriptor, request, selected, (value) => {
        evidence = value;
      }),
    );
    return { ...result, ...(evidence ? { authenticationOnly: evidence } : {}) };
  });
}

export async function promptAndVerifyApprovedLogin(
  target: ApprovedLoginTarget,
  descriptor: PreparedInputDescriptor,
  request: RuntimeLoginRequest,
  options: ApprovedLoginOptions = {},
): Promise<ApprovedLoginResult> {
  return withSafeFailure(async () => {
    const approved = checkedTarget(target);
    const selected = validatePolicy(options);
    let evidence: ApprovedLoginResult["authenticationOnly"];
    validateTarget(approved, descriptor, request);
    const result = await withOperatorLoginInputs(
      descriptor,
      request,
      loginConsumer(approved, descriptor, request, selected, (value) => {
        evidence = value;
      }),
      { signal: selected.signal },
    );
    return { ...result, ...(evidence ? { authenticationOnly: evidence } : {}) };
  });
}

async function withSafeFailure(
  run: () => Promise<ApprovedLoginResult>,
): Promise<ApprovedLoginResult> {
  try {
    return await run();
  } catch (error) {
    throw (
      RuntimeLoginFailure.fromUnknown(error) ??
      new RuntimeLoginFailure(
        "input-validation",
        "not-acquired",
        undefined,
        "input",
      )
    );
  }
}

export function approvedLoginFailureReport(
  error: unknown,
): RuntimeLoginFailureReport {
  const safe =
    RuntimeLoginFailure.fromUnknown(error) ??
    new RuntimeLoginFailure("unclassified", "unconfirmed");
  return {
    status: "not-verified" as const,
    failureStage: safe.failureStage,
    failureClassification: safe.failureClassification,
    cleanupStatus: safe.cleanupStatus,
    ...(safe.policyReason ? { policyReason: safe.policyReason } : {}),
    automaticRetryAttempted: false as const,
  };
}

function validateTarget(
  target: ApprovedLoginTarget,
  trustedDescriptor: PreparedInputDescriptor,
  trustedRequest: RuntimeLoginRequest,
): void {
  // Untyped JavaScript callers can pass anything, so every level is checked before it is read.
  const descriptor = untrusted(trustedDescriptor);
  const request = untrusted(trustedRequest);
  if (
    descriptor?.environment?.initialTargetUrl !== target.url ||
    request?.scope?.environment?.approvedOrigin !== new URL(target.url).origin
  ) {
    throw new RuntimeLoginError("runtime-scope-mismatch");
  }
}

function loginConsumer(
  target: ApprovedLoginTarget,
  descriptor: PreparedInputDescriptor,
  request: RuntimeLoginRequest,
  options: ApprovedLoginOptions,
  record: (
    evidence: NonNullable<ApprovedLoginResult["authenticationOnly"]>,
  ) => void,
): (account: RuntimeLoginAccount) => Promise<void> {
  return async (account) => {
    validateTarget(target, descriptor, request);
    let policy: ReturnType<typeof createAuthenticationOnlyPolicy> | undefined;
    await withFreshLoginPage(
      async (page, setStage) => {
        const { expect } = await import("@playwright/test");
        setStage("navigation");
        policy = options.authenticationOnlyPolicy
          ? createAuthenticationOnlyPolicy(page, target.url)
          : undefined;
        const assertRequestsAllowed = await guardLoginRequests(
          page.context(),
          request.scope.environment.approvedOrigin,
          target.url,
          policy,
        );
        await page.goto(target.url);
        await expect(page).toHaveURL(target.url);
        setStage("form-visible");
        const overlay = page.locator("#overlay");
        await expect(overlay).toBeVisible();
        if (policy) {
          assertRequestsAllowed();
          await assertSignInMode(page);
        }
        setStage("username-fill");
        await overlay.locator("#username").fill(account.username);
        setStage("password-fill");
        await overlay.locator("#password").fill(account.password);
        setStage("submit-click");
        if (policy) {
          assertRequestsAllowed();
          await policy.armSubmission();
        }
        await overlay.locator("#authGo").click();
        setStage("overlay-dismissal");
        await expect(overlay).toBeHidden();
        if (policy) await assertNoAdditionalInteraction(page);
        setStage("final-url");
        await expect(page).toHaveURL(target.url);
        const logo = page.locator("#brandLogo");
        setStage("brand-visible");
        await expect(logo).toBeVisible();
        setStage("brand-text");
        // Separate reading from comparison: a failed/unfinished read is operational.
        const brandText = await logo.innerText();
        if (brandText !== target.brandText) {
          throw new RuntimeLoginFailure(
            "brand-text",
            "unconfirmed",
            undefined,
            policy ? "operational" : "assertion-failed",
          );
        }
        setStage("request-policy");
        assertRequestsAllowed();
        policy?.assertComplete();
      },
      {
        ...options,
        timeoutMs: Math.min(
          options.timeoutMs ?? 30_000,
          request.expiresAt - Date.now(),
        ),
      },
    );
    if (policy) record({ ...policy.snapshot(), cleanupStatus: "confirmed" });
  };
}
