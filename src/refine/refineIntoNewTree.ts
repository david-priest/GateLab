// refineIntoNewTree.ts — Refine gates applied to a new tree rather than to the current one
// (David, 2026-12-16: save the refined gates as a new tree named by the user). The current tree is
// copied as the Trees dialog's Duplicate copies it, the copy made current, and the refined gates
// moved in the copy only; the original tree and its files' tailoring are left as they are.

import { coreReducer, currentHierarchyId, duplicateHierarchyFamily, type Action, type CoreState, type GateEditAction } from "../store";

/** A refined gate's new vertices, under the live tree's gate id. */
export interface RefineEdit {
  gateId: string;
  vertices: [number, number][];
}

/**
 * The state with the current tree copied under `name` (duplicateHierarchyFamily, with each
 * group's tree and each file's copy), the copy current, and `edits` made in it, each sent where
 * `route` sends a hand edit on the plot (the viewed file's tailoring of a gate included). The
 * caller adopts it as one undo entry (adoptStrategy). Null when the live tree is not the current
 * tree itself, whose gate ids the edits name, or when the tree cannot be copied.
 */
export function refinedIntoNewTree(
  state: CoreState,
  name: string,
  edits: readonly RefineEdit[],
  route: (next: CoreState, edit: GateEditAction) => Action = (_next, edit) => edit,
): CoreState | null {
  const treeId = currentHierarchyId(state);
  if (state.active_hierarchy_id !== treeId) return null;
  const copy = duplicateHierarchyFamily(state, treeId, name);
  if (!copy) return null;
  let next = coreReducer(state, { type: "addHierarchyFamily", template: copy.template, copies: copy.copies });
  next = coreReducer(next, { type: "makeCurrentHierarchy", id: copy.template.id });
  if (next.active_hierarchy_id !== copy.template.id) return null;
  const moved = edits.flatMap((edit) => {
    const gateId = copy.gateIds[edit.gateId];
    return gateId ? [{ gateId, vertices: edit.vertices.map(([x, y]) => [x, y] as [number, number]) }] : [];
  });
  if (moved.length) next = coreReducer(next, route(next, { type: "editGates", edits: moved }));
  return next;
}
