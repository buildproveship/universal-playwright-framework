import { randomBytes } from "node:crypto";
import { STABLE_ID_PATTERN } from "../validation/feature-types";
import type { ExtractedTestIdentity } from "./extract";

export interface IdConflictIssue {
  readonly code: "duplicate-id" | "copied-id";
  readonly id: string;
  readonly locations: readonly string[];
  readonly message: string;
}

export interface ProjectIdValidationResult {
  readonly valid: boolean;
  readonly issues: readonly IdConflictIssue[];
}

export interface UnstableIdAdoptionItem {
  readonly unstableId: string;
  readonly path: string;
  readonly line: number;
  readonly title: string;
  readonly runner: "cucumber" | "playwright";
  readonly suggestedId: string;
}

export interface IdAllocator {
  allocate(input: {
    readonly path: string;
    readonly title: string;
    readonly runner: "cucumber" | "playwright";
  }): Promise<string>;
}

export function validateProjectTestIds(
  entries: readonly ExtractedTestIdentity[],
): ProjectIdValidationResult {
  const byId = new Map<string, ExtractedTestIdentity[]>();
  for (const entry of entries) {
    if (!entry.declared) continue;
    const list = byId.get(entry.id) ?? [];
    list.push(entry);
    byId.set(entry.id, list);
  }

  const issues: IdConflictIssue[] = [];
  for (const [id, matches] of byId.entries()) {
    if (matches.length <= 1) continue;
    const locations = matches
      .map((item) => `${item.path}:${String(item.line)}`)
      .sort();
    const identicalContent =
      new Set(matches.map((item) => item.contentHash)).size === 1;
    issues.push({
      code: identicalContent ? "copied-id" : "duplicate-id",
      id,
      locations,
      message: identicalContent
        ? `Copied test ID '${id}' detected at ${locations.join(" and ")}. Request or mint a new ID for the copied test.`
        : `Duplicate test ID '${id}' found at ${locations.join(" and ")}. Each test must have a unique ID; request or mint a new ID.`,
    });
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

export async function mintTestId(
  options: {
    readonly prefix?: string;
    readonly allocator?: IdAllocator;
    readonly context?: {
      readonly path: string;
      readonly title: string;
      readonly runner: "cucumber" | "playwright";
    };
  } = {},
): Promise<{ readonly id: string; readonly source: "local" | "remote" }> {
  if (options.allocator) {
    const context = options.context ?? {
      path: "unknown",
      title: "untitled",
      runner: "playwright" as const,
    };
    const allocated = await options.allocator.allocate(context);
    if (!STABLE_ID_PATTERN.test(allocated)) {
      throw new Error(
        `Remote allocator returned an invalid test ID: ${allocated}`,
      );
    }
    return { id: allocated, source: "remote" };
  }
  const prefix = options.prefix ?? "rr";
  if (!STABLE_ID_PATTERN.test(prefix)) {
    throw new Error(`Invalid test ID prefix: ${prefix}`);
  }
  const id = `${prefix}_${randomBytes(8).toString("hex")}`;
  return { id, source: "local" };
}

export function buildAdoptionReport(
  entries: readonly ExtractedTestIdentity[],
  prefix = "rr",
): UnstableIdAdoptionItem[] {
  return entries
    .filter((entry) => !entry.stable)
    .map((entry) => ({
      unstableId: entry.id,
      path: entry.path,
      line: entry.line,
      title: entry.title,
      runner: entry.runner,
      suggestedId: `${prefix}_${entry.id.replace(/^unstable_/, "").slice(0, 12)}`,
    }));
}
