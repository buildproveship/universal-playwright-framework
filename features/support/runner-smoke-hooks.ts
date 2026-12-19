// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Cucumber hooks for the container smoke profile; targets RR_BASE_URL and writes traces/videos on failure into RR_OUT_DIR.
import { settleApprovedRoute } from "../../src/execution/guarded-route";
import {
  After,
  AfterAll,
  Before,
  BeforeAll,
  Status,
  setDefaultTimeout,
  setWorldConstructor,
  World,
} from "@cucumber/cucumber";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Response,
} from "@playwright/test";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { readRunnerEnv } from "../../src/runner/env";
import { getStepTimeoutMs } from "./step-timeout";

export class RunnerSmokeWorld extends World {
  browser!: Browser;
  baseUrl!: string;
  outDir?: string;
  context?: BrowserContext;
  page?: Page;
  lastResponse?: Response | null;
}

const env = readRunnerEnv();
setDefaultTimeout(getStepTimeoutMs(env.CUCUMBER_STEP_TIMEOUT_MS));
setWorldConstructor(RunnerSmokeWorld);

let browser: Browser | undefined;

BeforeAll(async function () {
  browser = await chromium.launch({ timeout: 15_000 });
});

Before(async function (this: RunnerSmokeWorld) {
  if (!browser) {
    throw new Error("Chromium browser was not initialized");
  }
  const currentEnv = readRunnerEnv();
  const baseUrl = currentEnv.RR_BASE_URL;
  if (!baseUrl) {
    throw new Error("RR_BASE_URL must be set for the smoke profile");
  }
  this.browser = browser;
  this.baseUrl = baseUrl;
  this.outDir = currentEnv.RR_OUT_DIR;

  const videosDir = this.outDir ? path.join(this.outDir, "videos") : undefined;
  if (videosDir) {
    mkdirSync(videosDir, { recursive: true });
  }
  this.context = await browser.newContext(
    videosDir ? { recordVideo: { dir: videosDir } } : undefined,
  );
  const approvedOrigin = new URL(baseUrl).origin;
  await this.context.route("**/*", async (route) => {
    let requestOrigin: string;
    try {
      requestOrigin = new URL(route.request().url()).origin;
    } catch {
      await route.abort("blockedbyclient");
      return;
    }
    if (requestOrigin !== approvedOrigin) {
      await route.abort("blockedbyclient");
      return;
    }
    await settleApprovedRoute(route, () => undefined);
  });
  await this.context.tracing.start({ screenshots: true, snapshots: true });
  this.page = await this.context.newPage();
  this.page.setDefaultTimeout(10_000);
  this.page.setDefaultNavigationTimeout(15_000);
});

After(async function (this: RunnerSmokeWorld, scenario) {
  const failed = scenario.result?.status === Status.FAILED;
  const video = this.page?.video();
  if (this.context) {
    if (failed && this.outDir) {
      const tracesDir = path.join(this.outDir, "traces");
      mkdirSync(tracesDir, { recursive: true });
      const slug = scenario.pickle.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 64);
      const tracePath = path.join(
        tracesDir,
        `${slug || "scenario"}-${String(Date.now())}.zip`,
      );
      await this.context.tracing.stop({ path: tracePath });
    } else {
      await this.context.tracing.stop();
    }
    await this.context.close();
  }
  if (video) {
    const videoPath = await video.path().catch(() => undefined);
    if (videoPath && !failed) {
      rmSync(videoPath, { force: true });
    } else if (videoPath && failed && this.outDir) {
      const target = path.join(
        this.outDir,
        "videos",
        `${scenario.pickle.id || "failure"}.webm`,
      );
      renameSync(videoPath, target);
    }
  }
});

AfterAll(async function () {
  await browser?.close();
});
