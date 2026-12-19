import { createHash } from "node:crypto";
import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
} from "@cucumber/gherkin";
import ts from "typescript";
import { sha256Hex } from "../validation/canonical-digest";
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
  return sha256Hex(value);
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

function isSuiteOwner(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) {
    return expr.text === "test" || expr.text === "it";
  }
  return false;
}

const SUITE_MODIFIERS = new Set([
  "parallel",
  "serial",
  "only",
  "skip",
  "fixme",
]);
const TEST_MODIFIERS = new Set(["only", "skip", "fixme", "fail"]);

function isTestCall(expr: ts.Expression): "suite" | "test" | undefined {
  if (isSuiteOwner(expr)) {
    return "test";
  }
  if (!ts.isPropertyAccessExpression(expr)) {
    return undefined;
  }
  const chain: string[] = [];
  let current: ts.Expression = expr;
  while (ts.isPropertyAccessExpression(current)) {
    chain.unshift(current.name.text);
    current = current.expression;
  }
  if (!isSuiteOwner(current)) {
    return undefined;
  }
  if (
    chain[0] === "describe" &&
    chain.slice(1).every((part) => SUITE_MODIFIERS.has(part))
  ) {
    return "suite";
  }
  if (chain.length === 1 && TEST_MODIFIERS.has(chain[0])) {
    return "test";
  }
  return undefined;
}

function stripTypeScriptComments(source: string): string {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    source,
  );
  const parts: string[] = [];
  const templateBraceDepths: number[] = [];
  let cursor = 0;
  let lastSignificant: ts.SyntaxKind | undefined;
  const regexAllowedAfter = (prev: ts.SyntaxKind | undefined): boolean => {
    if (prev === undefined) return true;
    switch (prev) {
      case ts.SyntaxKind.Identifier:
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.BigIntLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TemplateTail:
      case ts.SyntaxKind.RegularExpressionLiteral:
      case ts.SyntaxKind.CloseParenToken:
      case ts.SyntaxKind.CloseBracketToken:
      case ts.SyntaxKind.CloseBraceToken:
      case ts.SyntaxKind.PlusPlusToken:
      case ts.SyntaxKind.MinusMinusToken:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.NullKeyword:
      case ts.SyntaxKind.ThisKeyword:
      case ts.SyntaxKind.SuperKeyword:
        return false;
      default:
        return true;
    }
  };
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      (token === ts.SyntaxKind.SlashToken ||
        token === ts.SyntaxKind.SlashEqualsToken) &&
      regexAllowedAfter(lastSignificant)
    ) {
      token = scanner.reScanSlashToken();
    } else if (
      token === ts.SyntaxKind.CloseBraceToken &&
      templateBraceDepths.length > 0 &&
      templateBraceDepths[templateBraceDepths.length - 1] === 0
    ) {
      token = scanner.reScanTemplateToken(false);
      if (
        token === ts.SyntaxKind.TemplateTail ||
        token === ts.SyntaxKind.TemplateMiddle
      ) {
        templateBraceDepths.pop();
      }
    }
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      parts.push(source.slice(cursor, start));
      cursor = end;
    } else {
      if (token === ts.SyntaxKind.TemplateHead) {
        templateBraceDepths.push(0);
      } else if (
        token === ts.SyntaxKind.OpenBraceToken &&
        templateBraceDepths.length > 0
      ) {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
      } else if (
        token === ts.SyntaxKind.CloseBraceToken &&
        templateBraceDepths.length > 0
      ) {
        templateBraceDepths[templateBraceDepths.length - 1] -= 1;
      } else if (token === ts.SyntaxKind.TemplateMiddle) {
        templateBraceDepths.push(0);
      }
      if (
        token !== ts.SyntaxKind.WhitespaceTrivia &&
        token !== ts.SyntaxKind.NewLineTrivia
      ) {
        lastSignificant = token;
      }
    }
    token = scanner.scan();
  }
  parts.push(source.slice(cursor));
  return parts.join("");
}

export function collectRelativeModuleSpecifiers(sf: ts.SourceFile): string[] {
  const specs: string[] = [];
  const visitSpec = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.startsWith(".")
    ) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text.startsWith(".")
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visitSpec);
  };
  visitSpec(sf);
  return specs;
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
  const relativeImports = collectRelativeModuleSpecifiers(sf);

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
          stripTypeScriptComments(bodyRaw),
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
