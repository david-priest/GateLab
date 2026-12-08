// currentTrees.ts — the trees a plot of the current tree may read. A workspace may hold several
// trees; one is the current tree, and every file is gated with it, each through its own tailoring
// of it. A plot made on another tree names populations that tree holds: they are not looked for
// in the current tree, by provenance or by name, so the plot says which tree it is from rather
// than drawing a population of the current tree that happens to share the name.

import { figureHierarchies } from "../engine/figure";
import type { StoredHierarchy } from "../engine/hierarchies";
import { templateOf } from "../engine/groups";
import { currentHierarchyId, type CoreState } from "../store";

/**
 * The current tree, its groups' trees and its files' copies, live or parked, by id, and the tree
 * of each file, by `fileTreeIds`; another tree that no file is gated with is left out.
 */
export function currentTreeHierarchies(state: CoreState, fileTreeIds: readonly string[] = []): Record<string, StoredHierarchy> {
  const current = currentHierarchyId(state);
  const onFiles = new Set(fileTreeIds);
  return Object.fromEntries(Object.entries(figureHierarchies(state))
    .filter(([id]) => onFiles.has(id) || (templateOf(id, state.hierarchies)?.id ?? id) === current));
}

/** The name of the tree, not the current one, whose populations include `populationId`; null for none. */
export function otherTreeOf(state: CoreState, populationId: string): string | null {
  const current = currentHierarchyId(state);
  for (const [id, tree] of Object.entries(figureHierarchies(state))) {
    if (!tree.populations[populationId]) continue;
    const template = templateOf(id, state.hierarchies);
    if ((template?.id ?? id) !== current) return template?.name ?? tree.name;
  }
  return null;
}
