import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  digest as canonicalDigest,
  sha256Hex,
} from "../validation/canonical-digest";
import {
  collectRelativeModuleSpecifiers,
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

import ts from "typescript";

function resolveRealWithinRoot(
  canonicalRoot: string,
  candidatePath: string,
): string | undefined {
  if (!existsSync(candidatePath)) return undefined;
  const realCandidate = realpathSync(candidatePath);
  const rel = path.relative(canonicalRoot, realCandidate);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    return undefined;
  }
  return rel.split(path.sep).join("/");
}

function resolveImportTarget(
  canonicalRoot: string,
  fromRelPath: string,
  specifier: string,
): string | undefined {
  const fromDir = path.dirname(path.join(canonicalRoot, fromRelPath));
  const base = path.resolve(fromDir, specifier);
  const candidates = [base];
  if (base.endsWith(".js")) {
    const stem = base.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`);
  } else if (base.endsWith(".jsx")) {
    candidates.push(`${base.slice(0, -4)}.tsx`);
  } else if (base.endsWith(".mjs")) {
    candidates.push(`${base.slice(0, -4)}.mts`);
  } else if (base.endsWith(".cjs")) {
    candidates.push(`${base.slice(0, -4)}.cts`);
  }
  candidates.push(
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    path.join(base, "index.ts"),
    path.join(base, "index.mts"),
  );
  for (const candidate of candidates) {
    const rel = resolveRealWithinRoot(canonicalRoot, candidate);
    if (rel !== undefined) {
      return rel;
    }
  }
  return undefined;
}

function collectTransitiveTsDeps(
  canonicalRoot: string,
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
      canonicalRoot,
      current.from,
      current.specifier,
    );
    if (!resolved || visited.has(resolved)) continue;
    visited.add(resolved);
    const source = readFileSync(path.join(canonicalRoot, resolved), "utf8");
    const sf = ts.createSourceFile(
      resolved,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    for (const specifier of collectRelativeModuleSpecifiers(sf)) {
      queue.push({ from: resolved, specifier });
    }
  }
  return [...visited].sort();
}

function discoverTestFiles(canonicalRoot: string): string[] {
  const found: string[] = [];
  const skip = new Set(["node_modules", "dist", ".git", "test-results"]);
  const visitedDirs = new Set<string>();
  const walk = (dir: string): void => {
    const realDir = realpathSync(dir);
    const relDir = path.relative(canonicalRoot, realDir);
    if (
      (relDir !== "" && (relDir.startsWith("..") || path.isAbsolute(relDir))) ||
      visitedDirs.has(realDir)
    ) {
      return;
    }
    visitedDirs.add(realDir);
    for (const entry of readdirSync(realDir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const abs = path.join(realDir, entry.name);
      const realEntry = realpathSync(abs);
      const relEntry = path.relative(canonicalRoot, realEntry);
      if (relEntry.startsWith("..") || path.isAbsolute(relEntry)) continue;
      if (entry.isDirectory()) {
        walk(realEntry);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".feature") || entry.name.endsWith(".spec.ts"))
      ) {
        found.push(relEntry.split(path.sep).join("/"));
      }
    }
  };
  walk(canonicalRoot);
  return found.sort();
}

function computeSourceDigest(entry: ExtractedTestIdentity): string {
  try {
    return canonicalDigest({
      sourceFormat: entry.sourceFormat,
      normalizedSource: entry.normalizedSource,
      tags: [...entry.tags].sort(),
    });
  } catch {
    return sha256Hex(entry.normalizedSource);
  }
}

function computeImplementationRevision(
  canonicalRoot: string,
  sourceDigest: string,
  dependencies: readonly string[],
): string {
  const hash = createHash("sha256").update(sourceDigest).update("\0");
  for (const dep of dependencies) {
    const safeRel = resolveRealWithinRoot(
      canonicalRoot,
      path.join(canonicalRoot, dep),
    );
    const content = safeRel
      ? readFileSync(path.join(canonicalRoot, safeRel), "utf8")
      : "";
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
  const canonicalRoot = realpathSync(options.rootDir);
  const files = options.files
    ? options.files
        .map((f) =>
          resolveRealWithinRoot(canonicalRoot, path.join(canonicalRoot, f)),
        )
        .filter((f): f is string => f !== undefined)
        .sort()
    : discoverTestFiles(canonicalRoot);
  const items: InventoryItem[] = [];

  for (const relPath of files) {
    const absPath = path.join(canonicalRoot, relPath);
    const content = readFileSync(absPath, "utf8");
    const extracted = relPath.endsWith(".feature")
      ? extractGherkinTestIdentities(relPath, content)
      : extractPlaywrightTestIdentities(relPath, content);

    for (const entry of extracted) {
      const sourceDigest = computeSourceDigest(entry);
      const dependencies =
        entry.runner === "playwright"
          ? collectTransitiveTsDeps(
              canonicalRoot,
              relPath,
              entry.relativeImports,
            )
          : [
              ...(options.stepDependencies?.[relPath] ??
                options.stepDependencies?.["*"] ??
                []),
            ].sort();
      const implementationRevision = computeImplementationRevision(
        canonicalRoot,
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
