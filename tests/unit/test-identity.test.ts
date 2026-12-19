// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-45 permanent ID extraction (Gherkin + Playwright), cross-file duplicate/copied ID detection, rename/move stability, local/remote minting, and adoption reporting.
import { describe, expect, it } from "vitest";
import {
  buildAdoptionReport,
  extractGherkinTestIdentities,
  extractPlaywrightTestIdentities,
  mintTestId,
  validateProjectTestIds,
} from "../../src/identity/v1";

describe("BPSRUN-45 permanent test IDs", () => {
  it("reads @scenario-id from Gherkin and rr-id annotations from Playwright", () => {
    const gherkin = extractGherkinTestIdentities(
      "features/checkout.feature",
      [
        "Feature: Checkout",
        "  @scenario-id=chk_001 @smoke",
        "  Scenario: Complete purchase",
        "    Given I open checkout",
      ].join("\n"),
    );
    expect(gherkin).toHaveLength(1);
    expect(gherkin[0]).toMatchObject({
      id: "chk_001",
      declared: true,
      stable: true,
      runner: "cucumber",
      line: 3,
    });

    const pw = extractPlaywrightTestIdentities(
      "tests/checkout.spec.ts",
      [
        'import { test, expect } from "@playwright/test";',
        'test.describe("Checkout", () => {',
        '  test("renders cart", { annotation: { type: "rr-id", description: "pw_chk_001" }, tag: "@smoke" }, async ({ page }) => {',
        "    expect(page).toBeDefined();",
        "  });",
        "});",
      ].join("\n"),
    );
    expect(pw).toHaveLength(1);
    expect(pw[0]).toMatchObject({
      id: "pw_chk_001",
      declared: true,
      stable: true,
      suite: "Checkout",
      runner: "playwright",
      tags: ["@smoke"],
    });
  });

  it("keeps the same ID when a test is renamed or moved across files", () => {
    const before = extractPlaywrightTestIdentities(
      "tests/old-dir/cart.spec.ts",
      'test("old title", { annotation: [{ type: "rr-id", description: "perm_123" }] }, async () => { return 1; });',
    );
    const after = extractPlaywrightTestIdentities(
      "tests/new-dir/checkout.spec.ts",
      'test("renamed title", { annotation: [{ type: "rr-id", description: "perm_123" }] }, async () => { return 1; });',
    );
    expect(before[0].id).toBe("perm_123");
    expect(after[0].id).toBe("perm_123");
    expect(before[0].contentHash).toBe(after[0].contentHash);
  });

  it("fails cross-project validation and flags copied IDs with both locations", () => {
    const a = extractGherkinTestIdentities(
      "features/a.feature",
      "Feature: A\n  @scenario-id=dup_1\n  Scenario: S1\n    Given step one\n",
    );
    const b = extractPlaywrightTestIdentities(
      "tests/b.spec.ts",
      'test("S2", { annotation: { type: "rr-id", description: "dup_1" } }, async () => { await doWork(); });',
    );
    const report = validateProjectTestIds([...a, ...b]);
    expect(report.valid).toBe(false);
    expect(report.issues[0].locations).toEqual([
      "features/a.feature:3",
      "tests/b.spec.ts:1",
    ]);
    expect(report.issues[0].message).toMatch(/request or mint a new ID/i);

    const copyA = extractPlaywrightTestIdentities(
      "tests/orig.spec.ts",
      'test("orig", { annotation: { type: "rr-id", description: "copy_1" } }, async () => { const x = 1; });',
    );
    const copyB = extractPlaywrightTestIdentities(
      "tests/copy.spec.ts",
      'test("copy", { annotation: { type: "rr-id", description: "copy_1" } }, async () => { const x = 1; });',
    );
    const copyReport = validateProjectTestIds([...copyA, ...copyB]);
    expect(copyReport.valid).toBe(false);
    expect(copyReport.issues[0].code).toBe("copied-id");
    expect(copyReport.issues[0].message).toMatch(/Copied test ID/);
  });

  it("mints local or remote IDs and flags tests without declared IDs for adoption", async () => {
    const local = await mintTestId({ prefix: "upf" });
    expect(local.source).toBe("local");
    expect(local.id).toMatch(/^upf_[a-f0-9]{16}$/);

    const remote = await mintTestId({
      allocator: {
        allocate: ({ title }) => Promise.resolve(`tm_${title.toLowerCase()}`),
      },
      context: {
        path: "tests/a.spec.ts",
        title: "Login",
        runner: "playwright",
      },
    });
    expect(remote).toEqual({ id: "tm_login", source: "remote" });

    const undeclared = extractPlaywrightTestIdentities(
      "tests/untagged.spec.ts",
      'test("untagged flow", async () => {});',
    );
    expect(undeclared[0].stable).toBe(false);
    expect(undeclared[0].id).toMatch(/^unstable_/);
    const adoption = buildAdoptionReport(undeclared);
    expect(adoption).toHaveLength(1);
    expect(adoption[0].title).toBe("untagged flow");
  });

  it("preserves https:// URLs when stripping comments and extracts test.describe modifiers, re-exports, and dynamic imports", () => {
    const testHeader =
      '    test("navigates", { annotation: { type: "rr-id", description: "url_1" } }, async () => {';
    const a = extractPlaywrightTestIdentities(
      "tests/urls.spec.ts",
      [
        'export { helper } from "./helper";',
        'test.describe.parallel("URLs", () => {',
        '  test.describe.serial.skip("Nested", () => {',
        testHeader,
        '      const mod = await import("./lazy"); // trailing comment',
        "      return `${mod.name}: https://app.example.com/path`; /* block comment */",
        "    });",
        "  });",
        "});",
      ].join("\n"),
    );
    const b = extractPlaywrightTestIdentities(
      "tests/urls.spec.ts",
      [
        'export { helper } from "./helper";',
        'test.describe.parallel("URLs", () => {',
        '  test.describe.serial.skip("Nested", () => {',
        testHeader,
        '      const mod = await import("./lazy");',
        "      return `${mod.name}: https://other.example.com/path`;",
        "    });",
        "  });",
        "});",
      ].join("\n"),
    );
    expect(a).toHaveLength(1);
    expect(a[0].suite).toBe("URLs > Nested");
    expect(a[0].normalizedSource).toContain("https://app.example.com/path");
    expect(a[0].normalizedSource).not.toContain("trailing comment");
    expect(a[0].normalizedSource).not.toContain("block comment");
    expect(a[0].contentHash).not.toBe(b[0].contentHash);
    expect(a[0].relativeImports).toEqual(["./helper", "./lazy"]);
  });
});
