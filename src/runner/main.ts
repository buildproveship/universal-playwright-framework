// Process entrypoint of the one-shot Playwright test-runner container image (RRDPLAT-96).
import { runRunner } from "./cli";
import { readRunnerEnv } from "./env";

const controller = new AbortController();
const cancel = () => {
  controller.abort();
};
process.on("SIGTERM", cancel);
process.on("SIGINT", cancel);
void runRunner(readRunnerEnv(), undefined, controller.signal)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Runner failed";
    process.stderr.write(`Config error: ${message}\n`);
    process.exitCode = 2;
  })
  .finally(() => {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
  });
