# One-shot Playwright test-runner image (RRDPLAT-96, ADR-003).
# Targets linux/arm64 for phase-1 Graviton t4g EC2 (and builds linux/amd64 in PR CI).
# Runs as non-root pwuser, executes a selected Cucumber profile against RR_BASE_URL,
# writes JUnit/JSON/traces/videos/summary.json to $RR_OUT_DIR/$RR_RUN_ID/, and exits 0/1/2.
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS build

WORKDIR /app
RUN npm install -g --ignore-scripts pnpm@12.28.0 && npm cache clean --force

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tsconfig.json tsconfig.cucumber.json cucumber.json cucumber-execution.json ./
COPY src ./src
COPY features ./features
COPY fixtures ./fixtures
COPY scripts ./scripts
COPY docs/history/approved-login-declared-resources.json ./docs/history/approved-login-declared-resources.json
COPY docker/run.sh ./docker/run.sh
RUN pnpm run build:cucumber

FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS deps

WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/cucumber/scripts/prune-runner-deps.js ./prune-runner-deps.js
RUN node ./prune-runner-deps.js /app && rm -f ./prune-runner-deps.js

FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS runtime

ENV NODE_ENV=production \
    RR_OUT_DIR=/out \
    RR_SUITE=regression \
    RR_WORKERS=2

WORKDIR /app
COPY --from=build /app/package.json /app/cucumber.json /app/cucumber-execution.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist/cucumber ./dist/cucumber
COPY --from=build /app/features ./features
COPY --from=build /app/fixtures ./fixtures
COPY --from=build /app/scripts/fixtures ./scripts/fixtures
COPY --from=build /app/docker/run.sh ./docker/run.sh

RUN chmod +x /app/docker/run.sh && \
    mkdir -p /out && \
    chown -R pwuser:pwuser /out /app

USER pwuser
ENTRYPOINT ["/app/docker/run.sh"]
