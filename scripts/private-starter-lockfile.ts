import { readFileSync } from "node:fs";
import { parseAllDocuments } from "yaml";

export interface PackageMetadata {
  name: string;
  version: string;
  private?: boolean;
  scripts?: Record<string, string>;
  publishConfig?: unknown;
  files?: string[];
  dependencies: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: unknown;
  engines?: Record<string, string>;
}

export interface LockMetadata {
  name: string;
  version: string;
  lockfileVersion?: number;
  requires?: boolean;
  packages: Record<string, unknown>;
}

const PACKAGE = "@buildproveship/playwright-framework";

/** Repository tooling that the starter does not use and that lives in an authenticated registry. */
const REPOSITORY_ONLY_DEV_DEPENDENCIES = new Set([
  "@pamirascent/code-governance",
]);

/** Where Node would find `name` when required from the package installed at `from` ("" is the root). */
function lockLocation(
  packages: Record<string, unknown>,
  from: string,
  name: string,
): string | undefined {
  let base = from;
  for (;;) {
    const candidate = `${base ? `${base}/` : ""}node_modules/${name}`;
    if (candidate in packages) return candidate;
    if (!base) return undefined;
    const parent = base.lastIndexOf("/node_modules/");
    base = parent === -1 ? "" : base.slice(0, parent);
  }
}

/**
 * The lock entries reachable from the starter's own dependencies (dependencies, optional and peer
 * dependencies, resolved the way Node resolves them), so `npm ci` installs nothing the starter does not
 * need. The root entry is kept; its contents are replaced by the caller.
 */
export function starterLockPackages(
  packages: Record<string, unknown>,
  rootDependencies: readonly string[],
): Record<string, unknown> {
  const reachable = new Set<string>([""]);
  const queue: [from: string, name: string][] = rootDependencies.map((name) => [
    "",
    name,
  ]);
  for (let next = queue.shift(); next; next = queue.shift()) {
    const location = lockLocation(packages, ...next);
    if (location === undefined || reachable.has(location)) continue;
    reachable.add(location);
    const entry = packages[location] as {
      readonly dependencies?: Record<string, string>;
      readonly optionalDependencies?: Record<string, string>;
      readonly peerDependencies?: Record<string, string>;
    } | null;
    for (const dependencies of [
      entry?.dependencies,
      entry?.optionalDependencies,
      entry?.peerDependencies,
    ]) {
      for (const name of Object.keys(dependencies ?? {})) {
        queue.push([location, name]);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(packages).filter(([location]) => reachable.has(location)),
  );
}

/**
 * The starter's dev dependencies and lock entries: the repository's, without its repository-only tooling
 * and without the lock entries only that tooling needed.
 */
export function starterDependencyGraph(
  original: Pick<PackageMetadata, "dependencies" | "devDependencies">,
  packages: Record<string, unknown>,
): {
  devDependencies: Record<string, string>;
  packages: Record<string, unknown>;
} {
  const devDependencies = Object.fromEntries(
    Object.entries(original.devDependencies ?? {}).filter(
      ([dependency]) => !REPOSITORY_ONLY_DEV_DEPENDENCIES.has(dependency),
    ),
  );
  return {
    devDependencies,
    packages: starterLockPackages(packages, [
      ...Object.keys(original.dependencies),
      ...Object.keys(devDependencies),
    ]),
  };
}

function splitPnpmKey(key: string): [string, string] | undefined {
  const bare = key.replace(/\(.*$/, "");
  const at = bare.lastIndexOf("@");
  if (at <= 0) return undefined;
  return [bare.slice(0, at), bare.slice(at + 1)];
}

function cleanPnpmDeps(
  deps: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!deps) return undefined;
  const result: Record<string, string> = {};
  for (const [name, ver] of Object.entries(deps)) {
    result[name] = ver.replace(/\(.*$/, "");
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Converts a committed pnpm-lock.yaml into an npm v3 lock metadata structure for offline customer starters. */
export function readPnpmLockAsNpmLock(lockPath: string): LockMetadata {
  interface PnpmDoc {
    importers?: Record<
      string,
      Record<string, Record<string, { version?: string }>>
    >;
    packages?: Record<
      string,
      {
        resolution?: { integrity?: string; tarball?: string };
        engines?: unknown;
      }
    >;
    snapshots?: Record<
      string,
      {
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      }
    >;
  }
  const docs = parseAllDocuments(readFileSync(lockPath, "utf8")).map(
    (doc) => doc.toJSON() as PnpmDoc | null,
  );
  const doc = docs.find((d) => d?.importers?.["."]?.dependencies && d.packages);
  if (!doc?.packages || !doc.importers?.["."])
    throw new Error(`${lockPath} missing importers or packages`);
  const packages: Record<string, unknown> = { "": {} };
  const snapshotGraph = doc.snapshots ?? {};
  const addEntry = (installPath: string, name: string, rawVersion: string) => {
    const version = rawVersion.replace(/\(.*$/, "");
    const pkgKey = `${name}@${version}`;
    const pkgInfo = doc.packages?.[pkgKey];
    const snapKey =
      rawVersion !== version && `${name}@${rawVersion}` in snapshotGraph
        ? `${name}@${rawVersion}`
        : Object.keys(snapshotGraph).find(
            (k) => k === pkgKey || k.startsWith(`${pkgKey}(`),
          );
    const snap = snapKey ? snapshotGraph[snapKey] : undefined;
    const shortName = name.includes("/") ? name.split("/")[1] : name;
    const resolved =
      pkgInfo?.resolution?.tarball ??
      `https://registry.npmjs.org/${name}/-/${shortName}-${version}.tgz`;
    const entry: Record<string, unknown> = {
      version,
      resolved,
    };
    if (pkgInfo?.resolution?.integrity)
      entry.integrity = pkgInfo.resolution.integrity;
    const deps = cleanPnpmDeps(snap?.dependencies);
    if (deps) entry.dependencies = deps;
    const optDeps = cleanPnpmDeps(snap?.optionalDependencies);
    if (optDeps) entry.optionalDependencies = optDeps;
    if (pkgInfo?.engines) entry.engines = pkgInfo.engines;
    packages[installPath] = entry;
  };
  const rootImporter = doc.importers["."];
  for (const section of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
  ]) {
    for (const [name, meta] of Object.entries(rootImporter[section] ?? {})) {
      if (typeof meta.version === "string")
        addEntry(`node_modules/${name}`, name, meta.version);
    }
  }
  for (const key of Object.keys(doc.packages)) {
    const parsed = splitPnpmKey(key);
    if (!parsed) continue;
    const [name, version] = parsed;
    const directPath = `node_modules/${name}`;
    const existing = packages[directPath] as { version?: string } | undefined;
    if (!existing) {
      addEntry(directPath, name, version);
    } else if (existing.version !== version) {
      addEntry(`node_modules/.pnpm/${key}/node_modules/${name}`, name, version);
    }
  }
  return { name: PACKAGE, version: "0.0.0", packages };
}
