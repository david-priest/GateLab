// Which gating applies to a file, and where an edit of a gate on it goes (architecture note
// 2026-12-12, pattern 3: STRAT-1, STRAT-3, REND-3 and the other findings of a view that read the
// live tree, or edited the shared gate, for a file gated under its own copy).
//
// Read side: a file is gated under the tree it is assigned to. When that tree is not the live one
// but of the live tree's family (the file's own copy, or its group's), the file is counted under
// that tree's gates, keyed by the live tree's populations and gates (ownTreeIdOf, gatingFor).
//
// Write side: an edit made on the plot goes to the version of the gate in scope on the viewed file
// (routeGateEdit). The reducer accepts a gate edit only as a RoutedAction, which routeGateEdit
// alone makes; App's plain dispatch is typed PlainDispatch, which does not take a gate edit, so a
// new edit path that bypasses the routing does not compile.

import type { Sample } from "../engine/sample";
import { templateOf } from "../engine/groups";
import {
  canonicalGateId,
  correspondingHierarchyId,
  fileHierarchyId,
  storeHierarchy,
  type HierarchyRef,
  type StoredHierarchy,
} from "../engine/hierarchies";
import {
  gatingKeyedByLiveTree,
  groupTreeRef,
  recomputeGating,
  recomputeOwnTreeGating,
  type Action,
  type CoreState,
  type GateEditAction,
  type GatingDerived,
} from "../store";
import { liveGateIdsInFileTree, viewedFileGates, withOwnGateMasks, workspaceTrees, type DrawnGate } from "../plots/tailoredGates";

/** Every action but a gate edit. */
export type PlainAction = Exclude<Action, GateEditAction>;
/** The dispatch App hands out: a gate edit does not compile here; it goes through routeGateEdit. */
export type PlainDispatch = (action: PlainAction) => void;

declare const routedBrand: unique symbol;
/** An action routeGateEdit has sent to the version of the gate in scope. */
export type RoutedAction = Action & { readonly [routedBrand]: true };

/** The gate-edit action types; the record fails to compile when GateEditAction gains or loses one. */
const GATE_EDIT_TYPES: Record<GateEditAction["type"], true> = {
  editGate: true,
  editGates: true,
  moveEllipse: true,
  reshapeEllipse: true,
  moveQuadrantCenter: true,
  setQuadrantCurl: true,
  setQuadrantArm: true,
  growSpiderBox: true,
  revertGateToGroup: true,
  applyGateToGroup: true,
};

export function isGateEditAction(action: Action): action is GateEditAction {
  return Object.prototype.hasOwnProperty.call(GATE_EDIT_TYPES, action.type);
}

// ---------------------------------------------------------------------------------------------
// Read side

/**
 * The tree a file is gated under when it is not the live one but of its family: the file's own
 * copy, or its group's. Null when the file follows the live tree, or its tree is of another family
 * or holds no gating.
 */
export function ownTreeIdOf(
  fileTreeId: string | null | undefined,
  activeHierarchyId: string,
  hierarchies: readonly HierarchyRef[],
  trees: Readonly<Record<string, Pick<StoredHierarchy, "root_population_id"> | undefined>>,
): string | null {
  if (!fileTreeId || fileTreeId === activeHierarchyId) return null;
  if (templateOf(fileTreeId, hierarchies)?.id !== templateOf(activeHierarchyId, hierarchies)?.id) return null;
  return trees[fileTreeId]?.root_population_id ? fileTreeId : null;
}

/** The tree a file is assigned to (the live tree when it has none of its own). */
export function fileTreeIdOf(state: Pick<CoreState, "file_hierarchies" | "hierarchies">, fileId: string): string {
  return fileHierarchyId(state.file_hierarchies[fileId], state.hierarchies);
}

/**
 * The id a live-tree population has in a file's tree: itself on the live tree; on a stored copy,
 * the population its provenance links to, or null when the copy has none.
 */
