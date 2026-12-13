# Changelog

## Unreleased

### Breaking / Packaging

- RRDPLAT-317: `@cucumber/cucumber` moved from `dependencies` to `peerDependencies` (`^13.0.0`, tested with `13.3.0` in `devDependencies`) so consumer repositories keep a single Cucumber step/hook registry. Consumers must provide `@cucumber/cucumber@^13.0.0` alongside `@buildproveship/playwright-framework`.
- RRDPLAT-562: Updated `.npmrc` so `@pamirascent` resolves from `https://registry.npmjs.org` (`@pamirascent/code-governance@^14.31.0`), adopted `p-queue` + `p-retry` for execution orchestration, decomposed `src/execution/index.ts`, `src/adapter/v2.ts`, `src/input-preparation/index.ts`, and `src/validation/feature-validator.ts` into `<350` LOC modules, and adopted Vitest for unit tests.

### Added

- BPSRUN-34: Standalone core dependency boundary audit (`src/boundaries/core-boundary.ts`, `scripts/check-core-boundary.ts`) and `docs/contributor-rules.md`.
- BPSRUN-38: Multi-environment standalone runner and safe credential resolution (`./config/v1`).
- BPSRUN-39: Pilot logical-run idempotency coordinator and auth-only classification (`./adapter/pilot-contract/v1`).
- BPSRUN-40: Opt-in portal connector with atomic outage spooling (`./connector/v1`), off by default.
- BPSRUN-41: Pluggable `TestDataProvider` v1 contract, conformance suite, and built-in deterministic factories (`./data-provider/v1`).
- BPSRUN-42: Declarative public API surface contract (`public-api-surface.json`, `scripts/check-public-api.ts`) verified in CI without BuildProveShip access.
- BPSRUN-44: Hosted check unavailability helper (`reportUnavailableCheck`) and `docs/quality-checks-runbook.md`.
- BPSRUN-45: Permanent source test IDs across Gherkin (`@scenario-id=`) and Playwright (`rr-id` annotation) (`./identity/v1`).
- BPSRUN-46: Local run records, content-hashed evidence capture, header/field redaction, and self-contained HTML reports (`./local-report/v1`).
- BPSRUN-47: Framework-native test inventory, dependency-aware revisions, commit diffing, and `source-tests/v2` export (`./inventory/v1`).
- BPSRUN-108: Historical duration-balanced CI sharding and strict shard result merging (`./sharding/v1`).
- BPSRUN-109: Network throttling, geolocation, timezone, and locale matrix runner profiles (`./matrix/v1`).

## 4.1.0 - 2026-12-06

### Changed

- RRDPLAT-207: reuse-readiness digests and the data-reference `binding` are SHA-256 of the RFC 8785 canonical JSON from the `canonicalize` package (`src/validation/canonical-digest.ts`), replacing a hand-written key sort and `JSON.stringify`. Readiness digests of plain JSON data are unchanged; a data-reference `binding` recorded by 4.0.0 or earlier no longer matches, so `verifyDataReferenceBinding` asks for the selected data to be reviewed again (fails closed).
- The review pins are recalculated for the new runtime dependency.
- Guard: `scripts/canonical-digest.test.ts` fails if a source file hand-writes a `canonicalize`, `canonicalJson` or `stableStringify` helper again.

## 4.0.0 - 2026-12-06

### Breaking

- RRDSCRUM-1106: the login check no longer carries the name or address of its first customer pilot. Renamed in `runtime-login/v1` and the root entry: `verifyPartayLogin` → `verifyApprovedLogin`, `promptAndVerifyPartayLogin` → `promptAndVerifyApprovedLogin`, `partayLoginFailureReport` → `approvedLoginFailureReport`, `PARTAY_AUTHENTICATION_ONLY_POLICY` → `APPROVED_AUTHENTICATION_ONLY_POLICY` (policy id `partay-authentication-only` → `approved-authentication-only`, revision `v1`), `PartayLoginOptions` → `ApprovedLoginOptions`, `PartayLoginResult` → `ApprovedLoginResult`. `PARTAY_LOGIN_URL` is removed.
- `verifyApprovedLogin` and `promptAndVerifyApprovedLogin` take a new first argument, `ApprovedLoginTarget` `{ url, brandText }`: the exact sign-in page URL and the exact `#brandLogo` text after sign-in, supplied by the caller's reviewed configuration. An invalid target is refused before any input is resolved.
- Removed with the pilot's operator tooling: `privateFileAndVerifyPartayLogin` and the deferred private-account-file helper, the login inspection (`src/customer-login/inspection.ts`), the `verify:partay-login`, `inspect:partay-login` and `test:login-inspection` scripts and their tests.

