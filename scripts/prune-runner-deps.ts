import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

interface ManifestLike {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

function pnpmStoreEntry(
  targetPath: string,
  pnpmDir: string,
): string | undefined {
  const rel = path.relative(pnpmDir, targetPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return undefined;
  }
  const firstSegment = rel.split(path.sep)[0];
  if (!firstSegment || firstSegment === "node_modules") {
    return undefined;
  }
  return firstSegment;
}

function listPackageEntries(
  dir: string,
): { readonly name: string; readonly fullPath: string }[] {
  if (!existsSync(dir)) return [];
  const entries: { readonly name: string; readonly fullPath: string }[] = [];
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    if (dirent.name === ".bin" || dirent.name === ".pnpm") continue;
    const fullPath = path.join(dir, dirent.name);
    if (dirent.name.startsWith("@") && dirent.isDirectory()) {
      for (const scoped of readdirSync(fullPath, { withFileTypes: true })) {
        entries.push({
          name: `${dirent.name}/${scoped.name}`,
          fullPath: path.join(fullPath, scoped.name),
        });
      }
    } else {
      entries.push({ name: dirent.name, fullPath });
    }
  }
  return entries;
}

function removeEmptyScopeDirs(dir: string): void {
  if (!existsSync(dir)) return;
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    if (!dirent.name.startsWith("@") || !dirent.isDirectory()) continue;
    const scopePath = path.join(dir, dirent.name);
    if (readdirSync(scopePath).length === 0) {
      rmSync(scopePath, { recursive: true, force: true });
    }
  }
}

function resolveRealPath(target: string): string | undefined {
  try {
    return realpathSync(target);
  } catch {
    return undefined;
  }
}

function pruneBinDir(
  binDir: string,
  pnpmDir: string,
  keptPnpm: ReadonlySet<string>,
): number {
  if (!existsSync(binDir)) return 0;
  let removed = 0;
  for (const name of readdirSync(binDir)) {
    const binPath = path.join(binDir, name);
    const real = resolveRealPath(binPath);
    const entry = real ? pnpmStoreEntry(real, pnpmDir) : undefined;
    if (!entry || !keptPnpm.has(entry)) {
      rmSync(binPath, { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}

/**
 * Prunes devDependencies from a pnpm-installed `node_modules` directory while
 * preserving `dependencies`, `peerDependencies` (including `@cucumber/cucumber`),
 * and hoisted `playwright` along with their resolved transitive closure.
 */
export function pruneRunnerDeps(appRoot: string): {
  readonly keptPnpmEntries: number;
  readonly removedPnpmEntries: number;
  readonly keptRoots: readonly string[];
} {
  const manifest = JSON.parse(
    readFileSync(path.join(appRoot, "package.json"), "utf8"),
  ) as ManifestLike;
  const nodeModules = path.join(appRoot, "node_modules");
  const pnpmDir = path.join(nodeModules, ".pnpm");
  if (!existsSync(pnpmDir)) {
    throw new Error(`Expected pnpm store directory at ${pnpmDir}`);
  }
  const realPnpmDir = realpathSync(pnpmDir);

  const requiredRoots = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ];
  const rootSet = new Set<string>(requiredRoots);
  if (existsSync(path.join(nodeModules, "playwright"))) {
    rootSet.add("playwright");
  }

  const keptPnpm = new Set<string>();
  const queue: string[] = [];

  for (const pkgName of rootSet) {
    const pkgPath = path.join(nodeModules, ...pkgName.split("/"));
    try {
      lstatSync(pkgPath);
    } catch {
      throw new Error(`Required runtime package is missing: ${pkgName}`);
    }
    const real = resolveRealPath(pkgPath);
    if (!real) {
      throw new Error(
        `Required runtime package cannot be resolved: ${pkgName}`,
      );
    }
    const entry = pnpmStoreEntry(real, realPnpmDir);
    if (!entry) {
      throw new Error(
        `Required runtime package does not resolve inside .pnpm: ${pkgName}`,
      );
    }
    queue.push(entry);
  }

  while (queue.length > 0) {
    const entry = queue.shift();
    if (!entry || keptPnpm.has(entry)) continue;
    keptPnpm.add(entry);
    const innerNodeModules = path.join(pnpmDir, entry, "node_modules");
    for (const child of listPackageEntries(innerNodeModules)) {
      const real = resolveRealPath(child.fullPath);
      if (!real) continue;
      const targetEntry = pnpmStoreEntry(real, realPnpmDir);
      if (targetEntry && !keptPnpm.has(targetEntry)) {
        queue.push(targetEntry);
      }
    }
  }

  let removedPnpmEntries = 0;
  for (const dirent of readdirSync(pnpmDir, { withFileTypes: true })) {
    if (dirent.name === "node_modules" || dirent.name === "lock.yaml") {
      continue;
    }
    if (!keptPnpm.has(dirent.name)) {
      rmSync(path.join(pnpmDir, dirent.name), { recursive: true, force: true });
      removedPnpmEntries += 1;
    }
  }

  const hoistedDir = path.join(pnpmDir, "node_modules");
  for (const child of listPackageEntries(hoistedDir)) {
    const real = resolveRealPath(child.fullPath);
    const entry = real ? pnpmStoreEntry(real, realPnpmDir) : undefined;
    if (!entry || !keptPnpm.has(entry)) {
      rmSync(child.fullPath, { recursive: true, force: true });
    }
  }
  removeEmptyScopeDirs(hoistedDir);
  pruneBinDir(path.join(hoistedDir, ".bin"), realPnpmDir, keptPnpm);

  for (const child of listPackageEntries(nodeModules)) {
    if (
      child.name === ".modules.yaml" ||
      child.name === ".pnpm-workspace-state-v1.json"
    ) {
      continue;
    }
    if (!rootSet.has(child.name)) {
      rmSync(child.fullPath, { recursive: true, force: true });
    }
  }
  removeEmptyScopeDirs(nodeModules);
  pruneBinDir(path.join(nodeModules, ".bin"), realPnpmDir, keptPnpm);

  for (const pkgName of rootSet) {
    const pkgPath = path.join(nodeModules, ...pkgName.split("/"));
    if (!resolveRealPath(pkgPath)) {
      throw new Error(
        `Required runtime package failed post-prune check: ${pkgName}`,
      );
    }
  }

  return {
    keptPnpmEntries: keptPnpm.size,
    removedPnpmEntries,
    keptRoots: [...rootSet].sort(),
  };
}

if (require.main === module) {
  const { positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
  });
  const targetRoot = path.resolve(positionals[0] ?? process.cwd());
  const result = pruneRunnerDeps(targetRoot);
  process.stdout.write(
    `Pruned runner node_modules: kept ${String(result.keptPnpmEntries)} .pnpm entries, removed ${String(result.removedPnpmEntries)} dev entries (${String(result.keptRoots.length)} root packages).\n`,
  );
}
