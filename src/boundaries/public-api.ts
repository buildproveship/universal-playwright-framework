import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export interface PublicApiSurfaceSpec {
  readonly schemaVersion: 1;
  readonly requiredPeerDependencies: Readonly<Record<string, string>>;
  readonly forbiddenRuntimePrefixes: readonly string[];
  readonly exports: Readonly<Record<string, readonly string[]>>;
}

export interface PublicApiAuditResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export function verifyPublicApiSurface(
  repoRoot: string,
  spec: PublicApiSurfaceSpec,
): PublicApiAuditResult {
  const errors: string[] = [];
  const manifestPath = path.join(repoRoot, "package.json");
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: ["package.json is missing"] };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports?: Record<string, { default?: string; types?: string } | string>;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };

  for (const [dep, range] of Object.entries(spec.requiredPeerDependencies)) {
    if (manifest.peerDependencies?.[dep] !== range) {
      errors.push(
        `peerDependencies["${dep}"] must equal "${range}" (got ${String(manifest.peerDependencies?.[dep])})`,
      );
    }
    if (manifest.dependencies?.[dep] !== undefined) {
      errors.push(
        `dependencies["${dep}"] must not be installed directly when declared as peerDependency`,
      );
    }
  }

  for (const dep of Object.keys(manifest.dependencies ?? {})) {
    if (
      spec.forbiddenRuntimePrefixes.some((prefix) => dep.startsWith(prefix))
    ) {
      errors.push(`Forbidden runtime dependency declared: ${dep}`);
    }
  }

  const pkgExports = manifest.exports ?? {};
  for (const [subpath, expectedSymbols] of Object.entries(spec.exports)) {
    const target = pkgExports[subpath];
    if (!target || typeof target === "string") {
      errors.push(
        `Missing or invalid subpath export in package.json: ${subpath}`,
      );
      continue;
    }
    const defaultPath = target.default
      ? path.join(repoRoot, target.default)
      : "";
    const typesPath = target.types ? path.join(repoRoot, target.types) : "";
    if (!defaultPath || !existsSync(defaultPath)) {
      errors.push(
        `Missing built entrypoint for ${subpath}: ${String(target.default)}`,
      );
      continue;
    }
    if (!typesPath || !existsSync(typesPath)) {
      errors.push(
        `Missing built declaration file for ${subpath}: ${String(target.types)}`,
      );
      continue;
    }
    // Load the built module dynamically to verify runtime export presence without network access.
    const requireFromHere = createRequire(path.join(repoRoot, "package.json"));
    const mod = requireFromHere(defaultPath) as Record<string, unknown>;
    for (const symbol of expectedSymbols) {
      if (!(symbol in mod)) {
        errors.push(`Exported symbol "${symbol}" missing from ${subpath}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
