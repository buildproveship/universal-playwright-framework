import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import canonicalize from "canonicalize";
import ts from "typescript";
import {
  extractGherkinTestIdentities,
  extractPlaywrightTestIdentities,
  type ExtractedTestIdentity,
} from "../identity/extract";

export interface InventoryItem {
  readonly id: string;
  readonly stable: boolean;
  readonly title: string;
  readonly suite: string;
  readonly path: string;
  readonly line: number;
  readonly endLine?: number;
  readonly runner: "cucumber" | "playwright";
  readonly sourceFormat: "gherkin" | "typescript";
  readonly tags: readonly string[];
  readonly sourceDigest: string;
  readonly implementationRevision: string;
  readonly dependencies: readonly string[];
}

export interface TestInventory {
  readonly schemaVersion: 1;
  readonly repositoryId: string;
  readonly commitRevision: string;
  readonly items: readonly InventoryItem[];
  readonly adoptionRequired: readonly string[];
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function resolveImportTarget(
  rootDir: string,
  fromRelPath: string,
  specifier: string,
): string | undefined {
  const fromDir = path.dirname(path.join(rootDir, fromRelPath));
  const base = path.resolve(fromDir, specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.mts`,
    path.join(base, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const rel = path.relative(rootDir, candidate).split(path.sep).join("/");
      if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
        return rel;
      }
    }
  }
  return undefined;
}

function collectTransitiveTsDeps(
  rootDir: string,
  entryRelPath: string,
  initialSpecifiers: readonly string[],
): string[] {
  const visited = new Set<string>();
  const queue: { from: string; specifier: string }[] = initialSpecifiers.map(
    (specifier) => ({ from: entryRelPath, specifier }),
  );
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    const resolved = resolveImportTarget(
      rootDir,
      current.from,
      current.specifier,
    );
    if (!resolved || visited.has(resolved)) continue;
    visited.add(resolved);
    const source = readFileSync(path.join(rootDir, resolved), "utf8");
    const sf = ts.createSourceFile(
      resolved,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    for (const stmt of sf.statements) {
      if (
        ts.isImportDeclaration(stmt) &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        stmt.moduleSpecifier.text.startsWith(".")
      ) {
        queue.push({ from: resolved, specifier: stmt.moduleSpecifier.text });
      }
    }
  }
  return [...visited].sort();
}

function discoverTestFiles(rootDir: string): string[] {
  const found: string[] = [];
  const skip = new Set(["node_modules", "dist", ".git", "test-results"]);
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".feature") || entry.name.endsWith(".spec.ts"))
      ) {
        found.push(path.relative(rootDir, abs).split(path.sep).join("/"));
      }
    }
  };
  walk(rootDir);
  return found.sort();
}

function computeSourceDigest(entry: ExtractedTestIdentity): string {
  const payload = canonicalize({
    sourceFormat: entry.sourceFormat,
    normalizedSource: entry.normalizedSource,
    tags: [...entry.tags].sort(),
  });
  return sha256(payload ?? entry.normalizedSource);
}

function computeImplementationRevision(
  rootDir: string,
  sourceDigest: string,
  dependencies: readonly string[],
): string {
  const hash = createHash("sha256").update(sourceDigest).update("\0");
  for (const dep of dependencies) {
    const abs = path.join(rootDir, dep);
    const content = existsSync(abs) ? readFileSync(abs, "utf8") : "";
    hash.update(dep).update("\0").update(content).update("\0");
  }
  return hash.digest("hex");
}

export function generateTestInventory(options: {
  readonly rootDir: string;
  readonly files?: readonly string[];
  readonly repositoryId: string;
  readonly commitRevision: string;
  readonly stepDependencies?: Readonly<Record<string, readonly string[]>>;
}): TestInventory {
  const files = options.files
    ? [...options.files].sort()
    : discoverTestFiles(options.rootDir);
  const items: InventoryItem[] = [];

  for (const relPath of files) {
    const absPath = path.join(options.rootDir, relPath);
    const content = readFileSync(absPath, "utf8");
    const extracted = relPath.endsWith(".feature")
      ? extractGherkinTestIdentities(relPath, content)
      : extractPlaywrightTestIdentities(relPath, content);

    for (const entry of extracted) {
      const sourceDigest = computeSourceDigest(entry);
      const dependencies =
        entry.runner === "playwright"
          ? collectTransitiveTsDeps(
              options.rootDir,
              relPath,
              entry.relativeImports,
            )
          : [
              ...(options.stepDependencies?.[relPath] ??
                options.stepDependencies?.["*"] ??
                []),
            ].sort();
      const implementationRevision = computeImplementationRevision(
        options.rootDir,
        sourceDigest,
        dependencies,
      );
      items.push({
        id: entry.id,
        stable: entry.stable,
        title: entry.title,
        suite: entry.suite,
        path: entry.path,
        line: entry.line,
        ...(entry.endLine !== undefined ? { endLine: entry.endLine } : {}),
        runner: entry.runner,
        sourceFormat: entry.sourceFormat,
        tags: entry.tags,
        sourceDigest,
        implementationRevision,
        dependencies,
      });
    }
  }

  return {
    schemaVersion: 1,
    repositoryId: options.repositoryId,
    commitRevision: options.commitRevision,
    items,
    adoptionRequired: items
      .filter((item) => !item.stable)
      .map((item) => item.id),
  };
}
