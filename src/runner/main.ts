// Process entrypoint of the one-shot Playwright test-runner container image (RRDPLAT-96).
import { runRunner } from "./cli";
import { readRunnerEnv } from "./env";

void runRunner(readRunnerEnv())
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Runner failed";
    process.stderr.write(`Config error: ${message}\n`);
    process.exitCode = 2;
  });
