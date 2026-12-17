// barcodeImportNewTree.ts — a barcode scheme imported into a new tree rather than into the tree
// in view (David, 2026-12-16: import the scheme as a new tree named by the user, to compare it
// with the tree already in the workspace). The tree is made as the Trees dialog's New makes one,
// its own All events, and the strategy merges under that root; the new tree becomes current and
// the tree the user was on is left as it is.

import { coreReducer, type CoreState } from "./store";
import { emptyHierarchyTree, newHierarchyId, type StoredHierarchy } from "./engine/hierarchies";
import type { Gate, PopulationMap } from "./engine/models";

/** What buildBarcodeGating returns for importGating. */
export interface ImportedStrategy {
  gates: Record<string, Gate>;
  gate_order: string[];
  populations: PopulationMap;
  root_population_id: string;
}

/**
 * The state with a new tree named `name` (its own All events, with the event count of the tree in
 * view), made current, and `strategy` merged under its root. The caller adopts it as one undo
 * entry (adoptStrategy). Null when the tree could not be added or made current.
 */
export function importedIntoNewTree(state: CoreState, name: string, strategy: ImportedStrategy): { next: CoreState; treeId: string } | null {
  const tree: StoredHierarchy = {
    id: newHierarchyId(), name, gates: {}, gate_order: [], selected_pop_ids: [], active_population_id: null,
    ...emptyHierarchyTree(state.root_population_id ? state.populations[state.root_population_id]?.event_count ?? null : null),
  };
  tree.active_population_id = tree.root_population_id;
  let next = coreReducer(state, { type: "addHierarchyFamily", template: tree });
  if (next === state) return null;
  next = coreReducer(next, { type: "makeCurrentHierarchy", id: tree.id });
  if (next.active_hierarchy_id !== tree.id || !tree.root_population_id) return null;
  next = coreReducer(next, {
    type: "importGating",
    gates: strategy.gates,
    gate_order: strategy.gate_order,
    populations: strategy.populations,
    root_population_id: strategy.root_population_id,
    mode: "merge",
    attachTo: tree.root_population_id,
  });
  return { next, treeId: tree.id };
}
