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

/** Only the runner peer, compiler and Node types are needed outside this repository. */
const STARTER_TOOLS = new Set([
  "@cucumber/cucumber",
  "typescript",
  "@types/node",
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
    Object.entries(original.devDependencies ?? {}).filter(([dependency]) =>
      STARTER_TOOLS.has(dependency),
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
        os?: string[];
        cpu?: string[];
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
  const pending: [string, string, string, boolean][] = [];
  const addEntry = (
    installPath: string,
    name: string,
    rawVersion: string,
    optional = false,
  ) => {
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
    if (!pkgInfo?.resolution?.integrity || !snap)
      throw new Error(`Missing pinned starter package ${pkgKey}`);
    const shortName = name.includes("/") ? name.split("/")[1] : name;
    const resolved =
      pkgInfo.resolution.tarball ??
      `https://registry.npmjs.org/${name}/-/${shortName}-${version}.tgz`;
    const entry: Record<string, unknown> = {
      version,
      resolved,
    };
    entry.integrity = pkgInfo.resolution.integrity;
    const deps = cleanPnpmDeps(snap.dependencies);
    if (deps) entry.dependencies = deps;
    const optDeps = cleanPnpmDeps(snap.optionalDependencies);
    if (optDeps) entry.optionalDependencies = optDeps;
    if (pkgInfo.engines) entry.engines = pkgInfo.engines;
    if (pkgInfo.os) entry.os = pkgInfo.os;
    if (pkgInfo.cpu) entry.cpu = pkgInfo.cpu;
    if (optional) entry.optional = true;
    packages[installPath] = entry;
    for (const [child, spec] of Object.entries(snap.dependencies ?? {}))
      pending.push([installPath, child, spec, optional]);
    for (const [child, spec] of Object.entries(snap.optionalDependencies ?? {}))
      pending.push([installPath, child, spec, true]);
  };
  const rootImporter = doc.importers["."];
  for (const section of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
  ]) {
    for (const [name, meta] of Object.entries(rootImporter[section] ?? {})) {
      if (section === "devDependencies" && !STARTER_TOOLS.has(name)) continue;
      if (typeof meta.version === "string")
        addEntry(`node_modules/${name}`, name, meta.version);
    }
  }
  const clearOptionalTransitively = (
    location: string,
    seen = new Set<string>(),
  ): void => {
    if (seen.has(location)) return;
    seen.add(location);
    const entry = packages[location] as {
      optional?: boolean;
      dependencies?: Record<string, string>;
    } | null;
    if (!entry) return;
    delete entry.optional;
    for (const childName of Object.keys(entry.dependencies ?? {})) {
      const childLocation = lockLocation(packages, location, childName);
      if (childLocation) {
        clearOptionalTransitively(childLocation, seen);
      }
    }
  };

  // Hoist the first reachable version. A conflicting version belongs under
  // its requesting package, where npm and Node can actually resolve it.
  for (const [from, name, raw, optional] of pending) {
    const existing = lockLocation(packages, from, name);
    if (existing) {
      const entry = packages[existing] as {
        version: string;
        optional?: boolean;
      };
      if (entry.version === raw.split("(")[0]) {
        if (!optional && entry.optional) {
          clearOptionalTransitively(existing);
        }
        continue;
      }
    }
    addEntry(
      existing ? `${from}/node_modules/${name}` : `node_modules/${name}`,
      name,
      raw,
      optional,
    );
  }
  return { name: PACKAGE, version: "0.0.0", packages };
}
