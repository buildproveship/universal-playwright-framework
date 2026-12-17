# universal-playwright-framework

`@buildproveship/playwright-framework` runs reviewed Cucumber + Playwright scenarios for
BuildProveShip. It provides:

- execution adapters: `adapter/v1`, `adapter/v2` (owned local) and `adapter/imported-v1`;
- runtime login (`runtime-login/v1`) and reviewed input preparation (`data-references/v1`);
- offline feature validation and readable local reports;
- optional `BasePage` / `BaseComponent` classes and the `waitForVisible` readiness helper.

It is published to GitHub Packages with built output and an `exports` map.
Consumers (BuildProveShip, buildproveship-product-tests, test-data-management) depend on a
semver range, never a git revision, and never build it:

```bash
echo "@buildproveship:registry=https://npm.pkg.github.com" >> .npmrc
npm install @buildproveship/playwright-framework@^4.0.0
```

It is not a generic template.

This framework is browser-only. API testing (native `fetch` and k6) is owned by
[universal-api-framework](https://github.com/buildproveship/universal-api-framework); do not add an
API client here.

## Release

Bump `version` in `package.json` (semver) in a pull request and merge it, then push a
matching tag (`git tag v1.0.1 && git push origin v1.0.1`). `release.yml` runs the
check and unit tests and publishes with `GITHUB_TOKEN`; `npm publish` builds in
`prepack`. Run `npm run review:revision` and update `REVIEWED_IMPLEMENTATION_REVISION`
whenever the reviewed runtime files or the runtime parts of `package.json`
(`dependencies`, `exports`) change. Scripts, devDependencies and the version are not
hashed. `pnpm test` runs `check:review-pins` and fails with the new digests when a pin
is stale.

## Licence

Apache-2.0. See [LICENSE](LICENSE). The package is published to GitHub Packages
under the `@buildproveship` scope.

## Develop

```bash
corepack enable
pnpm install --frozen-lockfile --ignore-scripts
pnpm run prepare
pnpm exec playwright install chromium
pnpm test
```

`pnpm test` runs `pnpm run check` (build, typecheck, ESLint, Prettier, guardrails and unit tests), then `pnpm run check:review-pins`,
`pnpm run test:unit` (no browser) and `pnpm run test:browser` (the suites that launch
a browser or a local server, including the readiness tests). ESLint, Prettier and
the tsconfig base come from the shared `@pamirascent/code-governance` package, which
installs anonymously from public npm. The Linux PR gate runs
`pnpm run check` (including unit tests); the browser suites run locally on demand. The individual suites are listed under `scripts` in
`package.json`.

## Runner image

`Dockerfile` packages the framework as a one-shot container image (`pwuser`, Node 26/Playwright 1.65.1). `main` CI publishes `linux/arm64` (`:main-arm64`, `:<sha>-arm64`) to ECR for the phase-1 `t4g` UAT EC2 over SSM Run Command (against the CloudFront UAT URL, with `/out` mounted for S3 evidence upload); PR CI verifies `linux/amd64` locally.

```bash
docker build --platform linux/arm64 -t bps-playwright-runner:local .
docker run --rm --init \
  --network container:<target-container> \
  -e RR_BASE_URL=http://127.0.0.1:8080 \
  -e RR_SUITE=smoke \
  -v "$PWD/out:/out" \
  bps-playwright-runner:local
```

Phase-1 UAT SSM Run Command example (host mounts `/out` and uploads `$RR_OUT_DIR/$RR_RUN_ID/` to S3 evidence):

```bash
docker run --rm --init \
  -e RR_BASE_URL=https://uat.buildproveship.com \
  -e RR_ALLOWED_TARGET_HOSTS=uat.buildproveship.com \
  -e RR_SUITE=smoke \
  -e RR_WORKERS=2 \
  -v /var/lib/bps/out:/out \
  "$ECR_REGISTRY/buildproveship/runner-playwright:main-arm64"
```

| Env var                   | Required     | Default / meaning                                                                                                                                                                                                        |
| ------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RR_BASE_URL`             | yes          | Target HTTP(S) URL without embedded credentials, query parameters, or fragments.                                                                                                                                         |
| `RR_ALLOWED_TARGET_HOSTS` | non-loopback | Comma-separated exact HTTPS hostnames (empty by default; wildcards refused).                                                                                                                                             |
| `RR_SUITE`                | no           | `regression` (bundled synthetic suite; use `smoke` to navigate directly to `RR_BASE_URL` with approved-origin enforcement; also `login-ui`, `reporting`, `input-preparation`, `adapter`, `retry-regression`, `default`). |
| `RR_TAGS`                 | no           | Optional Cucumber tag expression.                                                                                                                                                                                        |
| `RR_WORKERS`              | no           | `2` (integer `1..2`; ADR-003 `t4g` ceiling).                                                                                                                                                                             |
| `RR_RUN_ID`               | no           | Generated UUID (`[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}`; must not already exist).                                                                                                                                               |
| `RR_OUT_DIR`              | no           | `/out` (absolute non-symlink path; writes `junit.xml`, `cucumber-report.json`, `summary.json`, `allure-results/`, `traces/`, `videos/` under `$RR_OUT_DIR/$RR_RUN_ID/`).                                                 |

Exit codes: `0` all scenarios passed (`skipped == 0`), `1` test failure (or skipped/zero scenarios), `2` config/setup error (including unapproved target URL).

The container stops Cucumber after 120 seconds or on SIGINT or SIGTERM. It terminates the owned POSIX process group and reports unconfirmed cleanup on stderr. The smoke profile blocks all redirects, including same-origin redirects. Use the final approved URL.

Free-text masking matches secrets of six or more characters, longest first. Sensitive report fields are masked regardless of length. The runner discards unfinished log lines over 64 KiB to avoid exposing partial secrets.

Each `PilotRunCoordinator` holds up to 1,024 logical IDs. Completed values expire after one hour and are removed on the next request. Active and cancelled IDs stay reserved, so a full coordinator refuses new IDs. Use a separate coordinator per independent batch.

## Guides

- [Synthetic Cucumber scenario](docs/synthetic-cucumber.md)
- [Synthetic execution adapter](docs/synthetic-execution.md)
- [Local adapter contract](docs/local-adapter-contract.md) and [imported adapter contract](docs/imported-adapter-contract.md)
- [Input preparation contract](docs/input-preparation-contract.md) and [runtime login entry](docs/runtime-login-entry.md)
- [Authoring styles](docs/authoring-styles.md): Simple, Page Objects + Components and Business Flows against the framework API
- Owned-local v2 uses BuildProveShip sign-in and registration wording by default. Set `target.labels` when the site uses different wording.
- Cucumber 13.3 and its Gherkin utilities pin 42. The workspace and private starter override those pins to use the framework's Gherkin 43 dependency. Consumers must set the same root override until upstream aligns. Verify a single parser with `pnpm why @cucumber/gherkin` and rerun case-ID tests after upgrading.
- [Private starter quickstart](docs/private-starter-v1.md): the approved version-pinned, private-artifact scaffold and fixed owned-loopback demonstration. It does not configure models or execute customer journeys.
