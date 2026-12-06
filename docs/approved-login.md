# Approved login check (RRDWEB-8, neutral since 4.0.0)

P13 / RRDPLAT-39: inherited-terminal credential entry is temporarily disabled
in every environment. `promptAndVerifyApprovedLogin` cannot collect credentials or
start a login browser. The in-process provider API remains available; no alternate
capture or transport is enabled. D15 is design work only.

This consumer does not establish customer acceptance until an authorized live
run actually passes. Synthetic fixture results are not customer-login evidence.

4.0.0 (RRDSCRUM-1106) removed the name of the first customer pilot from this
package. The sign-in page is no longer a constant: the caller passes an
`ApprovedLoginTarget` (`url`, the exact sign-in page URL, and `brandText`, the
exact text of `#brandLogo` after sign-in) from its own reviewed configuration.
The previous pilot's history is in `docs/history/`.

## Reviewed journey

- Navigate only to the target `url`.
- Require visible `#overlay`; fill its `#username` and `#password` from the
  runtime provider and click `#authGo` once. There is no automatic login retry.
- Require `#overlay` hidden, the exact final URL above (no alternate path,
  query or fragment), and visible `#brandLogo` with rendered text exactly the target `brandText`.
  The logo and URL already exist behind the login overlay and are insufficient
  on their own.
- Do not visit another workflow or modify customer data. Other
  document destinations, including redirects and popup destinations, are blocked.
  Every routed HTTP(S) request (including fetch, form, iframe and assets) must
  use the approved origin; document requests must use the exact login URL.
  The shared transport uses `route.fetch({ maxRedirects: 0 })` and only fulfills
  non-30x responses. **All HTTP 30x responses are rejected**, even same-origin
  redirects: Chromium never receives a redirect to follow outside interception.
  Redirect chains therefore stop at the first response, before the next hop.
  WebSockets are blocked, and service workers are disabled. An observed blocked
  request or transport failure fails the run. This deliberately fails closed;
  a site requiring redirects needs a separately reviewed policy, not a bypass.

Page actions are in [approved-login.ts](../src/customer-login/approved-login.ts).
Shared resource lifetime is in
[runtime-login-browser.ts](../src/execution/runtime-login-browser.ts).
Do not use the example authentication setup: it saves storage state.

## Runtime integration

```typescript
import { verifyApprovedLogin } from "@buildproveship/playwright-framework";

const target = { url: configuredLoginUrl, brandText: configuredBrandText };
await verifyApprovedLogin(
  target,
  preparedDescriptor,
  reviewedRequest,
  runtimeProvider,
  {
    signal: cancellationSignal,
    timeoutMs: 30_000,
  },
);
```

`consumeRuntimeLoginInputs` validates the one-scenario descriptor, reviewed data
binding, account revision, environment, scope and expiry before browser
acquisition. Provider disposal and fixed safe errors remain owned by that
existing boundary. A target that is not one exact http(s) URL (no credentials, as written) and a
non-empty brand text of at most 200 characters is refused before any input is
resolved. The callback validates the exact target before navigation: the
descriptor's `initialTargetUrl` must be the target URL and the request's approved
origin its origin.
The result contains only scope/account references, not credentials.

A fresh non-persistent Chromium browser/context is acquired for each call and
closed in `finally`. The operation races cancellation/the overall deadline, so
even a never-settling browser operation cannot retain the provider indefinitely.
Cancellation requests both context and browser closure independently. Final
cleanup allows at most **5,000 ms total**, approved for the local MVP on
1 November 2026. Browser transport is set offline before context teardown.
Context closure gets a 500 ms head start, but cannot prevent the browser-close
attempt; the browser uses the remaining shared budget. Neither close
promise must settle for the consumer to return a fixed safe failure and allow
provider disposal. Late acquisition also requests closure; late rejections are
handled, not emitted as unhandled promise rejections. The operation deadline is
bounded by the request expiry (default 30 seconds, at most 120 seconds), plus
the cleanup budget (subject to normal event-loop scheduling).

Success requires both acquired resources' close promises to resolve. Rejected
or unconfirmed shutdown produces no success receipt and cannot set
`cleanupCompleted: true`. A timeout is **not proof that Chromium stopped**:
an unresponsive/defective launcher may leave a process or in-flight operation
alive; do not retry or treat local/session cleanup as verified. This is bounded
waiting, not OS-level process termination or server-session revocation.
The trusted launcher seam exists for owned tests; it must not be supplied from
job JSON or used to enable recording/session reuse.

