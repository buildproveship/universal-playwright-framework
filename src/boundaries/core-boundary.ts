import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const CORE_ENTRY_PATHS = [
  "src/index.ts",
  "src/pages",
  "src/components",
  "src/readiness",
  "src/config",
  "src/sharding",
  "src/matrix",
  "src/identity",
  "src/inventory",
  "src/local-report",
  "src/data-provider",
  "src/boundaries",
  "src/runtime-login",
  "src/test-data-restore",
] as const;

interface CoreBoundaryViolation {
  readonly file: string;
  readonly specifier: string;
  readonly reason: string;
}

export interface CoreBoundaryReport {
  readonly ok: boolean;
  readonly checkedFiles: number;
  readonly violations: readonly CoreBoundaryViolation[];
}

const FORBIDDEN_PACKAGE_PREFIXES = [
  "@buildproveship/",
  ["@release", "ready/"].join(""),
] as const;

const FORBIDDEN_SPECIFIER_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly reason: string;
}[] = [
  {
    pattern: /^@buildproveship\//,
    reason: "Core framework must not depend on @buildproveship/* packages",
  },
  {
    pattern: new RegExp(["^@release", "ready/"].join("")),
    reason: "Core framework must not depend on disallowed scoped packages",
  },
  {
    pattern: /(?:^|\/)connector(?:\/|$)/,
    reason: "Core framework must not import optional portal connector modules",
  },
  {
    pattern: /(?:^|\/)adapter\/(?:v2(?:-.+)?|imported-v1|pilot-run-guard)$/,
    reason: "Core framework must not depend on hosted pilot adapter bindings",
  },
  {
    pattern: new RegExp(["par", "tay"].join(""), "i"),
    reason: "Core framework must not reference pilot-specific modules",
  },
];

function collectCoreFiles(repoRoot: string): string[] {
  const files: string[] = [];
  const visit = (absPath: string): void => {
    if (!existsSync(absPath)) return;
    if (absPath.endsWith(".ts") || absPath.endsWith(".mts")) {
      files.push(absPath);
      return;
    }
    for (const entry of readdirSync(absPath, { withFileTypes: true })) {
      const child = path.join(absPath, entry.name);
      if (entry.isDirectory()) {
        visit(child);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".ts") || entry.name.endsWith(".mts"))
      ) {
        files.push(child);
      }
    }
  };
  for (const relative of CORE_ENTRY_PATHS) {
    visit(path.join(repoRoot, relative));
  }
  return files.sort();
}

function extractModuleSpecifiers(filePath: string, source: string): string[] {
  const sf = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specifiers;
}

function checkManifestDependencies(
  repoRoot: string,
  violations: CoreBoundaryViolation[],
): void {
  const manifestPath = path.join(repoRoot, "package.json");
  if (!existsSync(manifestPath)) return;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  for (const section of [manifest.dependencies, manifest.peerDependencies]) {
    if (!section) continue;
    for (const pkg of Object.keys(section)) {
      if (FORBIDDEN_PACKAGE_PREFIXES.some((prefix) => pkg.startsWith(prefix))) {
        violations.push({
          file: "package.json",
          specifier: pkg,
          reason:
            "Framework dependencies must not include platform or tenant packages",
        });
      }
    }
  }
}

export function auditCoreBoundary(repoRoot: string): CoreBoundaryReport {
  const violations: CoreBoundaryViolation[] = [];
  checkManifestDependencies(repoRoot, violations);
  const files = collectCoreFiles(repoRoot);
  for (const absFile of files) {
    const relFile = path.relative(repoRoot, absFile).split(path.sep).join("/");
    const source = readFileSync(absFile, "utf8");
    const specifiers = extractModuleSpecifiers(absFile, source);
    for (const specifier of specifiers) {
      const resolvedRelative = specifier.startsWith(".")
        ? path.posix.normalize(
            path.posix.join(path.posix.dirname(relFile), specifier),
          )
        : specifier;
      for (const rule of FORBIDDEN_SPECIFIER_PATTERNS) {
        if (
          rule.pattern.test(specifier) ||
          rule.pattern.test(resolvedRelative)
        ) {
          violations.push({
            file: relFile,
            specifier,
            reason: rule.reason,
          });
        }
      }
    }
  }
  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
  };
}
