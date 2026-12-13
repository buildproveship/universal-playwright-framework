// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Cucumber steps for the container smoke profile targeting RR_BASE_URL.
import assert from "node:assert/strict";
import { Given, Then } from "@cucumber/cucumber";
import type { RunnerSmokeWorld } from "../support/runner-smoke-hooks";

Given(
  "the target base URL is open in Chromium",
  async function (this: RunnerSmokeWorld) {
    if (!this.page) {
      throw new Error("Smoke page was not opened");
    }
    this.lastResponse = await this.page.goto(this.baseUrl, {
      waitUntil: "domcontentloaded",
    });
    assert.equal(
      new URL(this.page.url()).origin,
      new URL(this.baseUrl).origin,
      "Expected navigation to remain on the approved target origin",
    );
  },
);

Then(
  "the HTTP response status should be healthy",
  function (this: RunnerSmokeWorld) {
    assert.ok(this.lastResponse, "Expected a navigation response");
    assert.ok(
      this.lastResponse.status() < 400,
      `Expected HTTP < 400, received ${String(this.lastResponse.status())}`,
    );
  },
);

Then(
  "the page should have a non-empty title",
  async function (this: RunnerSmokeWorld) {
    if (!this.page) {
      throw new Error("Smoke page was not opened");
    }
    const title = (await this.page.title()).trim();
    assert.ok(title.length > 0, "Expected non-empty page title");
  },
);

Then(
  "the page body should contain visible text",
  async function (this: RunnerSmokeWorld) {
    if (!this.page) {
      throw new Error("Smoke page was not opened");
    }
    const bodyText = (await this.page.locator("body").innerText()).trim();
    assert.ok(bodyText.length > 0, "Expected visible text in page body");
  },
);
