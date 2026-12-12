import { createHash } from "node:crypto";
import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
} from "@cucumber/gherkin";
import ts from "typescript";
import { STABLE_ID_PATTERN } from "../validation/feature-types";

export interface ExtractedTestIdentity {
  readonly id: string;
  readonly declared: boolean;
  readonly stable: boolean;
  readonly title: string;
  readonly suite: string;
  readonly runner: "cucumber" | "playwright";
  readonly sourceFormat: "gherkin" | "typescript";
  readonly path: string;
  readonly line: number;
  readonly endLine?: number;
  readonly tags: readonly string[];
  readonly contentHash: string;
  readonly normalizedSource: string;
  readonly relativeImports: readonly string[];
}

const SCENARIO_ID_PREFIX = "@scenario-id=";
const COMMENT_ID_PATTERN = /^\/\/\s*@(?:rr|bps)-id:(\S+)$/u;

export function deriveUnstableTestId(
  filePath: string,
  suite: string,
  title: string,
  occurrence = 1,
): string {
  const digest = createHash("sha256")
    .update(`${filePath}\0${suite}\0${title}\0${String(occurrence)}`)
    .digest("hex");
  return `unstable_${digest.slice(0, 16)}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function makeParserId(): () => string {
  let next = 0;
  return () => String(++next);
}

export function extractGherkinTestIdentities(
  filePath: string,
  content: string,
): ExtractedTestIdentity[] {
  const parser = new Parser(
    new AstBuilder(makeParserId()),
    new GherkinClassicTokenMatcher(),
  );
  const document = parser.parse(content);
  const feature = document.feature;
  if (!feature) return [];

  const featureTags = feature.tags.map((tag) => tag.name);
  const results: ExtractedTestIdentity[] = [];
  const occurrenceCounts = new Map<string, number>();

  const handleScenario = (
    scenario: NonNullable<(typeof feature.children)[number]["scenario"]>,
    suiteName: string,
    ruleTags: readonly string[],
  ): void => {
    const rawTags = [
      ...featureTags,
      ...ruleTags,
      ...scenario.tags.map((t) => t.name),
    ];
    const declaredIds = scenario.tags
      .map((t) => t.name)
      .filter((name) => name.startsWith(SCENARIO_ID_PREFIX))
      .map((name) => name.slice(SCENARIO_ID_PREFIX.length))
      .filter((candidate) => STABLE_ID_PATTERN.test(candidate));

    const declaredId = declaredIds.length === 1 ? declaredIds[0] : undefined;
    const key = `${suiteName}\0${scenario.name}`;
    const occurrence = (occurrenceCounts.get(key) ?? 0) + 1;
    occurrenceCounts.set(key, occurrence);

    const id =
      declaredId ??
      deriveUnstableTestId(filePath, suiteName, scenario.name, occurrence);
    const nonIdTags = Array.from(
      new Set(rawTags.filter((tag) => !tag.startsWith(SCENARIO_ID_PREFIX))),
    ).sort();
    const stepLines = scenario.steps.map(
      (step) => `${step.keyword.trim()} ${normalizeWhitespace(step.text)}`,
    );
    const examplesLines = scenario.examples.map((ex) => {
      const headerLine = ex.tableHeader
        ? ex.tableHeader.cells
            .map((c) => normalizeWhitespace(c.value))
            .join("|")
        : "";
      const bodyLines = ex.tableBody.map((row) =>
        row.cells.map((c) => normalizeWhitespace(c.value)).join("|"),
      );
      return [headerLine, ...bodyLines].filter(Boolean).join(";");
    });
    const normalizedSource = [...stepLines, ...examplesLines].join("\n");

    results.push({
      id,
      declared: declaredId !== undefined,
      stable: declaredId !== undefined,
      title: scenario.name,
      suite: suiteName,
      runner: "cucumber",
      sourceFormat: "gherkin",
      path: filePath,
      line: scenario.location.line,
      tags: nonIdTags,
      contentHash: sha256(normalizedSource),
      normalizedSource,
      relativeImports: [],
    });
  };

  for (const child of feature.children) {
    if (child.scenario) {
      handleScenario(child.scenario, feature.name, []);
    }
    if (child.rule) {
      const ruleTags = child.rule.tags.map((t) => t.name);
      for (const ruleChild of child.rule.children) {
        if (ruleChild.scenario) {
          handleScenario(
            ruleChild.scenario,
            `${feature.name} > ${child.rule.name}`,
            ruleTags,
          );
        }
      }
    }
  }

  return results;
}

function readPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function extractAnnotationMeta(optionsNode: ts.ObjectLiteralExpression): {
  readonly rrId?: string;
  readonly tags: string[];
} {
  let rrId: string | undefined;
  const tags: string[] = [];
  const readSingleAnnotation = (obj: ts.ObjectLiteralExpression): void => {
    let typeVal: string | undefined;
    let descVal: string | undefined;
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const key = readPropertyName(prop.name);
      if (key === "type" && ts.isStringLiteral(prop.initializer)) {
        typeVal = prop.initializer.text;
      } else if (
        key === "description" &&
        ts.isStringLiteral(prop.initializer)
      ) {
        descVal = prop.initializer.text;
      }
    }
    if (typeVal === "rr-id" && descVal && STABLE_ID_PATTERN.test(descVal)) {
      rrId = descVal;
    }
  };

  for (const prop of optionsNode.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = readPropertyName(prop.name);
    if (key === "annotation") {
      if (ts.isObjectLiteralExpression(prop.initializer)) {
        readSingleAnnotation(prop.initializer);
      } else if (ts.isArrayLiteralExpression(prop.initializer)) {
        for (const el of prop.initializer.elements) {
          if (ts.isObjectLiteralExpression(el)) {
            readSingleAnnotation(el);
          }
        }
      }
    } else if (key === "tag") {
      if (ts.isStringLiteral(prop.initializer)) {
        tags.push(prop.initializer.text);
      } else if (ts.isArrayLiteralExpression(prop.initializer)) {
        for (const el of prop.initializer.elements) {
          if (ts.isStringLiteral(el)) {
            tags.push(el.text);
          }
        }
      }
    }
  }
  return { rrId, tags };
}

function readLeadingCommentId(source: string, pos: number): string | undefined {
  const ranges = ts.getLeadingCommentRanges(source, pos);
  if (!ranges) return undefined;
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const text = source.slice(ranges[i].pos, ranges[i].end).trim();
    const match = COMMENT_ID_PATTERN.exec(text);
    if (match?.[1] && STABLE_ID_PATTERN.test(match[1])) {
      return match[1];
    }
  }
  return undefined;
}

function isTestCall(expr: ts.Expression): "suite" | "test" | undefined {
  if (ts.isIdentifier(expr) && (expr.text === "test" || expr.text === "it")) {
    return "test";
  }
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
    const owner = expr.expression.text;
    const member = expr.name.text;
    if ((owner === "test" || owner === "it") && member === "describe") {
      return "suite";
    }
    if (
      (owner === "test" || owner === "it") &&
      ["only", "skip", "fixme", "fail"].includes(member)
    ) {
      return "test";
    }
  }
  return undefined;
}

export function extractPlaywrightTestIdentities(
  filePath: string,
  content: string,
): ExtractedTestIdentity[] {
  const sf = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const relativeImports: string[] = [];
  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text.startsWith(".")
    ) {
      relativeImports.push(stmt.moduleSpecifier.text);
    }
  }

  const results: ExtractedTestIdentity[] = [];
  const occurrenceCounts = new Map<string, number>();

  const visit = (node: ts.Node, suiteStack: readonly string[]): void => {
    if (ts.isCallExpression(node)) {
      const kind = isTestCall(node.expression);
      const firstArg = node.arguments.at(0);
      if (
        kind === "suite" &&
        firstArg !== undefined &&
        ts.isStringLiteral(firstArg)
      ) {
        const nextStack = [...suiteStack, firstArg.text];
        for (const arg of node.arguments.slice(1)) {
          visit(arg, nextStack);
        }
        return;
      }
      if (
        kind === "test" &&
        firstArg !== undefined &&
        ts.isStringLiteral(firstArg)
      ) {
        const title = firstArg.text;
        const suite = suiteStack.join(" > ");
        const secondArg = node.arguments.at(1);
        const callbackArg =
          secondArg !== undefined && ts.isObjectLiteralExpression(secondArg)
            ? node.arguments.at(2)
            : secondArg;
        const meta =
          secondArg !== undefined && ts.isObjectLiteralExpression(secondArg)
            ? extractAnnotationMeta(secondArg)
            : { rrId: undefined, tags: [] };

        const statementStart = ts.isExpressionStatement(node.parent)
          ? node.parent.getStart(sf)
          : node.getStart(sf);
        const declaredId =
          meta.rrId ?? readLeadingCommentId(content, statementStart);

        const key = `${suite}\0${title}`;
        const occurrence = (occurrenceCounts.get(key) ?? 0) + 1;
        occurrenceCounts.set(key, occurrence);

        const id =
          declaredId ??
          deriveUnstableTestId(filePath, suite, title, occurrence);
        const bodyRaw =
          callbackArg !== undefined
            ? content.slice(callbackArg.getStart(sf), callbackArg.getEnd())
            : "";
        const normalizedSource = normalizeWhitespace(
          bodyRaw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""),
        );
        const startLoc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        const endLoc = sf.getLineAndCharacterOfPosition(node.getEnd());

        results.push({
          id,
          declared: declaredId !== undefined,
          stable: declaredId !== undefined,
          title,
          suite,
          runner: "playwright",
          sourceFormat: "typescript",
          path: filePath,
          line: startLoc.line + 1,
          endLine: endLoc.line + 1,
          tags: [...new Set(meta.tags)].sort(),
          contentHash: sha256(normalizedSource),
          normalizedSource,
          relativeImports: [...new Set(relativeImports)].sort(),
        });
        return;
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, suiteStack);
    });
  };

  visit(sf, []);
  return results;
}