export function populationInFileTree(state: CoreState, fileTreeId: string, popId: string): string | null {
  if (fileTreeId === state.active_hierarchy_id) return popId;
  const copy = state.stored_hierarchies[fileTreeId];
  const active = state.hierarchies.find((h) => h.id === state.active_hierarchy_id);
  if (!copy || !active) return null;
  const live = storeHierarchy(active, state);
  return correspondingHierarchyId(live, popId, copy, { ...state.stored_hierarchies, [live.id]: live }, "population");
}

/**
 * A file's gating under its own tree, keyed by the live tree's populations and gates, so the plot,
 * the population tree and the gate counts show what the file's own tree selects. `liveState` is the
 * tree state being drawn (App passes the state settled after plot moves); `own` the file's own
 * tree and its gating.
 */
export function ownGatingKeyedByLiveTree(
  sample: Sample | null,
  liveState: CoreState,
  own: { tree: StoredHierarchy; gating: GatingDerived },
  populationIn: (popId: string) => string | null,
  ownGateIds: ReadonlyMap<string, string>,
): GatingDerived {
  return withOwnGateMasks(
    gatingKeyedByLiveTree(sample, liveState, own.gating, own.tree.root_population_id ?? "", populationIn),
    own.gating,
    ownGateIds,
  );
}

export interface FileGating {
  /** The file's own tree, when it is gated under one (ownTreeIdOf); null on the live tree. */
  ownTree: StoredHierarchy | null;
  /** The file's gating, keyed by the live tree's populations and gates. */
  gating: GatingDerived;
}

/**
 * The gating a file is counted under: the live tree's, or its own tree's keyed by the live tree.
 * Uncached; App keeps the same steps in memos (viewedOwnTreeId, gatingDerived, ownTreeGating,
 * viewGating).
 */