### Changed

- `docs/partay-login.md` is now `docs/approved-login.md`; the declared-resource provenance moved to `docs/history/approved-login-declared-resources.json`. Tests use a synthetic `https://owned-login.example.test/` target with brand text "Sample Shop". Dated history docs keep their pilot references.

## 3.1.0 - 2026-12-01

### Added

- RRDSCRUM-925: the owned-local labels take `signInReturn`, the accessible name of the control on the registration page that returns to sign in. BuildProveShip removed its second "Already have an account? Sign in" link (the Sign in | Create account switch is the only way back), so it passes `signInReturn: "Sign in"`. Omitted, it keeps the 2.0.0 wording, so existing callers are unaffected.
- Guard: `shared-steps-no-product-copy.test.ts` also covers the default return copy, which was hard-coded in the shared steps until now.

### Changed

- The v2 result contract digest in `teardown-evidence.test.ts` changes: the echoed `target.labels` gains the optional `signInReturn`.
- `REVIEWED_IMPLEMENTATION_REVISION`, `IMPORTED_IMPLEMENTATION_REVISION` and the adapter fixtures are recalculated for the changed step and label files. Test review status remains Not Reviewed.

## 3.0.0 - 2026-11-23

### Breaking

- BPS-49: the package is now `@buildproveship/playwright-framework` (GitHub Packages scope follows the renamed `buildproveship` org). Change the dependency, imports and `.npmrc` (`@buildproveship:registry=https://npm.pkg.github.com`); the API is unchanged. Depends on `@buildproveship/config` ^5.0.0 for development.
- Guard: `scripts/npm-scope.test.ts` fails on any old-scope package reference outside history docs.

## 2.1.0 - 2026-11-23

### Added

- RRDSCRUM-466: the owned-local v2 request accepts an optional `target.labels` object (`registerButton`, `registerHeading`, `signInHeading`) so a product can pass its own sign-in and sign-up copy to the shared owned-local steps. Omitted labels keep the 2.0.0 wording, so existing callers are unaffected. `ExecutionOptions.ownedLocalTarget` takes the same `labels`.
- Guard: `shared-steps-no-product-copy.test.ts` fails if a product brand name or the default sign-in copy is hard-coded in the shared steps outside `src/execution/owned-local-labels.ts`.

### Changed

- The review pins (`REVIEWED_IMPLEMENTATION_REVISION`, `IMPORTED_IMPLEMENTATION_REVISION`) and the adapter fixtures are recalculated for the changed step files. Test review status remains Not Reviewed.

## 2026-11-20

### Changed

- CI: documentation-only pull requests skip `pr.yml`; the browser suites run weekly instead of nightly and a scheduled run skips when `main` is unchanged since the last success; Playwright browsers are cached across runs (owner decision, 20 Nov 2026).
- CI runs on GitHub-hosted `ubuntu-24.04` (pr, nightly, release); Playwright installs Chromium with `--with-deps`.
- Drop the removed `cleanupFaultInjected` and `workerStallInjected` fields from the expectations in `execution-adapter.test.ts` and `owned-local-adapter.test.ts` (they were left stale by UPF-11 and failed the nightly browser suites).

## 2026-11-14

### Changed

- RRDSCRUM-207: align the framework and lockfile with the latest stable Playwright 1.65.1, with matching official Chromium used for local verification.
- Preserve the new Playwright route-registration return value and options in synthetic login test interceptors.
- Forward the selected temporary directory into the independently installed adapter smoke process.

The compatibility candidate received independent code review before its implementation digest and both JSON examples were updated together; final verification and founder review remain separate gates. Test review status remains Not Reviewed; this change does not grant customer execution or merge approval.
