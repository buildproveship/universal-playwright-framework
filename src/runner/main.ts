// Process entrypoint of the one-shot Playwright test-runner container image (RRDPLAT-96).
import { runRunner } from "./cli";
import { readRunnerEnv } from "./env";

void runRunner(readRunnerEnv()).then((code) => {
  process.exitCode = code;
});
