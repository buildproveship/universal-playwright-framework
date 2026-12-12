# Contributor Rules (Standalone Framework)

These rules govern standalone contributions to `@buildproveship/playwright-framework` and apply to every external or internal contributor without requiring access to BuildProveShip hosted services or internal governance repos.

## Architecture & Dependency Boundaries

- **Standalone core**: Modules under `src/pages`, `src/components`, `src/readiness`, `src/config`, `src/sharding`, `src/matrix`, `src/identity`, `src/inventory`, `src/local-report`, and `src/data-provider` must remain free of `@buildproveship/*` runtime dependencies and portal-specific connectors.
- **Optional portal integration**: Portal reporting and remote test-data leasing live behind optional entry points (`./connector/v1`, `./adapter/v2`, `./adapter/imported-v1`) and are disabled unless explicitly configured.
- **One Cucumber runtime**: `@cucumber/cucumber` (`^13.0.0`) is declared as a `peerDependency` so consumer repositories share a single step/hook registry.

## Quality & Testing

- **Checks**: Run `pnpm run check` (build, typecheck, ESLint, Prettier, guardrails, unit tests) before pushing.
- **Test headers**: Every test file starts with `Test classification`, `Review status`, `Evidence`, and `Scope` header lines.
- **Synthetic test data**: Never commit real credentials, tokens, or customer URLs; use synthetic loopback fixtures and injected secret providers.
- **Permissive dependencies**: Runtime and dev dependencies must use permissive OSI-approved licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`).
