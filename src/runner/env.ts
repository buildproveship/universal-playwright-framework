// Centralized environment boundary for the one-shot Playwright container runner.
export type RunnerEnv = Readonly<Record<string, string | undefined>>;

export function readRunnerEnv(): RunnerEnv {
  return process.env;
}