No storage-state file, profile, screenshot, video, trace, account logging or
credential-bearing exception is produced. Run without Playwright debug/protocol
logging or external browser instrumentation. Closing a context removes local
session state; it does not revoke a server-side session or prove server cleanup.
JavaScript disposal drops references; it does not guarantee memory erasure.

## Dormant authentication-only binding (RRDWEB-8)

A trusted in-process composition may explicitly select
`authenticationOnlyPolicy: APPROVED_AUTHENTICATION_ONLY_POLICY` (`approved-authentication-only`,
`v1`) on the existing `verifyApprovedLogin` or `promptAndVerifyApprovedLogin` call.
This is a reviewed implementation choice, **not permission to submit credentials**.
There is no CLI activation, new credential transport, or generated run approval.
Calls without this option retain the existing policy. Central must preserve and
interpret the scoped receipt before adopting this option; it must not discard it
and turn `completed` into full customer acceptance or defect evidence.

The policy admits only the exact initial document once, one initial GET each to
`/agent/avatar-config`, `/meta/taxonomies` and `/health`, one form-encoded POST to
`/auth/login`, then one GET to `/me`. One additional `/health` GET is budgeted after
successful authentication. Budgets are consumed before dispatch. The login button
must visibly say “Sign in”, the password control must declare `current-password`,
and the registration section must be hidden, both before filling and at POST
admission. The runner never changes the application's internal authentication mode.

Only successful 2xx critical responses plus the exact URL, visible exact brand
logo and hidden login overlay can complete this scope. `#onboard` must exist and
remain hidden, and the normal `#bottomnav` must be visible. Missing/ambiguous gates,
onboarding, 428/email verification, unsuccessful responses, redirects, retries or
unknown activity produce `not-verified`. No profile or response body is inspected. The owner accepted this authentication-only boundary for the local MVP on 1 November 2026: exact account identity remains independently unverified. `identityReadSucceeded` means only the bounded `/me` request returned a successful status, not an identity-field comparison.

After `/me` succeeds, six known background GETs are **aborted**, not fulfilled:
`/groups`, `/agent/greeting`, `/me/notifications`, `/dm`,
`/connections/requests` and `/events`. Fixed exclusion counters distinguish these
from a clean, unrestricted application flow. The same requests before this phase,
wrong methods, `/agent/characters`, location updates, unknown paths, external
resources, other document requests and WebSockets fail closed. Service workers are
blocked and the fresh context has no granted permissions. No geolocation grant,
response mock, script replacement or application-state rewrite is used.

An authentication-only success includes `authenticationOnly.scope`,
`downstream: "untested-blocked"`, `productDefectEvidence: false`, the policy binding
and fixed category counts. This proves neither the home page nor downstream
features work. Even a logo mismatch in this restricted mode is not classified as
product-defect evidence. The exact three declared scripts and two font stylesheets
listed in [retained resource metadata](./history/approved-login-declared-resources.json) are
deny-only exclusions: one GET of the exact resource type and URL per run, only
after initial-document admission. Every matched request is aborted before
transport. A successful abort increments `knownBlockedResources`, separately
from post-authentication background counts. Missing/failed denial, excess counts,
navigation, other methods/types or any URL/query variant remain fatal. No font,
script or other external response is fetched or mocked; presentation and 3D
functionality are outside this authentication-only coverage. Central receipt
preservation must be implemented before activation.

The shared transport settles admitted requests before normal teardown, bounded by
2 seconds and the existing overall deadline/cancellation. Cleanup remains an
independent bounded operation. An unfinished or failed transport cannot yield
success; confirmed browser cleanup still does not revoke a server session.

Static policy provenance: the October 29 document-only observation had SHA256
`ce8f78c870552fce8d914786ed6ca9f4fd3b1374bf5e178517e796fac9a3b627`.
It showed `#authGo` → `authSubmit()` → `login()` in sign-in mode, POST `/auth/login`,
and awaited GET `/me` before overlay dismissal. Server effects and live customer
acceptance have not been verified. Tests use owned loopback pages and synthetic
canaries; no actual customer run is part of this change.

Work deadline expiry is captured before cleanup begins. Confirmed cleanup within its separate five-second allowance does not turn completed work into a timeout. Genuine work expiry, explicit cancellation during cleanup, and expiry of the cleanup budget still prevent success.

For external-provider worker initialization without eager browser loading, use the public
[`runtime-login/v1` entry](runtime-login-entry.md). Root imports remain compatible.
