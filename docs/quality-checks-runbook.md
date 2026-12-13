# Quality Checks Runbook

Reproduce build, static quality, security, and execution checks cleanly from a fresh checkout without portal access, customer credentials, or a leased-data service.

## 1. Clean Setup

```bash
pnpm install --frozen-lockfile
pnpm run check
pnpm run check:review-pins
```

`pnpm run check` runs TypeScript builds, multi-project typechecking, ESLint (`--max-warnings 0`), Prettier formatting checks, `buildproveship-guardrails` (static rules, `knip`, `jscpd`), Vitest unit suites, core-boundary checks, public API surface checks, compiled Node unit tests, and unit Cucumber profiles.

## 2. Targeted Reproduction Cases (No Portal Required)

- **Successful standalone & synthetic runs**: `pnpm run test:vitest` and `pnpm run execute:synthetic` (runs the owned loopback synthetic fixture with strict route guards).
- **Invalid input rejection**: `node --test dist/cucumber/scripts/data-references.test.js` and `node --test dist/cucumber/scripts/feature-validation.test.js` verify malformed inputs, unapproved origins, and non-matching step manifests fail closed before browser launch.
- **Timeout & cancellation**: `node --test dist/cucumber/scripts/runtime-login-cleanup-deadline.test.js` and `pnpm run test:vitest` (`execution-decomposition.test.ts`) exercise bounded deadlines and `AbortSignal` worker termination without claiming success.
- **Cleanup failure visibility**: `node --test dist/cucumber/scripts/teardown-evidence.test.js dist/cucumber/scripts/teardown-worker.test.js` and `tests/unit/data-provider.test.ts` verify teardown/release failures remain explicitly reported alongside the original test result.

## 3. Unavailable Hosted Checks

Local synthetic passes never certify hosted acceptance (`RRDPLAT-12`). When a hosted check cannot run because credentials, billing, or service setup are missing, emit an unavailable check record via `reportUnavailableCheck(...)` (`@buildproveship/playwright-framework/local-report/v1`) stating the exact blocker and required owner action.
