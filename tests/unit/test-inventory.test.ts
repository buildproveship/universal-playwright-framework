// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-47 test inventory generation, whitespace/tag-order invariance, dependency revision propagation, commit diffing, and Test Management source-tests/v2 export.
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareInventories,
  generateTestInventory,
  toSourceTestsV2Import,
} from "../../src/inventory/v1";

describe("BPSRUN-47 test inventory with revisions", () => {
  it("lists tests with stable digests across formatting/tag-order changes and propagates dependency edits", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-inventory-"));
    try {
      mkdirSync(path.join(dir, "pages"), { recursive: true });
      mkdirSync(path.join(dir, "tests"), { recursive: true });
      mkdirSync(path.join(dir, "features"), { recursive: true });

      writeFileSync(
        path.join(dir, "pages/login-page.ts"),
        "export const loginPath = '/login';\n",
      );
      writeFileSync(
        path.join(dir, "tests/login.spec.ts"),
        [
          'import { loginPath } from "../pages/login-page";',
          'test("logs in", { annotation: { type: "rr-id", description: "id_login" }, tag: ["@b", "@a"] }, async () => { return loginPath; });',
        ].join("\n"),
      );
      writeFileSync(
        path.join(dir, "tests/about.spec.ts"),
        'test("shows about", { annotation: { type: "rr-id", description: "id_about" } }, async () => { return "/about"; });\n',
      );
      writeFileSync(
        path.join(dir, "features/cart.feature"),
        "Feature: Cart\n  @scenario-id=id_cart @z @a\n  Scenario: Add item\n    Given I add an item\n",
      );

      const inv1 = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "1".repeat(40),
      });
      expect(inv1.items).toHaveLength(3);

      // Reformat whitespace, change tag order, and edit the page object used ONLY by login.spec.ts.
      writeFileSync(
        path.join(dir, "pages/login-page.ts"),
        "export const loginPath = '/signin';\n",
      );
      writeFileSync(
        path.join(dir, "tests/login.spec.ts"),
        [
          'import { loginPath } from "../pages/login-page";',
          'test("logs in", { tag: ["@a", "@b"], annotation: { type: "rr-id", description: "id_login" } }, async () => {',
          "  return loginPath;",
          "});",
        ].join("\n"),
      );
      // Move about.spec.ts without changing its body.
      rmSync(path.join(dir, "tests/about.spec.ts"));
      writeFileSync(
        path.join(dir, "tests/about-moved.spec.ts"),
        'test("shows about (renamed)", { annotation: { type: "rr-id", description: "id_about" } }, async () => { return "/about"; });\n',
      );
      writeFileSync(
        path.join(dir, "tests/new.spec.ts"),
        'test("new test", { annotation: { type: "rr-id", description: "id_new" } }, async () => { return true; });\n',
      );

      const inv2 = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "2".repeat(40),
      });

      const login1 = inv1.items.find((i) => i.id === "id_login");
      const login2 = inv2.items.find((i) => i.id === "id_login");
      const cart1 = inv1.items.find((i) => i.id === "id_cart");
      const cart2 = inv2.items.find((i) => i.id === "id_cart");

      expect(login1?.sourceDigest).toBe(login2?.sourceDigest);
      expect(login1?.implementationRevision).not.toBe(
        login2?.implementationRevision,
      );
      expect(cart1?.implementationRevision).toBe(cart2?.implementationRevision);

      const diff = compareInventories(inv1, inv2);
      expect(diff.entries.find((e) => e.id === "id_login")?.change).toBe(
        "changed",
      );
      expect(diff.entries.find((e) => e.id === "id_about")?.change).toBe(
        "renamed_or_moved",
      );
      expect(diff.entries.find((e) => e.id === "id_cart")?.change).toBe(
        "unchanged",
      );
      expect(diff.entries.find((e) => e.id === "id_new")?.change).toBe("new");

      const v2 = toSourceTestsV2Import(inv2, {
        applicationVersion: 3,
        environmentVersion: 2,
        importKey: "import-001",
      });
      expect(v2.schemaVersion).toBe(2);
      expect(v2.source).toEqual({
        repositoryId: "org/repo",
        revision: "2".repeat(40),
      });
      expect(v2.items.find((i) => i.sourceTestId === "id_login")).toMatchObject(
        {
          contentDigest: login2?.sourceDigest,
          discoveryState: "identified",
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects symlink escapes outside rootDir when building inventory", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-inv-root-"));
    const outside = mkdtempSync(path.join(tmpdir(), "upf-inv-outside-"));
    try {
      mkdirSync(path.join(dir, "tests"), { recursive: true });
      const outsideSecret = path.join(outside, "escape.spec.ts");
      writeFileSync(
        outsideSecret,
        'test("escape", { annotation: { type: "rr-id", description: "escape_1" } }, async () => {});\n',
      );
      symlinkSync(outsideSecret, path.join(dir, "tests/escape.spec.ts"));
      writeFileSync(
        path.join(dir, "tests/safe.spec.ts"),
        'test("safe", { annotation: { type: "rr-id", description: "safe_1" } }, async () => {});\n',
      );

      const inv = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "3".repeat(40),
      });
      expect(inv.items.map((item) => item.id)).toEqual(["safe_1"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("changes Gherkin sourceDigest when Examples table headers change", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-inv-examples-"));
    try {
      mkdirSync(path.join(dir, "features"), { recursive: true });
      writeFileSync(
        path.join(dir, "features/outline.feature"),
        [
          "Feature: Outline",
          "  @scenario-id=out_1",
          "  Scenario Outline: Add <item>",
          "    Given I add <item>",
          "    Examples:",
          "      | item |",
          "      | book |",
        ].join("\n"),
      );
      const before = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "4".repeat(40),
      });
      writeFileSync(
        path.join(dir, "features/outline.feature"),
        [
          "Feature: Outline",
          "  @scenario-id=out_1",
          "  Scenario Outline: Add <item>",
          "    Given I add <item>",
          "    Examples:",
          "      | product |",
          "      | book |",
        ].join("\n"),
      );
      const after = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "5".repeat(40),
      });
      expect(before.items[0].sourceDigest).not.toBe(
        after.items[0].sourceDigest,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tracks NodeNext .js->.ts imports, re-exports, dynamic imports, and reports duplicate ID collisions", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "upf-inv-nodenext-"));
    try {
      mkdirSync(path.join(dir, "pages"), { recursive: true });
      mkdirSync(path.join(dir, "tests"), { recursive: true });
      writeFileSync(
        path.join(dir, "pages/leaf.ts"),
        "export const leaf = 'v1';\n",
      );
      writeFileSync(
        path.join(dir, "pages/barrel.ts"),
        'export { leaf } from "./leaf.js";\n',
      );
      writeFileSync(
        path.join(dir, "pages/lazy.ts"),
        "export const lazy = 'L1';\n",
      );
      writeFileSync(
        path.join(dir, "tests/flow.spec.ts"),
        [
          'import { leaf } from "../pages/barrel.js";',
          'test("reexport + dynamic", { annotation: { type: "rr-id", description: "nn_1" } }, async () => {',
          '  const dyn = await import("../pages/lazy.js");',
          "  return `${leaf}-${dyn.lazy}`;",
          "});",
        ].join("\n"),
      );
      const inv1 = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "6".repeat(40),
      });
      expect(inv1.items[0].dependencies).toEqual([
        "pages/barrel.ts",
        "pages/lazy.ts",
        "pages/leaf.ts",
      ]);

      writeFileSync(
        path.join(dir, "tests/dup.spec.ts"),
        'test("duplicate", { annotation: { type: "rr-id", description: "nn_1" } }, async () => {});\n',
      );
      const inv2 = generateTestInventory({
        rootDir: dir,
        repositoryId: "org/repo",
        commitRevision: "7".repeat(40),
      });
      const diff = compareInventories(inv1, inv2);
      expect(diff.duplicates).toEqual([
        { side: "after", id: "nn_1", count: 2 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
