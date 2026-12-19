import type { InventoryItem, TestInventory } from "./digest";

export type InventoryChangeKind =
  "new" | "changed" | "renamed_or_moved" | "unchanged" | "removed";

export interface InventoryDiffEntry {
  readonly id: string;
  readonly change: InventoryChangeKind;
  readonly before?: InventoryItem;
  readonly after?: InventoryItem;
}

interface InventoryDuplicateId {
  readonly side: "before" | "after";
  readonly id: string;
  readonly count: number;
}

export interface InventoryComparison {
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly entries: readonly InventoryDiffEntry[];
  readonly counts: Readonly<Record<InventoryChangeKind, number>>;
  readonly duplicates: readonly InventoryDuplicateId[];
}

function indexInventoryItems(
  items: readonly InventoryItem[],
  side: "before" | "after",
): {
  readonly byId: Map<string, InventoryItem>;
  readonly duplicates: InventoryDuplicateId[];
} {
  const byId = new Map<string, InventoryItem>();
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const duplicates = Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, count]) => ({ side, id, count }));
  return { byId, duplicates };
}

export function compareInventories(
  before: TestInventory,
  after: TestInventory,
): InventoryComparison {
  const indexedBefore = indexInventoryItems(before.items, "before");
  const indexedAfter = indexInventoryItems(after.items, "after");
  const beforeById = indexedBefore.byId;
  const afterById = indexedAfter.byId;
  const allIds = Array.from(
    new Set([...beforeById.keys(), ...afterById.keys()]),
  ).sort();

  const counts: Record<InventoryChangeKind, number> = {
    new: 0,
    changed: 0,
    renamed_or_moved: 0,
    unchanged: 0,
    removed: 0,
  };

  const entries: InventoryDiffEntry[] = allIds.map((id) => {
    const prev = beforeById.get(id);
    const next = afterById.get(id);
    let change: InventoryChangeKind;
    if (!prev && next) {
      change = "new";
    } else if (prev && !next) {
      change = "removed";
    } else if (prev && next) {
      if (
        prev.sourceDigest !== next.sourceDigest ||
        prev.implementationRevision !== next.implementationRevision
      ) {
        change = "changed";
      } else if (prev.path !== next.path || prev.title !== next.title) {
        change = "renamed_or_moved";
      } else {
        change = "unchanged";
      }
    } else {
      change = "unchanged";
    }
    counts[change] += 1;
    return {
      id,
      change,
      ...(prev ? { before: prev } : {}),
      ...(next ? { after: next } : {}),
    };
  });

  return {
    beforeRevision: before.commitRevision,
    afterRevision: after.commitRevision,
    entries,
    counts,
    duplicates: [...indexedBefore.duplicates, ...indexedAfter.duplicates],
  };
}