export function gatingFor(sample: Sample | null, state: CoreState, fileId: string): FileGating {
  const fileTreeId = fileTreeIdOf(state, fileId);
  const ownId = ownTreeIdOf(fileTreeId, state.active_hierarchy_id, state.hierarchies, state.stored_hierarchies);
  const ownTree = ownId ? state.stored_hierarchies[ownId] ?? null : null;
  if (!ownTree?.root_population_id) return { ownTree: null, gating: recomputeGating(sample, state) };
  return {
    ownTree,
    gating: ownGatingKeyedByLiveTree(
      sample,
      state,
      { tree: ownTree, gating: recomputeOwnTreeGating(sample, ownTree) },
      (popId) => populationInFileTree(state, fileTreeId, popId),
      liveGateIdsInFileTree(state, ownTree.id),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// Write side

/** The scope the user asked for ("Tailor for…") on a gate of a file, not yet used by an edit. */
export type PendingScope = "file" | "group";

export interface GateEditContext {
  /** The viewed file (in a pool, the clicked one); null with no file. */
  fileId: string | null;
  /** Pending scopes by scopeKey. */
  pendingScopes: Readonly<Record<string, PendingScope>>;
  /** The viewed file's drawn gates in the state routed, when the caller has them already. */
  drawn?: ReadonlyMap<string, DrawnGate>;
}

/** The viewed file's drawn gates (its own version of each live gate) in `next`. */
export function drawnGatesOf(next: CoreState, fileId: string | null): ReadonlyMap<string, DrawnGate> {
  return viewedFileGates(next, fileId ? fileTreeIdOf(next, fileId) : null);
}

/** A pending scope's key: the file, and the gate's id at the root of the copy chain. */
export function scopeKey(next: CoreState, fileId: string, gateId: string): string {
  const trees = workspaceTrees(next);
  const live = trees[next.active_hierarchy_id];
  return `${fileId}::${live ? canonicalGateId(gateId, live, trees) : gateId}`;
}

/** The scope the user asked for a gate on the viewed file and has not edited yet. */
export function pendingScopeOf(next: CoreState, context: GateEditContext, gateId: string): PendingScope | null {
  return context.fileId ? context.pendingScopes[scopeKey(next, context.fileId, gateId)] ?? null : null;
}

/**
 * Where a pending scope sends the next drag of a gate: the viewed file's copy, or its group's,
 * unless the gate is tailored there already, when the drag goes to that version anyway.
 */
export function pendingTargetOf(next: CoreState, context: GateEditContext, gateId: string): { hierarchyId: string; gateId: string } | null {
  const { fileId } = context;
  const scope = pendingScopeOf(next, context, gateId);
  if (!scope || !fileId) return null;
  const fileTreeId = fileTreeIdOf(next, fileId);
  const tailored = (context.drawn ?? drawnGatesOf(next, fileId)).get(gateId)?.tailored;
  if (tailored && (tailored.owner.kind === "file" || scope === "group")) return null;
  const groupId = next.file_groups[fileId];
  const targetId = scope === "file" ? fileTreeId : groupId ? groupTreeRef(next, groupId)?.id : undefined;
  const ref = targetId ? next.hierarchies.find((h) => h.id === targetId) : undefined;
  if (!targetId || !ref || (scope === "file" ? ref.owner_sample_id !== fileId : !ref.owner_group_id)) return null;
  const trees = workspaceTrees(next);
  const live = trees[next.active_hierarchy_id];
  const gid = live && trees[targetId] ? correspondingHierarchyId(live, gateId, trees[targetId], trees, "gate") : null;
  return gid ? { hierarchyId: targetId, gateId: gid } : null;
}

export interface RoutedGateEdit {
  action: RoutedAction;
  /** The pending scopes the edit used; the caller clears them (the gate is tailored from then on). */
  usedPendingKeys: string[];
}

/**
 * An edit made on the plot goes to the version of the gate in scope on the viewed file: a gate it
 * tailors (or its group does) to that version, in the tree that holds it (editGateIn); a gate the
 * user chose "Tailor for…" on to the file's copy or the group's, once; every other gate to the
 * live tree, which every file and group not tailoring it follows. A pool edits its clicked file's
 * solid version.
 */
export function routeGateEdit(next: CoreState, edit: GateEditAction, context: GateEditContext): RoutedGateEdit {
  const usedPendingKeys: string[] = [];
  const drawn = context.drawn ?? drawnGatesOf(next, context.fileId);
  const withDrawn: GateEditContext = { ...context, drawn };
  const elsewhere = (gateId: string): { hierarchyId: string; gateId: string } | null => {
    const pending = pendingTargetOf(next, withDrawn, gateId);
    if (pending) {
      if (context.fileId) usedPendingKeys.push(scopeKey(next, context.fileId, gateId));
      return pending;
    }
    const tailored = drawn.get(gateId)?.tailored;
    return tailored && tailored.hierarchyId !== next.active_hierarchy_id ? tailored : null;
  };
  let action: Action = edit;
  if (edit.type !== "editGates") {
    const target = elsewhere(edit.gateId);
    action = target ? { type: "editGateIn", hierarchyId: target.hierarchyId, edit: { ...edit, gateId: target.gateId } } : edit;
  } else {
    const groups = new Map<string, { gateId: string; vertices: [number, number][] }[]>();
    for (const one of edit.edits) {
      const target = elsewhere(one.gateId);
      const hierarchyId = target?.hierarchyId ?? next.active_hierarchy_id;
      const edits = groups.get(hierarchyId) ?? [];
      edits.push({ ...one, gateId: target?.gateId ?? one.gateId });
      groups.set(hierarchyId, edits);
    }
    if (groups.size) action = { type: "editGatesIn", groups: [...groups].map(([hierarchyId, edits]) => ({ hierarchyId, edits })) };
  }
  return { action: action as RoutedAction, usedPendingKeys };
}
