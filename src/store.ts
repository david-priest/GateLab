// store.ts — gate/population state (a useReducer core) + derived-stats recompute.
// Mirrors GateLabR's rv$ reactive values and the app.R handlers:
//   gate_list_click → selected_gate_id ; pop_tree_click → active_population_id
//   *_toggle_select → selected_gate_ids / selected_pop_ids (no re-render / scroll reset)
// Counts/percentages come from applyGatingStrategy (gate_engine.R) on gating-space data.

import { isFiniteEllipse } from "./plots/ellipseHandles";
import {
  newGate,
  newQuadrantGate,
  newGateRef,
  newPopulation,
  newRootPopulation,
  linkChildToParent,
  sortPopulationTree,
  sortPopulationTreeAlpha,
  nextGateColor,
  removePopulationReparentChildren,
  wouldCreateCycle,
  type Gate,
  type GateProvenance,
  type GateRef,
  type PopulationMap,
  type Vertex,
  type GateSpace,
  type GateTransforms,
  type QuadrantArms,
  type QuadrantCurl,
  type RectangleBounds,
  withExplicitRectangleBounds,
  validArms,
  cloneArms,
  spiderBox,
} from "./engine/models";
import {
  applyGatingStrategy,
  computeGateCounts,
  computeGateMasks,
  createGateMaskMemo,
  gateMaskKey,
  pickPopColorSlot,
  ensurePopColorSlots,
  type GateMaskMemo,
  type GatingReuse,
  type MaskMap,
  type GateCount,
  type GateMaskCache,
} from "./engine/populations";
import { mergeGatingStrategies, type GatingImportMode } from "./engine/gatingMerge";
import { populationTreeOrder } from "./engine/populations";
import { DEFAULT_HIERARCHY_ID, DEFAULT_HIERARCHY_NAME, storeHierarchy, selectionAcrossHierarchies, correspondingHierarchyId, canonicalGateId, type HierarchyRef, type StoredHierarchy, isCopyRef, fileHierarchyId, cloneHierarchyTree, newHierarchyId, hierarchyColour } from "./engine/hierarchies";
import { syncLockedCopy, gateGeometryEquals, copyInStepOnTemplateChannels, copyOnOwnChannels, withGeometryOf, type TemplateTree } from "./engine/templateSync";
import { onChannels } from "./engine/tailoredImport";
import { isHexColor } from "./engine/palettes";
import type { Sample } from "./engine/sample";
import type { GateAssayData } from "./engine/gates";
import { newestResult, withRetainedMasks } from "./gatingMaskRetention";
import { realignFlowJoVertices } from "./engine/flowjoGrid";
import { withEditRecord } from "./gating/cytofGateTransforms";

export interface CoreState {
  gates: Record<string, Gate>;
  gate_order: string[];
  populations: PopulationMap;
  root_population_id: string | null;
  active_population_id: string | null;
  selected_gate_id: string | null;
  selected_pop_ids: string[];
  selected_gate_ids: string[];
  gate_version: number;
  /** Persisted population names/order changed without changing any event memberships. */
  tree_version: number;
  /**
   * Every population hierarchy in menu order. The active one's tree is the live
   * `populations` / `root_population_id` / `active_population_id` / `selected_pop_ids`; the
   * others are parked in `stored_hierarchies`. Every hierarchy owns its gate table.
   */
  hierarchies: HierarchyRef[];
  active_hierarchy_id: string;
  stored_hierarchies: Record<string, StoredHierarchy>;
  /**
   * Which tree each file is gated under, by file id. A file with no entry, or one naming a tree
   * that no longer exists, is gated under the first hierarchy. Kept here rather than beside the
   * sample list so that Undo restores it together with the copies it points at.
   */
  file_hierarchies: Record<string, string>;
  /** Named sets of files, each with a working tree of its own between the tree and the files. */
  groups: WorkspaceGroup[];
  /** File id → group id, for files in a group. */
  file_groups: Record<string, string>;
  undo: Snapshot[];
  redo: Snapshot[];
}

export interface WorkspaceGroup {
  id: string;
  name: string;
  /** The group's colour, once chosen or once the groups are reordered; else it takes the palette's by position. */
  colour?: string;
}

/** A group's colour: its own, else the palette's for its position. */
export function groupColour(groups: readonly WorkspaceGroup[], index: number): string {
  const own = groups[index]?.colour;
  return own && /^#[0-9a-f]{6}$/i.test(own) ? own : hierarchyColour(index);
}

interface Snapshot {
  gates: Record<string, Gate>;
  gate_order: string[];
  populations: PopulationMap;
  root_population_id: string | null;
  active_population_id: string | null;
  selected_gate_id: string | null;
  selected_gate_ids: string[];
  selected_pop_ids: string[];
  hierarchies: HierarchyRef[];
  active_hierarchy_id: string;
  stored_hierarchies: Record<string, StoredHierarchy>;
  file_hierarchies: Record<string, string>;
  /** Named sets of files, each with a working tree of its own between the tree and the files. */
  groups: WorkspaceGroup[];
  /** File id → group id, for files in a group. */
  file_groups: Record<string, string>;
  /** Whether moving between this snapshot and the adjacent history state changes memberships. */
  affects_gating: boolean;
}

const MAX_UNDO = 20;

export function initialCoreState(): CoreState {
  return {
    gates: {},
    gate_order: [],
    populations: {},
    root_population_id: null,
    active_population_id: null,
    selected_gate_id: null,
    selected_pop_ids: [],
    selected_gate_ids: [],
    gate_version: 0,
    tree_version: 0,
    hierarchies: [{ id: DEFAULT_HIERARCHY_ID, name: DEFAULT_HIERARCHY_NAME }],
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
    stored_hierarchies: {},
    file_hierarchies: {},
    groups: [],
    file_groups: {},
    undo: [],
    redo: [],
  };
}

/** Only assignments that name a listed hierarchy mean anything; the rest read as unassigned. */
function knownAssignments(assignments: Record<string, string>, hierarchies: readonly HierarchyRef[]): Record<string, string> {
  const known = new Set(hierarchies.map((h) => h.id));
  return Object.fromEntries(Object.entries(assignments).filter(([, id]) => known.has(id)));
}

/** Whether two states hold the same gates, trees and file assignments, whatever is selected. */
export function sameGatingStructure(a: CoreState, b: CoreState): boolean {
  return a.gates === b.gates && a.gate_order === b.gate_order && a.populations === b.populations
    && a.root_population_id === b.root_population_id && a.hierarchies === b.hierarchies
    && a.active_hierarchy_id === b.active_hierarchy_id && a.stored_hierarchies === b.stored_hierarchies
    && a.file_hierarchies === b.file_hierarchies && a.groups === b.groups && a.file_groups === b.file_groups;
}

/** `after`, built from `before` through several steps, recorded as one undo entry. */
function withOneUndoEntry(before: CoreState, after: CoreState): CoreState {
  return {
    ...after,
    ...pushUndo(before),
    gate_version: Math.max(after.gate_version, before.gate_version + 1),
  };
}

function snapshot(s: CoreState, affectsGating = true): Snapshot {
  return {
    gates: s.gates,
    gate_order: s.gate_order,
    populations: s.populations,
    root_population_id: s.root_population_id,
    active_population_id: s.active_population_id,
    selected_gate_id: s.selected_gate_id,
    selected_gate_ids: s.selected_gate_ids,
    selected_pop_ids: s.selected_pop_ids,
    hierarchies: s.hierarchies,
    active_hierarchy_id: s.active_hierarchy_id,
    stored_hierarchies: s.stored_hierarchies,
    file_hierarchies: s.file_hierarchies,
    groups: s.groups,
    file_groups: s.file_groups,
    affects_gating: affectsGating,
  };
}

/** The active hierarchy as a stored record, for parking it before another becomes live. */
function parkActiveHierarchy(s: CoreState): StoredHierarchy {
  const ref = s.hierarchies.find((h) => h.id === s.active_hierarchy_id) ?? { id: s.active_hierarchy_id, name: DEFAULT_HIERARCHY_NAME };
  return storeHierarchy(ref, s);
}

/** The same hierarchy with no owner, lock or source: a tree of its own. */
function unlinkedRef<T extends HierarchyRef>(hierarchy: T): T {
  const { owner_sample_id: _o, owner_group_id: _og, structure_locked: _l, source_hierarchy_id: _s, source_gate_ids: _g, source_population_ids: _p, ...rest } = hierarchy;
  void _o; void _og; void _l; void _s; void _g; void _p;
  return rest as T;
}

/**
 * The gates a file switched on for tailoring, by the file's copy's own gate ids: tailored for the
 * file from the moment the switch is on, before any drag has moved them, and kept where they are
 * when the tree moves. Held on the copy's record, never on a gate, since every field of a gate
 * counts as its geometry (templateSync.geometryOf). Saved with the workspace as part of the record.
 */
export function switchedOnGateIds(ref: HierarchyRef | StoredHierarchy | undefined): readonly string[] {
  return (ref as { tailored_gate_ids?: readonly string[] } | undefined)?.tailored_gate_ids ?? [];
}

/** `ref` with its switched-on gates set to `ids`, the field left out when there are none. */
function withSwitchedOn<T extends HierarchyRef | StoredHierarchy>(ref: T, ids: readonly string[]): T {
  const { tailored_gate_ids: _old, ...rest } = ref as T & { tailored_gate_ids?: readonly string[] };
  void _old;
  return (ids.length ? { ...rest, tailored_gate_ids: [...new Set(ids)] } : rest) as T;
}

/**
 * A copy brought in step with what it follows (syncLockedCopy), with each gate the file switched
 * on kept as the copy had it: a switched-on gate is the file's own, and the tree moving does not
 * move it, whether or not a drag has moved it yet.
 */
function keepSwitchedOn(before: StoredHierarchy, synced: StoredHierarchy): StoredHierarchy {
  const ids = switchedOnGateIds(before).filter((id) => before.gates[id] && synced.gates[id]);
  if (!ids.length) return synced;
  const gates = { ...synced.gates };
  for (const id of ids) gates[id] = before.gates[id];
  return withSwitchedOn({ ...synced, gates }, switchedOnGateIds(before));
}

function hierarchyRefFromStored(hierarchy: StoredHierarchy): HierarchyRef {
  return {
    ...(switchedOnGateIds(hierarchy).length ? { tailored_gate_ids: [...switchedOnGateIds(hierarchy)] } : {}),
    id: hierarchy.id,
    name: hierarchy.name,
    ...(hierarchy.owner_sample_id ? { owner_sample_id: hierarchy.owner_sample_id } : {}),
    ...(hierarchy.owner_group_id ? { owner_group_id: hierarchy.owner_group_id } : {}),
    ...(hierarchy.structure_locked !== undefined ? { structure_locked: hierarchy.structure_locked } : {}),
    ...(hierarchy.source_hierarchy_id ? { source_hierarchy_id: hierarchy.source_hierarchy_id } : {}),
    ...(hierarchy.source_gate_ids ? { source_gate_ids: { ...hierarchy.source_gate_ids } } : {}),
    ...(hierarchy.source_population_ids ? { source_population_ids: { ...hierarchy.source_population_ids } } : {}),
  };
}

/**
 * A polygon or rectangle with new vertices. A FlowJo grid polygon's FlowJo vertices follow them,
 * one per vertex (flowjoGrid.ts, realignFlowJoVertices): adding or deleting a vertex left the two
 * lists of different lengths, which a saved workspace refuses.
 */
function withVertices(g: Extract<Gate, { vertices: Vertex[] }>, vertices: Vertex[]): Gate {
  if (!g.flowjo_vertices) return { ...g, vertices };
  const flowjo = realignFlowJoVertices(g, vertices);
  const { flowjo_vertices: _dropped, ...rest } = g;
  void _dropped;
  return flowjo ? { ...rest, vertices, flowjo_vertices: flowjo } : { ...rest, vertices };
}

/** Push an undo snapshot, clear redo (call before a structural change). */
function pushUndo(s: CoreState, affectsGating = true): Pick<CoreState, "undo" | "redo"> {
  return { undo: [snapshot(s, affectsGating), ...s.undo].slice(0, MAX_UNDO), redo: [] };
}

/** The edits of one gate's geometry that editGateIn carries to a tree that is not live. */
export type GateEditAction = Extract<Action, {
  type: "editGate" | "editGates" | "moveEllipse" | "reshapeEllipse" | "moveQuadrantCenter" | "setQuadrantCurl" | "setQuadrantArm" | "growSpiderBox" | "revertGateToGroup" | "applyGateToGroup";
}>;

export type Action =
  | { type: "newWorkspace" }
  | { type: "loadSample"; nEvents: number }
  /** Every gate, population and hierarchy goes, as one undo entry; the files stay. */
  | { type: "clearGating"; nEvents: number }
  | {
      type: "addGate";
      gateType: "polygon" | "rectangle";
      xChannel: string;
      yChannel: string;
      /** vertices already in the gate's own space (see `space`) */
      vertices: Vertex[];
      labelOffset?: [number, number];
      name: string;
      /** The gate's id, when the caller needs to know it before dispatching; a fresh one otherwise. */
      gateId?: string;
      /** `notName` also makes the population of the parent's events the gate leaves out, in the same step. */
      createPop?: { name: string; parentId: string; notName?: string };
      /** Coordinate space the vertices are straight in; omitted = the sample's legacy default. */
      space?: GateSpace;
      /** Transform each axis was drawn under. Required when `space` is "display". */
      transforms?: GateTransforms;
      /** A rectangle's edge rule; omitted = half-open, Gating-ML's rule for a drawn rectangle. */
      bounds?: RectangleBounds;
      /** Set when an agent made the gate; a drawn gate has none. */
      provenance?: GateProvenance;
    }
  /**
   * Several new gates (and their populations) as one Undo step: a bisector's two ranges. Each is
   * exactly an `addGate`, applied in order; only the undo history is shared.
   */
  | { type: "addGates"; gates: Extract<Action, { type: "addGate" }>[] }
  | {
      type: "addEllipse";
      xChannel: string;
      yChannel: string;
      /** Centre and per-axis radii, already in the gate's own space (see `space`). */
      mean: [number, number];
      radii: [number, number];
      labelOffset?: [number, number];
      name: string;
      createPop?: { name: string; parentId: string };
      space?: GateSpace;
      transforms?: GateTransforms;
      provenance?: GateProvenance;
    }
  | {
      type: "addQuadrant";
      xChannel: string;
      yChannel: string;
      /** center already in the gate's own space (see `space`) */
      center: [number, number];
      prefix: string;
      parentId: string;
      space?: GateSpace;
      transforms?: GateTransforms;
      /** Bent arms beyond the crosshair; absent for a straight one. */
      curl?: QuadrantCurl;
      /** Four leaning arms (a spider quadrant), in the gate's own space; never with `curl`. */
      arms?: QuadrantArms;
      /** Short axis labels for the four population names, e.g. the marker rather than "Marker (Detector)". */
      xLabel?: string;
      yLabel?: string;
      /** The four population names in quadrant order, Q1 to Q4; built from the labels when absent. */
      names?: [string, string, string, string];
      provenance?: GateProvenance;
    }
  | { type: "setQuadrantCurl"; gateId: string; curl: QuadrantCurl | null; record?: GateTransforms } // bend or straighten the arms
  /** Lean one arm of a spider quadrant: its end moves along its own edge to `end`'s place there, in the gate's own space. */
  | { type: "setQuadrantArm"; gateId: string; arm: keyof QuadrantArms; end: [number, number]; record?: GateTransforms }
  /** Grow a spider quadrant's box about its centre, no arm turning, until it holds `box` ([x0, x1, y0, y1], gate space). */
  | { type: "growSpiderBox"; gateId: string; box: [number, number, number, number]; record?: GateTransforms }
  | { type: "addPopulation"; name: string; parentId: string; gateRefs: GateRef[] }
  | { type: "setActivePopulation"; popId: string }
  /** The lists' one selection: the active row (or selected gate) and the other highlighted rows with it. */
  | { type: "selectPopulations"; activeId: string; popIds: readonly string[] }
  | { type: "selectGates"; gateId: string | null; gateIds: readonly string[] }
  | { type: "selectGate"; gateId: string | null }
  | { type: "toggleGateSelect"; gateId: string; checked: boolean }
  | { type: "togglePopSelect"; popId: string; checked: boolean }
  | { type: "renameGate"; gateId: string; name: string }
  /** A gate's colour, `#rrggbb`, on the tree and on every copy's version of it: display only, as one undo entry. */
  | { type: "setGateColour"; gateId: string; colour: string }
  /** `quadrant` (0 to 3, Q1 to Q4) moves one of a quadrant gate's four labels instead of the gate label. */
  /**
   * Place a gate's label, or one quadrant label of a quadrant gate. The placement is the gate's
   * own wherever it is drawn: it reaches every tree whose gate descends from the same original,
   * so the Gating, Illustration and Layout tabs show one placement. `hierarchyId` names the
   * tree the gate id belongs to; the active tree by default.
   */
  | { type: "moveGateLabel"; gateId: string; labelOffset: [number, number]; quadrant?: number; hierarchyId?: string }
  | { type: "editGate"; gateId: string; vertices: [number, number][]; record?: GateTransforms } // dragged poly/rect vertices (gating space)
  /** Several gates' vertices at once, as one undo step: the border snap after a pan or stretch. */
  | { type: "editGates"; edits: { gateId: string; vertices: [number, number][]; record?: GateTransforms }[] }
  | { type: "moveEllipse"; gateId: string; mean: [number, number]; record?: GateTransforms } // ellipse translation (gate space)
  | { type: "reshapeEllipse"; gateId: string; mean: [number, number]; covariance: [[number, number], [number, number]]; record?: GateTransforms } // handle drag (gate space)
  | { type: "moveQuadrantCenter"; gateId: string; center: [number, number]; record?: GateTransforms } // dragged crosshair (gating space)
  | { type: "renamePopulation"; popId: string; name: string }
  /** Several populations renamed at once, by id, as one undo step. */
  | { type: "renamePopulations"; names: Record<string, string> }
  /** A population's own colour ("#rrggbb"), or null to go back to its slot's colour. */
  | { type: "setPopulationColor"; popId: string; color: string | null }
  | { type: "setPopulationGateRefs"; popId: string; gateRefs: GateRef[] }
  | {
      type: "movePopulation";
      popId: string;
      targetId: string;
      placement: "before" | "inside" | "after";
    }
  | {
      /** Move several populations together, keeping their relative tree order. */
      type: "movePopulations";
      popIds: string[];
      targetId: string;
      placement: "before" | "inside" | "after";
    }
  /** Option-drag: the same populations, subtrees and gate references included, copied where a move would put them. */
  | { type: "copyPopulations"; popIds: string[]; targetId: string; placement: "before" | "inside" | "after" }
  | {
      type: "editPopulation";
      popId: string;
      name: string;
      parentId: string;
      gateRefs: GateRef[];
    }
  | { type: "deletePopulations"; popIds: string[] }
  | { type: "bulkRenamePopulations"; mapping: Record<string, string> } // by current name → new name
  | {
      type: "bulkEditPopulations";
      updates: { popId: string; name: string; gateRefs: GateRef[] }[];
    }
  | { type: "moveSelectedPopulations"; popIds: string[]; parentId: string }
  | { type: "setPopSelection"; popIds: string[] }
  | {
      /** Add a hierarchy holding this tree and make it the active one. */
      type: "addHierarchy";
      id: string;
      name: string;
      populations: PopulationMap;
      root_population_id: string;
      /** The hierarchy's own gates, which every reference in the tree must resolve in; none by default. */
      gates?: Record<string, Gate>;
      gate_order?: string[];
      owner_sample_id?: string;
      structure_locked?: boolean;
      source_hierarchy_id?: string;
      source_gate_ids?: Record<string, string>;
      source_population_ids?: Record<string, string>;
    }
  | {
      /** Add several complete hierarchy copies atomically and make one of them active. */
      type: "addHierarchyCopies";
      copies: StoredHierarchy[];
      activeHierarchyId: string;
      keepBrowsingPosition?: boolean;
      /** Files to gate under the new copies, in the same undo entry. */
      assignments?: Record<string, string>;
      /** Record no undo entry: a copy made only to view a file in "this file only" mode. */
      silent?: boolean;
    }
  /** `silent` records no undo entry: viewing a file is navigation, not an edit. */
  | { type: "switchHierarchy"; id: string; silent?: boolean }
  | { type: "revertGateToGroup"; gateId: string }
  /** The group's template takes this gate's geometry from the live copy; every other copy that
   *  followed the template's gate follows the new geometry. FlowJo's "apply to group", one gate. */
  | { type: "applyGateToGroup"; gateId: string }
  /**
   * A gate edit made on a tree that is not live: the viewed file's own copy, or its group's, while
   * edits otherwise go to the tree. The edit runs on that tree as if it were live, so what follows
   * it follows; the live tree, the selection and the edit target stay. One undo entry.
   */
  | { type: "editGateIn"; hierarchyId: string; edit: GateEditAction }
  /** One drag may move linked ranges in different scopes; all owner edits share one undo entry. */
  | { type: "editGatesIn"; groups: { hierarchyId: string; edits: { gateId: string; vertices: [number, number][]; record?: GateTransforms }[] }[] }
  /**
   * A gate's tailoring switch for one file. On: the gate is the file's own from now, in its copy
   * (made beforehand), whether or not it has moved yet. Off: it takes the coordinates it follows
   * again, or with `share` gives them to what it follows first (Use for); a copy left with nothing
   * tailored and nothing switched on goes, and the file follows its source. One undo entry.
   * `gateId` is the live tree's gate; the copy's own gate is found by provenance.
   */
  | { type: "setGateTailored"; fileId: string; gateId: string; on: boolean; share?: boolean }
  /** The template takes every gate's geometry from this copy, and every file of the group goes
   *  back on the template: one tree for everyone, nothing tailored. One undo entry. */
  | { type: "promoteCopyToTemplate"; copyId: string }
  | {
      type: "replaceHierarchyCopies";
      copies: StoredHierarchy[];
      /** Copies that do not exist yet, added before the replacement, in the same undo entry. */
      added?: StoredHierarchy[];
      assignments?: Record<string, string>;
    }
  /**
   * Which tree each file is gated under: a merge, null unassigning a file. A copy whose owner
   * this moves to another tree, and that no tree derives from, has no purpose and is dropped
   * in the same step; if it was live, the owner's new tree becomes live. `silent` records no
   * undo entry, for bookkeeping such as removing files.
   */
  | { type: "assignFileHierarchies"; assignments: Record<string, string | null>; silent?: boolean }
  /**
   * Files removed from the workspace: their tree assignments go, and so does every copy they own
   * (a tailoring no file is gated under, whose owner a saved workspace would not find). Bookkeeping,
   * not an edit: no undo entry, and the history loses those copies too, so an Undo or Redo cannot
   * bring back a tree whose file is gone.
   */
  | { type: "removeFiles"; fileIds: string[] }
  | { type: "setHierarchyStructureLocked"; id: string; locked: boolean }
  /** A file's copy leaves its group: a tree of its own, structure editable, provenance dropped. */
  | { type: "unlinkHierarchy"; id: string }
  | { type: "renameHierarchy"; id: string; name: string }
  | { type: "deleteHierarchy"; id: string }
  /**
   * Make a tree the current one: every file is gated with it from now on, each with its own
   * tailoring of that tree where it has any, and the tree it leaves keeps the tailoring it had.
   * One undo entry.
   */
  | { type: "makeCurrentHierarchy"; id: string }
  /**
   * Add a tree, with any group trees and file copies that belong to it, without making it
   * current: a new tree, a duplicate (duplicateHierarchyFamily) or a suggested one.
   */
  | { type: "addHierarchyFamily"; template: StoredHierarchy; copies?: StoredHierarchy[] }
  /**
   * Delete a tree with every group tree and file copy that belongs to it. The last tree stays;
   * deleting the current tree makes the first of the others current. One undo entry.
   */
  | { type: "deleteHierarchyFamily"; id: string }
  | { type: "duplicateSelectedPopulations"; popIds: string[] }
  | { type: "deleteGates"; gateIds: string[] }
  | { type: "clearGateSelection" }
  | { type: "clearPopSelection" }
  | { type: "sortGatesAlpha" }
  | { type: "sortPopulationsAlpha" }
  | {
      type: "importGating";
      gates: Record<string, Gate>;
      gate_order: string[];
      populations: PopulationMap;
      root_population_id: string;
      mode?: GatingImportMode;
      /** In merge mode, the current population the imported root's children attach under. */
      attachTo?: string;
      /** Compensation lives outside CoreState; discard unsafe gate-only undo when its space changed. */
      clearHistory?: boolean;
    }
  | {
      type: "loadWorkspace";
      gates: Record<string, Gate>;
      gate_order: string[];
      populations: PopulationMap;
      root_population_id: string | null;
      active_population_id: string | null;
      selected_gate_id: string | null;
      /** Absent in a workspace saved before hierarchies existed: it holds the one default. */
      hierarchies?: HierarchyRef[];
      active_hierarchy_id?: string;
      stored_hierarchies?: StoredHierarchy[];
      file_hierarchies?: Record<string, string>;
      groups?: WorkspaceGroup[];
      file_groups?: Record<string, string>;
    }
  /** A group with its working tree (a locked copy of the live template), and its first files. */
  | { type: "addGroup"; id: string; name: string; fileIds: string[] }
  | { type: "renameGroup"; id: string; name: string }
  /** The groups in this order (ids not named keep their place at the end); each keeps the colour it had. */
  | { type: "reorderGroups"; ids: string[] }
  | { type: "setGroupColour"; id: string; colour: string }
  /** Files into a group, or out of every group (null). A tailored copy keeps its coordinates; a copy with nothing tailored goes. */
  | { type: "setFileGroup"; fileIds: string[]; groupId: string | null }
  /** The group goes; its files follow the tree, their own tailoring kept. */
  | { type: "deleteGroup"; id: string }
  /** Every gate of a copy takes its source's coordinates again; copies following it follow along. */
  | { type: "revertCopyToSource"; id: string }
  /**
   * Each file follows the tree it names again (file → that tree), as one undo entry: it goes on
   * that tree, its copy dropped -- unless its copy follows that tree on channels of its own (the
   * file labels a detector differently from the tree's file; copyOnOwnChannels), when the copy
   * stays and takes the tree's coordinates (revertCopyToSource). On the tree itself such a file
   * held no event on that detector: the tree's gates name a channel it does not have.
   */
  | { type: "followSourceAgain"; assignments: Record<string, string> }
  /**
   * A strategy proposal the user accepted: `next`, built from `base` by the proposal's steps on
   * reducer copies (proposals/strategyProposal.ts), installed as one undo entry, so the gates are
   * the ones previewed. Nothing changes when the gating has moved since `base`.
   */
  | { type: "adoptStrategy"; base: CoreState; next: CoreState }
  | { type: "undo" }
  | { type: "redo" };

/**
 * How an action reaches a hierarchy's structure-locked copies, one entry per action type, so a new
 * action does not compile until it is classed:
 * - "structure": changes the tree's structure. On a structure-locked tree it is routed to the tree
 *   it follows (routeAdditionToTemplate), and it reaches the locked copies (propagateToLockedCopies).
 * - "geometry": changes a gate's geometry, or the tree's order, and reaches the locked copies.
 * - "local": reaches no copy. A label move reaches its gate's family itself (moveGateLabel),
 *   copies and originals alike, not only the locked copies.
 */
export type ActionPropagation = "structure" | "geometry" | "local";
export const ACTION_PROPAGATION: Readonly<Record<Action["type"], ActionPropagation>> = {
  newWorkspace: "local",
  loadSample: "local",
  clearGating: "local",
  addGate: "structure",
  addGates: "local",
  addEllipse: "structure",
  addQuadrant: "structure",
  setQuadrantCurl: "geometry",
  setQuadrantArm: "geometry",
  growSpiderBox: "geometry",
  addPopulation: "structure",
  setActivePopulation: "local",
  selectPopulations: "local",
  selectGates: "local",
  selectGate: "local",
  toggleGateSelect: "local",
  togglePopSelect: "local",
  renameGate: "structure",
  setGateColour: "local",
  moveGateLabel: "local",
  editGate: "geometry",
  editGates: "geometry",
  moveEllipse: "geometry",
  reshapeEllipse: "geometry",
  moveQuadrantCenter: "geometry",
  renamePopulation: "structure",
  renamePopulations: "structure",
  setPopulationColor: "structure",
  setPopulationGateRefs: "structure",
  movePopulation: "structure",
  movePopulations: "structure",
  copyPopulations: "structure",
  editPopulation: "structure",
  deletePopulations: "structure",
  bulkRenamePopulations: "structure",
  bulkEditPopulations: "structure",
  moveSelectedPopulations: "structure",
  setPopSelection: "local",
  addHierarchy: "local",
  addHierarchyCopies: "local",
  switchHierarchy: "local",
  revertGateToGroup: "local",
  applyGateToGroup: "local",
  editGateIn: "local",
  editGatesIn: "local",
  setGateTailored: "local",
  promoteCopyToTemplate: "local",
  replaceHierarchyCopies: "local",
  assignFileHierarchies: "local",
  removeFiles: "local",
  setHierarchyStructureLocked: "local",
  unlinkHierarchy: "local",
  renameHierarchy: "local",
  deleteHierarchy: "local",
  makeCurrentHierarchy: "local",
  addHierarchyFamily: "local",
  deleteHierarchyFamily: "local",
  duplicateSelectedPopulations: "structure",
  deleteGates: "structure",
  clearGateSelection: "local",
  clearPopSelection: "local",
  sortGatesAlpha: "geometry",
  sortPopulationsAlpha: "geometry",
  importGating: "structure",
  loadWorkspace: "local",
  addGroup: "local",
  renameGroup: "local",
  reorderGroups: "local",
  setGroupColour: "local",
  setFileGroup: "local",
  deleteGroup: "local",
  revertCopyToSource: "local",
  followSourceAgain: "local",
  adoptStrategy: "local",
  undo: "local",
  redo: "local",
};

const actionsOfClass = (...classes: ActionPropagation[]) =>
  new Set((Object.keys(ACTION_PROPAGATION) as Action["type"][]).filter((type) => classes.includes(ACTION_PROPAGATION[type])));

const LOCKED_STRUCTURE_ACTIONS = actionsOfClass("structure");

/**
 * Edits to a hierarchy that reach its structure-locked copies: everything that changes the
 * tree's structure, and every change of a gate's geometry.
 */
const PROPAGATED_ACTIONS = actionsOfClass("structure", "geometry");

/**
 * The factor a spider quadrant's arm ends move out by, about its centre, for its box to hold `box`
 * ([x0, x1, y0, y1], gate space): 1 when it holds it already, or for a gate without arms.
 */
export function spiderBoxGrowth(gate: Gate, box: readonly [number, number, number, number]): number {
  if (gate.gate_type !== "quadrant" || !gate.arms) return 1;
  const [x0, x1, y0, y1] = spiderBox(gate.arms);
  const [cx, cy] = gate.center;
  const [bx0, bx1, by0, by1] = box;
  const ratio = (want: number, have: number) => (Number.isFinite(want) && have > 0 ? want / have : 1);
  const s = Math.max(1, ratio(cx - bx0, cx - x0), ratio(bx1 - cx, x1 - cx), ratio(cy - by0, cy - y0), ratio(by1 - cy, y1 - cy));
  return Number.isFinite(s) ? s : 1;
}

export function coreReducer(state: CoreState, action: Action): CoreState {
  const next = reduceCore(state, action);
  if (next === state || !PROPAGATED_ACTIONS.has(action.type)) return next;
  return propagateToLockedCopies(state, next);
}

/**
 * Group-gate propagation. After an edit to the active hierarchy, every file-owned copy that is
 * locked to it and was in step with it before the edit is brought in step with it after: the
 * structure follows, and each gate's geometry follows unless that copy had tailored it
 * (engine/templateSync.ts). Editing a copy never reaches its template or its siblings.
 */
function propagateToLockedCopies(before: CoreState, after: CoreState): CoreState {
  if (after.active_hierarchy_id !== before.active_hierarchy_id || !before.root_population_id || !after.root_population_id) return after;
  if (after.gates === before.gates && after.gate_order === before.gate_order && after.populations === before.populations) return after;
  const was = { gates: before.gates, gate_order: before.gate_order, populations: before.populations, root_population_id: before.root_population_id };
  const now = { gates: after.gates, gate_order: after.gate_order, populations: after.populations, root_population_id: after.root_population_id };
  const stored_hierarchies = { ...after.stored_hierarchies };
  let touched = false;
  // A group's tree follows the template, and the group's files' copies follow the group's tree in
  // turn: each synced copy is a source in its own right, so the sync runs down the chain.
  const follow = (sourceId: string, sourceWas: TemplateTree, sourceNow: TemplateTree): void => {
    for (const ref of after.hierarchies) {
      if (ref.source_hierarchy_id !== sourceId || ref.structure_locked !== true || !isCopyRef(ref)) continue;
      const stored = stored_hierarchies[ref.id];
      if (!stored) continue;
      const syncedRaw = syncLockedCopy(stored, sourceWas, sourceNow);
      if (!syncedRaw) continue;
      const synced = keepSwitchedOn(stored, syncedRaw);
      stored_hierarchies[ref.id] = synced;
      touched = true;
      if (stored.root_population_id && synced.root_population_id) {
        follow(ref.id, { ...stored, root_population_id: stored.root_population_id }, { ...synced, root_population_id: synced.root_population_id });
      }
    }
  };
  follow(after.active_hierarchy_id, was, now);
  if (!touched) return after;
  const hierarchies = after.hierarchies.map((h) => (stored_hierarchies[h.id] && stored_hierarchies[h.id] !== after.stored_hierarchies[h.id] ? hierarchyRefFromStored(stored_hierarchies[h.id]) : h));
  return { ...after, stored_hierarchies, hierarchies, tree_version: after.tree_version + 1 };
}

/**
 * Drop every copy whose owner file is now assigned to another tree and that no tree derives
 * from: a tailored copy nobody is gated under has no purpose, and left behind it showed in the
 * menu as a file's second tree. A copy still being someone's source is kept. When the live tree
 * is one of them, the owner's new tree becomes live first. History is the caller's business.
 */
function dropOrphanCopies(state: CoreState): CoreState {
  const assigned = state.file_hierarchies;
  // Only within one tree: a file's copy of a tree that is not the current one is that tree's
  // tailoring for the file, kept for when the tree is made current again (makeCurrentHierarchy).
  const orphans = state.hierarchies.filter((h) =>
    h.owner_sample_id !== undefined &&
    assigned[h.owner_sample_id] !== undefined &&
    assigned[h.owner_sample_id] !== h.id &&
    familyOf(state, assigned[h.owner_sample_id]) === familyOf(state, h.id) &&
    !state.hierarchies.some((other) => other.source_hierarchy_id === h.id));
  if (!orphans.length) return state;
  const orphanIds = new Set(orphans.map((h) => h.id));
  let next = state;
  if (orphanIds.has(next.active_hierarchy_id)) {
    const owner = next.hierarchies.find((h) => h.id === next.active_hierarchy_id)?.owner_sample_id;
    const wanted = owner ? assigned[owner] : undefined;
    const to = wanted && !orphanIds.has(wanted) && next.hierarchies.some((h) => h.id === wanted)
      ? wanted
      : next.hierarchies.find((h) => !orphanIds.has(h.id))?.id;
    if (to) next = reduceCore(next, { type: "switchHierarchy", id: to });
  }
  for (const id of orphanIds) next = reduceCore(next, { type: "deleteHierarchy", id });
  return next;
}

/**
 * `state` without the files `fileIds`: their assignments dropped, and every copy one of them owns
 * deleted. When the live tree is such a copy, the tree it follows becomes live first. A tree that
 * followed a deleted copy keeps its gates as a tree of its own (deleteHierarchy). History is the
 * caller's business.
 */
function withoutFiles(state: CoreState, fileIds: ReadonlySet<string>): CoreState {
  let next = state;
  if (Object.keys(state.file_hierarchies).some((id) => fileIds.has(id))) {
    next = { ...next, file_hierarchies: Object.fromEntries(Object.entries(state.file_hierarchies).filter(([id]) => !fileIds.has(id))) };
  }
  const owned = new Set(next.hierarchies
    .filter((h) => h.owner_sample_id !== undefined && fileIds.has(h.owner_sample_id))
    .map((h) => h.id));
  if (!owned.size) return next;
  if (owned.has(next.active_hierarchy_id)) {
    const source = next.hierarchies.find((h) => h.id === next.active_hierarchy_id)?.source_hierarchy_id;
    const to = source && !owned.has(source) && next.hierarchies.some((h) => h.id === source)
      ? source
      : next.hierarchies.find((h) => !owned.has(h.id))?.id;
    if (to) next = reduceCore(next, { type: "switchHierarchy", id: to });
  }
  for (const id of owned) next = reduceCore(next, { type: "deleteHierarchy", id });
  return next;
}

/** Every tree stored, then `activeId` made live again, selections trimmed to what it holds. */
function withTrees(state: CoreState, all: Record<string, StoredHierarchy>, activeId: string): CoreState {
  const live = all[activeId];
  const stored_hierarchies = { ...all };
  delete stored_hierarchies[activeId];
  return {
    ...state,
    hierarchies: state.hierarchies.map((h) => (all[h.id] ? hierarchyRefFromStored(all[h.id]) : h)),
    active_hierarchy_id: activeId,
    stored_hierarchies,
    gates: live.gates,
    gate_order: live.gate_order,
    populations: live.populations,
    root_population_id: live.root_population_id,
    active_population_id: live.active_population_id && live.populations[live.active_population_id]
      ? live.active_population_id
      : live.root_population_id,
    selected_pop_ids: live.selected_pop_ids.filter((id) => live.populations[id]),
    selected_gate_id: state.selected_gate_id && live.gates[state.selected_gate_id] ? state.selected_gate_id : null,
    selected_gate_ids: state.selected_gate_ids.filter((id) => live.gates[id]),
  };
}

/** A template went from `before` to `after`: store it, and bring every copy that followed it along. */
function resyncGroup(
  all: Record<string, StoredHierarchy>,
  before: StoredHierarchy,
  after: StoredHierarchy,
): Record<string, StoredHierarchy> {
  let next = { ...all, [after.id]: after };
  if (!before.root_population_id || !after.root_population_id) return next;
  const was = { gates: before.gates, gate_order: before.gate_order, populations: before.populations, root_population_id: before.root_population_id };
  const now = { gates: after.gates, gate_order: after.gate_order, populations: after.populations, root_population_id: after.root_population_id };
  for (const tree of Object.values(all)) {
    if (tree.source_hierarchy_id !== before.id || !tree.structure_locked || !isCopyRef(tree)) continue;
    const synced = syncLockedCopy(tree, was, now);
    // A group's tree that moved is a source in its own right: its files' copies follow it.
    if (synced) next = resyncGroup(next, tree, keepSwitchedOn(tree, synced));
  }
  return next;
}

/**
 * Why a copy's gate coordinates cannot become its template's (promoteCopyToTemplate), or null when
 * they can: it is no structure-locked copy with a template, its template is a file's copy itself
 * (flatten first), or its structure is not the template's -- on the template's channels, so the
 * copy of a file that labels a detector differently is promoted as any other is.
 */
export function promoteRefusal(state: CoreState, copyId: string): "not-a-copy" | "copy-of-a-copy" | "other-structure" | null {
  const copyRef = state.hierarchies.find((h) => h.id === copyId);
  if (!copyRef || !isCopyRef(copyRef) || !copyRef.structure_locked || !copyRef.source_hierarchy_id) return "not-a-copy";
  const templateRef = state.hierarchies.find((h) => h.id === copyRef.source_hierarchy_id);
  if (!templateRef) return "not-a-copy";
  if (templateRef.owner_sample_id) return "copy-of-a-copy";
  const parked = parkActiveHierarchy(state);
  const all = { ...state.stored_hierarchies, [parked.id]: parked };
  const copy = all[copyId];
  const template = all[templateRef.id];
  if (!copy?.root_population_id || !template?.root_population_id) return "not-a-copy";
  return copyInStepOnTemplateChannels(copy, { ...template, root_population_id: template.root_population_id }) ? null : "other-structure";
}

/**
 * Each file on the tree `assignments` names for it, as followSourceAgain describes; undo is the
 * caller's. Unchanged when nothing moves.
 */
function followSourceAgain(state: CoreState, assignments: Record<string, string>): CoreState {
  let next = state;
  const assign: Record<string, string> = {};
  for (const [fileId, sourceId] of Object.entries(assignments)) {
    const treeId = fileHierarchyId(next.file_hierarchies[fileId], next.hierarchies);
    const ref = next.hierarchies.find((h) => h.id === treeId);
    if (ref?.owner_sample_id === fileId && ref.source_hierarchy_id === sourceId) {
      const parked = parkActiveHierarchy(next);
      const all = { ...next.stored_hierarchies, [parked.id]: parked };
      const copy = all[ref.id];
      const source = all[sourceId];
      if (copy && source?.root_population_id && copyOnOwnChannels(copy, { ...source, root_population_id: source.root_population_id })) {
        next = reduceCore(next, { type: "revertCopyToSource", id: ref.id });
        continue;
      }
    }
    assign[fileId] = sourceId;
  }
  if (Object.keys(assign).length) next = reduceCore(next, { type: "assignFileHierarchies", assignments: assign });
  return next;
}

/** The live copy and the template it follows directly, when the live tree is such a copy. */
function liveCopyAndTemplate(state: CoreState): { copy: StoredHierarchy; template: StoredHierarchy; all: Record<string, StoredHierarchy> } | null {
  const ref = state.hierarchies.find((h) => h.id === state.active_hierarchy_id);
  if (!ref || !isCopyRef(ref) || !ref.structure_locked || !ref.source_hierarchy_id) return null;
  const templateRef = state.hierarchies.find((h) => h.id === ref.source_hierarchy_id);
  if (!templateRef || templateRef.owner_sample_id) return null;
  const parked = parkActiveHierarchy(state);
  const all = { ...state.stored_hierarchies, [parked.id]: parked };
  const template = all[templateRef.id];
  if (!template?.root_population_id || !parked.root_population_id) return null;
  return { copy: parked, template, all };
}

function invertMap(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(map).map(([a, b]) => [b, a]));
}

/** The template a tree belongs to, walking up through copies of either kind. */
function templateOfRef(state: CoreState, id: string): HierarchyRef | null {
  let cur = state.hierarchies.find((h) => h.id === id) ?? null;
  const seen = new Set<string>();
  while (cur && isCopyRef(cur) && cur.source_hierarchy_id && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = state.hierarchies.find((h) => h.id === cur!.source_hierarchy_id) ?? null;
  }
  return cur;
}

/** The tree a hierarchy belongs to: itself, or for a group's tree or a file's copy the tree it follows. */
function familyOf(state: CoreState, id: string): string {
  return templateOfRef(state, id)?.id ?? id;
}

/**
 * The current tree: the one every file is gated with, each through its own tailoring where it
 * has any. A workspace may hold several trees; the others are kept with their tailoring until one
 * of them is made current (makeCurrentHierarchy).
 */
export function currentHierarchyId(state: Pick<CoreState, "hierarchies" | "active_hierarchy_id">): string {
  return familyOf(state as CoreState, state.active_hierarchy_id);
}

/**
 * The current tree of a workspace's gating as loadWorkspace opens it: the tree its active
 * hierarchy belongs to, the first listed when that is not listed, the default for none listed.
 */
export function openedHierarchyId(gating: { hierarchies?: HierarchyRef[]; active_hierarchy_id?: string }): string {
  const hierarchies = gating.hierarchies?.length ? gating.hierarchies : [{ id: DEFAULT_HIERARCHY_ID, name: DEFAULT_HIERARCHY_NAME }];
  const active = gating.active_hierarchy_id && hierarchies.some((h) => h.id === gating.active_hierarchy_id) ? gating.active_hierarchy_id : hierarchies[0].id;
  return currentHierarchyId({ hierarchies, active_hierarchy_id: active });
}

/** A group's working tree under the current tree; every tree has its own for each group. */
export function groupTreeRef(state: CoreState, groupId: string): HierarchyRef | undefined {
  const current = currentHierarchyId(state);
  return state.hierarchies.find((h) => h.owner_group_id === groupId && familyOf(state, h.id) === current);
}

/** A hierarchy's tree, live or parked. */
function treeOfId(state: CoreState, id: string): StoredHierarchy | null {
  const ref = state.hierarchies.find((h) => h.id === id);
  if (!ref) return null;
  if (id === state.active_hierarchy_id) return storeHierarchy(ref, state);
  return state.stored_hierarchies[id] ?? null;
}

/** A locked copy of `template` for a group, as addGroup makes one: the group's own gates under that tree. */
function groupTreeOf(template: StoredHierarchy, groupId: string, name: string): StoredHierarchy | null {
  if (!template.root_population_id) return null;
  const clone = cloneHierarchyTree(template.populations, template.root_population_id, template.gates, template.gate_order);
  return {
    id: newHierarchyId(),
    name,
    owner_group_id: groupId,
    structure_locked: true,
    source_hierarchy_id: template.id,
    source_gate_ids: invertMap(clone.gateIdMap),
    source_population_ids: invertMap(clone.idMap),
    gates: clone.gates,
    gate_order: clone.gate_order,
    populations: clone.populations,
    root_population_id: clone.root_population_id,
    active_population_id: clone.root_population_id,
    selected_pop_ids: [],
  };
}

/**
 * A duplicate of a tree with everything that belongs to it: the tree under fresh ids, and each
 * group's tree and each file's copy of it under fresh ids too, following the duplicate as the
 * originals follow the original, so the duplicate gates every file as the original does. Nothing
 * is added to the state; addHierarchyFamily takes the result. `gateIds` maps each gate of the tree
 * to its gate in the duplicate. Null for anything but a tree.
 */
export function duplicateHierarchyFamily(state: CoreState, id: string, name: string): { template: StoredHierarchy; copies: StoredHierarchy[]; gateIds: Record<string, string> } | null {
  const ref = state.hierarchies.find((h) => h.id === id);
  const source = ref && !isCopyRef(ref) ? treeOfId(state, id) : null;
  if (!ref || !source?.root_population_id) return null;
  const cloneOf = (tree: StoredHierarchy) => cloneHierarchyTree(tree.populations, tree.root_population_id!, tree.gates, tree.gate_order);
  const top = cloneOf(source);
  const template: StoredHierarchy = {
    id: newHierarchyId(),
    name: name.trim() || DEFAULT_HIERARCHY_NAME,
    gates: top.gates,
    gate_order: top.gate_order,
    populations: top.populations,
    root_population_id: top.root_population_id,
    active_population_id: (source.active_population_id && top.idMap[source.active_population_id]) || top.root_population_id,
    selected_pop_ids: [],
  };
  // Old id → what it became, so a copy made after its source is pointed at the source's duplicate.
  const made = new Map<string, { id: string; gateIdMap: Record<string, string>; idMap: Record<string, string> }>([
    [id, { id: template.id, gateIdMap: top.gateIdMap, idMap: top.idMap }],
  ]);
  const through = (map: Record<string, string> | undefined, own: Record<string, string>, theirs: Record<string, string>) =>
    Object.fromEntries(Object.entries(map ?? {}).flatMap(([o, s]) => (own[o] && theirs[s] ? [[own[o], theirs[s]]] : [])));
  const copies: StoredHierarchy[] = [];
  let pending = state.hierarchies.filter((h) => h.id !== id && isCopyRef(h) && familyOf(state, h.id) === id);
  while (pending.length) {
    const ready = pending.filter((h) => h.source_hierarchy_id && made.has(h.source_hierarchy_id));
    if (!ready.length) break;
    for (const h of ready) {
      const tree = treeOfId(state, h.id);
      const src = made.get(h.source_hierarchy_id!)!;
      // A copy with no tree, or whose own source had none, is left out, and so is what follows it.
      if (!src.id || !tree?.root_population_id) { made.set(h.id, { id: "", gateIdMap: {}, idMap: {} }); continue; }
      const c = cloneOf(tree);
      const copy: StoredHierarchy = withSwitchedOn({
        id: newHierarchyId(),
        // A copy named after the tree ("D2.fcs · Main") is named after the duplicate.
        name: h.name.endsWith(ref.name) ? `${h.name.slice(0, h.name.length - ref.name.length)}${template.name}` : h.name,
        ...(h.owner_sample_id ? { owner_sample_id: h.owner_sample_id } : {}),
        ...(h.owner_group_id ? { owner_group_id: h.owner_group_id } : {}),
        ...(h.structure_locked !== undefined ? { structure_locked: h.structure_locked } : {}),
        source_hierarchy_id: src.id,
        source_gate_ids: through(tree.source_gate_ids, c.gateIdMap, src.gateIdMap),
        source_population_ids: through(tree.source_population_ids, c.idMap, src.idMap),
        gates: c.gates,
        gate_order: c.gate_order,
        populations: c.populations,
        root_population_id: c.root_population_id,
        active_population_id: c.root_population_id,
        selected_pop_ids: [],
      }, switchedOnGateIds(tree).flatMap((g) => (c.gateIdMap[g] ? [c.gateIdMap[g]] : [])));
      copies.push(copy);
      made.set(h.id, { id: copy.id, gateIdMap: c.gateIdMap, idMap: c.idMap });
    }
    pending = pending.filter((h) => !made.has(h.id));
  }
  return { template, copies, gateIds: top.gateIdMap };
}

/** Whether a copy's every gate still has its source's coordinates. */
function copyFollows(copy: StoredHierarchy, source: StoredHierarchy): boolean {
  return Object.entries(copy.source_gate_ids ?? {}).every(([own, src]) => {
    const a = copy.gates[own], b = source.gates[src];
    return !a || !b || gateGeometryEquals(a, b);
  });
}

/**
 * Files into a group, or out of every group. A file with no copy of its own is pointed at its
 * new source: the group's tree, or the template. A file's copy is kept where it has tailored
 * something, re-based onto the new source with its ids intact (the provenance maps are rewritten
 * through the template, which every group's tree is in step with); a copy with nothing tailored
 * goes, and the file follows the new source. Membership is recorded alongside.
 */
function moveFilesToGroup(state: CoreState, fileIds: readonly string[], groupId: string | null): CoreState {
  const groupCopyRef = groupId ? groupTreeRef(state, groupId) : undefined;
  if (groupId && !groupCopyRef) return state;
  let next = state;
  const assignments: Record<string, string> = {};
  const file_groups = { ...state.file_groups };
  let hierarchies = [...state.hierarchies];
  const stored_hierarchies = { ...state.stored_hierarchies };
  let touched = false;
  for (const fileId of new Set(fileIds)) {
    const currentId = fileHierarchyId(state.file_hierarchies[fileId], state.hierarchies);
    const current = state.hierarchies.find((h) => h.id === currentId);
    const templateRef = templateOfRef(state, currentId);
    if (!current || !templateRef) continue;
    const newSource = groupCopyRef ?? templateRef;
    if (groupId) file_groups[fileId] = groupId; else delete file_groups[fileId];
    if (current.owner_sample_id !== fileId) {
      // On a source directly: point it at the new one.
      if (currentId !== newSource.id) assignments[fileId] = newSource.id;
      continue;
    }
    const copy = treeOfId(state, currentId);
    const oldSource = current.source_hierarchy_id ? treeOfId(state, current.source_hierarchy_id) : null;
    if (!copy || !oldSource || current.source_hierarchy_id === newSource.id) continue;
    if (copyFollows(copy, oldSource) && !switchedOnGateIds(current).length) {
      // Nothing tailored: the copy goes with the move; the file follows its new source.
      assignments[fileId] = newSource.id;
      continue;
    }
    // Re-base: old source gate id → template gate id → new source gate id, ids of the copy kept.
    const toTemplateGate = (id: string) => (oldSource.owner_group_id ? oldSource.source_gate_ids?.[id] ?? id : id);
    const toTemplatePop = (id: string) => (oldSource.owner_group_id ? oldSource.source_population_ids?.[id] ?? id : id);
    const newTree = treeOfId(state, newSource.id);
    const fromTemplateGate = newTree?.owner_group_id ? invertMap(newTree.source_gate_ids ?? {}) : null;
    const fromTemplatePop = newTree?.owner_group_id ? invertMap(newTree.source_population_ids ?? {}) : null;
    const source_gate_ids = Object.fromEntries(Object.entries(copy.source_gate_ids ?? {}).map(([own, src]) => {
      const t = toTemplateGate(src);
      return [own, fromTemplateGate ? fromTemplateGate[t] ?? t : t];
    }));
    const source_population_ids = Object.fromEntries(Object.entries(copy.source_population_ids ?? {}).map(([own, src]) => {
      const t = toTemplatePop(src);
      return [own, fromTemplatePop ? fromTemplatePop[t] ?? t : t];
    }));
    const rebased = { source_hierarchy_id: newSource.id, source_gate_ids, source_population_ids };
    hierarchies = hierarchies.map((h) => (h.id === copy.id ? { ...h, ...rebased } : h));
    if (stored_hierarchies[copy.id]) stored_hierarchies[copy.id] = { ...stored_hierarchies[copy.id], ...rebased };
    touched = true;
  }
  if (touched) next = { ...next, hierarchies, stored_hierarchies };
  next = { ...next, file_groups };
  if (Object.keys(assignments).length) next = reduceCore(next, { type: "assignFileHierarchies", assignments, silent: true });
  if (next === state) return state;
  return { ...next, gate_version: state.gate_version + 1, tree_version: state.tree_version + 1 };
}

/**
 * A group's trees under the trees that are not current, removed with the group. A file's copy
 * that followed one goes with it where it tailored nothing, and is otherwise re-based onto the
 * tree itself with its ids kept, as moveFilesToGroup does under the current tree.
 */
function withoutGroupTreesElsewhere(state: CoreState, groupId: string, keepId: string): CoreState {
  const elsewhere = state.hierarchies.filter((h) => h.owner_group_id === groupId && h.id !== keepId && h.id !== state.active_hierarchy_id);
  if (!elsewhere.length) return state;
  let hierarchies = state.hierarchies;
  const stored_hierarchies = { ...state.stored_hierarchies };
  const gone = new Set(elsewhere.map((h) => h.id));
  for (const groupTree of elsewhere) {
    const tree = stored_hierarchies[groupTree.id];
    const rebased = <T extends HierarchyRef>(h: T): T => {
      if (h.source_hierarchy_id !== groupTree.id) return h;
      if (!groupTree.source_hierarchy_id) return unlinkedRef(h);
      return {
        ...h,
        source_hierarchy_id: groupTree.source_hierarchy_id,
        source_gate_ids: Object.fromEntries(Object.entries(h.source_gate_ids ?? {}).map(([own, src]) => [own, tree?.source_gate_ids?.[src] ?? src])),
        source_population_ids: Object.fromEntries(Object.entries(h.source_population_ids ?? {}).map(([own, src]) => [own, tree?.source_population_ids?.[src] ?? src])),
      };
    };
    for (const h of state.hierarchies) {
      if (h.source_hierarchy_id !== groupTree.id || h.id === state.active_hierarchy_id) continue;
      const copy = stored_hierarchies[h.id];
      if (copy && tree && copyFollows(copy, tree) && !switchedOnGateIds(h).length) { gone.add(h.id); delete stored_hierarchies[h.id]; continue; }
      if (copy) stored_hierarchies[h.id] = rebased(copy);
    }
    hierarchies = hierarchies.map(rebased);
    delete stored_hierarchies[groupTree.id];
  }
  return {
    ...state,
    hierarchies: hierarchies.filter((h) => !gone.has(h.id)),
    stored_hierarchies,
    file_hierarchies: Object.fromEntries(Object.entries(state.file_hierarchies).filter(([, id]) => !gone.has(id))),
  };
}

/** The structural edits a copy passes up to its template: things added, which is where a drawn gate goes. */
const ROUTED_ADDITIONS = new Set<Action["type"]>(["addGate", "addEllipse", "addQuadrant", "addPopulation"]);

/**
 * A gate or population added while a group's or a file's copy is live goes into the template the
 * copy follows, for every file, exactly as it would with the tree as the edit target; the copy
 * then follows the template again and stays live, so the edit target holds. The structure is
 * one for every file and a copy tailors coordinates only, so the other structural edits on a
 * copy are still refused. Null when the action is not an addition or cannot be routed.
 */
function routeAdditionToTemplate(state: CoreState, action: Action): CoreState | null {
  if (!ROUTED_ADDITIONS.has(action.type)) return null;
  const live = liveCopyAndTemplate(state);
  if (!live) return null;
  const { copy, template, all } = live;
  // The parent named in the copy's ids, in the template's.
  const toSource = (popId: string): string | null => copy.source_population_ids?.[popId] ?? null;
  let routed: Action = action;
  if ((action.type === "addGate" || action.type === "addEllipse") && action.createPop) {
    const parentId = toSource(action.createPop.parentId);
    if (!parentId) return null;
    routed = { ...action, createPop: { ...action.createPop, parentId } };
  } else if (action.type === "addQuadrant" || action.type === "addPopulation") {
    const parentId = toSource(action.parentId);
    if (!parentId) return null;
    routed = { ...action, parentId };
  }
  // A population's gates, named in the copy's ids, in the template's.
  if (routed.type === "addPopulation") {
    const gateRefs = routed.gateRefs.map((ref) => {
      const gateId = copy.source_gate_ids?.[ref.gate_id];
      return gateId ? { ...ref, gate_id: gateId } : null;
    });
    if (gateRefs.some((ref) => !ref)) return null;
    routed = { ...routed, gateRefs: gateRefs as GateRef[] };
  }
  // The template live, the copy parked, the addition made and carried to every copy that
  // follows, then the copy live again with the new gate selected in its own ids.
  const stored = { ...all };
  delete stored[template.id];
  const onTemplate: CoreState = {
    ...state,
    active_hierarchy_id: template.id,
    gates: template.gates,
    gate_order: template.gate_order,
    populations: template.populations,
    root_population_id: template.root_population_id,
    active_population_id: template.active_population_id,
    selected_gate_id: null,
    selected_gate_ids: [],
    selected_pop_ids: [],
    stored_hierarchies: stored,
  };
  const added = coreReducer(onTemplate, routed);
  if (added === onTemplate) return null;
  const back = reduceCore(added, { type: "switchHierarchy", id: copy.id, silent: true });
  return { ...back, ...pushUndo(state) };
}

function reduceCore(state: CoreState, action: Action): CoreState {
  const activeHierarchy = state.hierarchies.find((hierarchy) => hierarchy.id === state.active_hierarchy_id);
  if (activeHierarchy?.structure_locked === true && LOCKED_STRUCTURE_ACTIONS.has(action.type)) {
    return routeAdditionToTemplate(state, action) ?? state;
  }
  switch (action.type) {
    case "newWorkspace":
      return {
        ...initialCoreState(),
        // Consumers key expensive derived state to this revision. Keep it monotonic so an
        // empty replacement workspace cannot reuse plot/gating state from the previous one.
        gate_version: state.gate_version + 1,
      };

    case "loadSample": {
      const root = newRootPopulation(action.nEvents);
      return {
        ...initialCoreState(),
        populations: { [root.population_id]: root },
        root_population_id: root.population_id,
        active_population_id: root.population_id,
        gate_version: state.gate_version + 1,
      };
    }

    case "clearGating": {
      // Start gating again on the same files: one root, one hierarchy, no assignments. Unlike
      // loadSample this records an undo entry, so a slip brings everything back.
      const root = newRootPopulation(action.nEvents);
      return {
        ...initialCoreState(),
        populations: { [root.population_id]: root },
        root_population_id: root.population_id,
        active_population_id: root.population_id,
        gate_version: state.gate_version + 1,
        tree_version: state.tree_version + 1,
        ...pushUndo(state),
      };
    }

    case "addGate": {
      const color = nextGateColor(Object.keys(state.gates).length);
      // label_offset starts null (auto-positioned); it becomes concrete only when the
      // user drags the label (moveGateLabel), so it then persists across re-renders.
      const gate = newGate(
        action.name,
        action.gateType,
        action.xChannel,
        action.yChannel,
        action.vertices,
        color,
        null,
      );
      if (action.gateId) gate.gate_id = action.gateId;
      // Recorded at creation and never rewritten: the gate's space is part of its identity.
      if (action.space) gate.space = action.space;
      if (action.transforms) gate.transforms = action.transforms;
      // So is a rectangle's edge rule. A drawn rectangle follows Gating-ML 2.0 (models.ts,
      // RectangleBounds), stated on the gate so that every file it is written to says so.
      if (gate.gate_type === "rectangle") gate.bounds = action.bounds ?? "half-open";
      if (action.provenance) gate.provenance = action.provenance;
      const gates = { ...state.gates, [gate.gate_id]: gate };
      const gate_order = [...state.gate_order, gate.gate_id];
      const base = { ...pushUndo(state), gates, gate_order, selected_gate_id: gate.gate_id };

      if (action.createPop) {
        const populations: PopulationMap = clonePops(state.populations);
        const parentId =
          populations[action.createPop.parentId] ? action.createPop.parentId : state.root_population_id!;
        const pop = newPopulation(action.createPop.name, [newGateRef(gate.gate_id, true)], parentId);
        pop.colorSlot = pickPopColorSlot(populations); // stable colour, before this pop is in the map
        populations[pop.population_id] = pop;
        linkChildToParent(populations, pop.population_id, parentId);
        if (action.createPop.notName) {
          const rest = newPopulation(action.createPop.notName, [newGateRef(gate.gate_id, false)], parentId);
          rest.colorSlot = pickPopColorSlot(populations);
          populations[rest.population_id] = rest;
          linkChildToParent(populations, rest.population_id, parentId);
        }
        sortPopulationTree(populations, state.root_population_id!);
        return {
          ...state,
          ...base,
          populations,
          active_population_id: pop.population_id,
          gate_version: state.gate_version + 1,
        };
      }
      return { ...state, ...base, gate_version: state.gate_version + 1 };
    }

    case "addGates": {
      if (action.gates.length === 0) return state;
      let next = state;
      for (const gate of action.gates) next = coreReducer(next, gate);
      return { ...next, ...pushUndo(state) };
    }

    case "addEllipse": {
      const gateId = crypto.randomUUID();
      // A drawn ellipse starts axis-aligned: covariance diag(rx², ry²) at distanceSquare 1, so
      // the drag radii ARE the half-axes. Rotation enters only through imports until the editor
      // grows a rotation handle.
      const gate: Gate = {
        gate_id: gateId,
        name: action.name,
        gate_type: "ellipse",
        x_channel: action.xChannel,
        y_channel: action.yChannel,
        mean: action.mean,
        covariance: [[action.radii[0] * action.radii[0], 0], [0, action.radii[1] * action.radii[1]]],
        distance_square: 1,
        color: nextGateColor(Object.keys(state.gates).length),
        label_offset: action.labelOffset ?? null,
        ...(action.space ? { space: action.space } : {}),
        ...(action.transforms ? { transforms: action.transforms } : {}),
        ...(action.provenance ? { provenance: action.provenance } : {}),
      };
      const gates = { ...state.gates, [gateId]: gate };
      const gate_order = [...state.gate_order, gateId];
      let populations = state.populations;
      let selected_pop: string | null = null;
      if (action.createPop) {
        const pop = newPopulation(action.createPop.name, [newGateRef(gateId, true)], action.createPop.parentId);
        pop.colorSlot = pickPopColorSlot(populations); // stable colour, before this pop is in the map
        populations = linkChildToParent(
          { ...populations, [pop.population_id]: pop }, pop.population_id, action.createPop.parentId);
        selected_pop = pop.population_id;
      }
      return {
        ...state, ...pushUndo(state), gates, gate_order, populations,
        selected_gate_id: gateId,
        ...(selected_pop ? { active_population_id: selected_pop } : {}),
        gate_version: state.gate_version + 1,
      };
    }

    case "addQuadrant": {
      const color = nextGateColor(Object.keys(state.gates).length);
      const base = action.prefix ? action.prefix : `${action.xChannel}/${action.yChannel}`;
      const qgate = newQuadrantGate(
        `${base} quadrant`,
        action.xChannel,
        action.yChannel,
        action.center,
        color,
      );
      if (action.space) qgate.space = action.space;
      if (action.transforms) qgate.transforms = action.transforms;
      if (action.curl) qgate.curl = { ...action.curl };
      else if (action.arms && validArms(action.center, action.arms)) qgate.arms = cloneArms(action.arms);
      if (action.provenance) qgate.provenance = action.provenance;
      const gates = { ...state.gates, [qgate.gate_id]: qgate };
      const gate_order = [...state.gate_order, qgate.gate_id];
      const populations: PopulationMap = clonePops(state.populations);
      const parentId = populations[action.parentId] ? action.parentId : state.root_population_id!;
      // Quadrant 1=x-/y+, 2=x+/y+, 3=x+/y-, 4=x-/y- ; name each by the axes' short labels and
      // signs. The gate's name carries the prefix; the populations read "CD4+ CD8-".
      const sgn: [string, string][] = [["-", "+"], ["+", "+"], ["+", "-"], ["-", "-"]];
      const xLabel = action.xLabel?.trim() || action.xChannel;
      const yLabel = action.yLabel?.trim() || action.yChannel;
      let lastPop = parentId;
      for (let q = 1; q <= 4; q++) {
        const qn = action.names?.[q - 1]?.trim() || `${xLabel}${sgn[q - 1][0]} ${yLabel}${sgn[q - 1][1]}`;
        const np = newPopulation(qn, [newGateRef(qgate.gate_id, true, q)], parentId);
        np.colorSlot = pickPopColorSlot(populations); // distinct slot per quadrant pop
        populations[np.population_id] = np;
        linkChildToParent(populations, np.population_id, parentId);
        lastPop = np.population_id;
      }
      sortPopulationTree(populations, state.root_population_id!);
      return {
        ...state,
        ...pushUndo(state),
        gates,
        gate_order,
        populations,
        selected_gate_id: qgate.gate_id,
        active_population_id: lastPop,
        gate_version: state.gate_version + 1,
      };
    }

    case "addPopulation": {
      const populations: PopulationMap = clonePops(state.populations);
      const parentId = populations[action.parentId] ? action.parentId : state.root_population_id!;
      const pop = newPopulation(action.name, action.gateRefs, parentId);
      pop.colorSlot = pickPopColorSlot(populations); // stable colour, before this pop is in the map
      populations[pop.population_id] = pop;
      linkChildToParent(populations, pop.population_id, parentId);
      sortPopulationTree(populations, state.root_population_id!);
      return {
        ...state,
        ...pushUndo(state),
        populations,
        active_population_id: pop.population_id,
        gate_version: state.gate_version + 1,
      };
    }

    // The lists have one selection (David, 2026-10-23): the highlighted rows, the active population
    // or the selected gate always among them. selected_pop_ids / selected_gate_ids hold the whole
    // set when it is more than that one, and nothing otherwise; a new active row or selected gate
    // outside the set starts a new one. (Until then a tick column was a second, lasting selection.)
    case "setActivePopulation":
      return {
        ...state,
        active_population_id: action.popId,
        ...(state.selected_pop_ids.length && !state.selected_pop_ids.includes(action.popId) ? { selected_pop_ids: [] } : {}),
      };

    case "selectGate":
      return {
        ...state,
        selected_gate_id: action.gateId,
        ...(state.selected_gate_ids.length && !(action.gateId && state.selected_gate_ids.includes(action.gateId)) ? { selected_gate_ids: [] } : {}),
      };

    case "selectPopulations": {
      const set = [...new Set([action.activeId, ...action.popIds])]
        .filter((id) => state.populations[id] && id !== state.root_population_id);
      const next = set.length > 1 ? set : [];
      if (state.active_population_id === action.activeId && sameStringArray(next, state.selected_pop_ids)) return state;
      return { ...state, active_population_id: action.activeId, selected_pop_ids: next };
    }

    case "selectGates": {
      const set = [...new Set([...(action.gateId ? [action.gateId] : []), ...action.gateIds])].filter((id) => state.gates[id]);
      const next = set.length > 1 ? set : [];
      if (state.selected_gate_id === action.gateId && sameStringArray(next, state.selected_gate_ids)) return state;
      return { ...state, selected_gate_id: action.gateId, selected_gate_ids: next };
    }

    case "toggleGateSelect": {
      const set = new Set(state.selected_gate_ids);
      if (action.checked) set.add(action.gateId);
      else set.delete(action.gateId);
      return { ...state, selected_gate_ids: [...set] };
    }

    case "togglePopSelect": {
      const set = new Set(state.selected_pop_ids);
      if (action.checked) set.add(action.popId);
      else set.delete(action.popId);
      return { ...state, selected_pop_ids: [...set] };
    }

    case "setPopSelection": {
      const next = [...new Set(action.popIds)].filter((id) => state.populations[id] && id !== state.root_population_id);
      if (sameStringArray(next, state.selected_pop_ids)) return state;
      return { ...state, selected_pop_ids: next };
    }

    case "renameGate": {
      if (!state.gates[action.gateId]) return state;
      const gates = { ...state.gates, [action.gateId]: { ...state.gates[action.gateId], name: action.name } };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "setGateColour": {
      const gate = state.gates[action.gateId];
      if (!gate || !/^#[0-9a-f]{6}$/i.test(action.colour)) return state;
      const colour = action.colour.toLowerCase();
      if (gate.color.toLowerCase() === colour) return state;
      // Every copy's own version of the gate, through copies of copies (a file under its group).
      const ids = new Set([action.gateId]);
      const stored = { ...state.stored_hierarchies };
      for (let grew = true; grew;) {
        grew = false;
        for (const [hid, tree] of Object.entries(stored)) {
          if (hid === state.active_hierarchy_id) continue;
          let next = tree;
          for (const [own, source] of Object.entries(tree.source_gate_ids ?? {})) {
            if (!ids.has(source) || !next.gates[own]) continue;
            if (!ids.has(own)) { ids.add(own); grew = true; }
            if (next.gates[own].color !== colour) next = { ...next, gates: { ...next.gates, [own]: { ...next.gates[own], color: colour } } };
          }
          stored[hid] = next;
        }
      }
      return {
        ...state,
        ...pushUndo(state, false),
        gates: { ...state.gates, [action.gateId]: { ...gate, color: colour } },
        stored_hierarchies: stored,
        gate_version: state.gate_version + 1,
      };
    }

    case "moveGateLabel": {
      const active = state.hierarchies.find((h) => h.id === state.active_hierarchy_id);
      if (!active) return state;
      const trees: Record<string, StoredHierarchy> = { ...state.stored_hierarchies, [active.id]: storeHierarchy(active, state) };
      const home = trees[action.hierarchyId ?? active.id];
      const g = home?.gates[action.gateId];
      if (!home || !g) return state;
      if (action.quadrant !== undefined && (g.gate_type !== "quadrant" || !Number.isInteger(action.quadrant) || action.quadrant < 0 || action.quadrant > 3)) return state;
      const place = (gate: Gate): Gate => {
        if (action.quadrant === undefined) return { ...gate, label_offset: action.labelOffset };
        if (gate.gate_type !== "quadrant") return gate;
        const offsets = [0, 1, 2, 3].map((i) => (i === action.quadrant ? action.labelOffset : gate.quadrant_label_offsets?.[i] ?? null));
        return { ...gate, quadrant_label_offsets: offsets };
      };
      // One gate, however many trees draw a copy of it: the placement goes to every gate that
      // descends from the same original, the active tree's included. Cosmetic — no undo entry
      // and no version bump; new gates refs so the plot payloads re-render.
      const canonical = canonicalGateId(action.gateId, home, trees);
      let gates = state.gates;
      const stored_hierarchies = { ...state.stored_hierarchies };
      let storedTouched = false;
      for (const tree of Object.values(trees)) {
        for (const id of Object.keys(tree.gates)) {
          if (canonicalGateId(id, tree, trees) !== canonical) continue;
          if (tree.id === active.id) gates = { ...gates, [id]: place(gates[id]) };
          else {
            const stored = stored_hierarchies[tree.id];
            stored_hierarchies[tree.id] = { ...stored, gates: { ...stored.gates, [id]: place(stored.gates[id]) } };
            storedTouched = true;
          }
        }
      }
      return { ...state, gates, ...(storedTouched ? { stored_hierarchies } : {}) };
    }

    case "editGate": {
      const g = state.gates[action.gateId];
      // Only poly/rect hold editable vertices. An ellipse renders AS a sampled polygon, so a
      // stray vertex edit reaching here must be refused, not written: accepting it would
      // silently convert the covariance form into 64 fixed points.
      if (!g || g.gate_type === "quadrant" || g.gate_type === "ellipse") return state;
      const gates = { ...state.gates, [action.gateId]: withVertices(withEditRecord(g, action.record), action.vertices) };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "editGates": {
      const gates = { ...state.gates };
      let changed = false;
      for (const edit of action.edits) {
        const g = gates[edit.gateId];
        if (!g || g.gate_type === "quadrant" || g.gate_type === "ellipse") continue;
        gates[edit.gateId] = withVertices(withEditRecord(g, edit.record), edit.vertices);
        changed = true;
      }
      if (!changed) return state;
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "moveEllipse": {
      const g = state.gates[action.gateId];
      if (!g || g.gate_type !== "ellipse") return state;
      if (!action.mean.every(Number.isFinite)) {
        console.error(`[GateLab] refused a non-finite ellipse centre for ${action.gateId}`, action.mean);
        return state;
      }
      const gates = { ...state.gates, [action.gateId]: { ...withEditRecord(g, action.record), mean: action.mean } };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "reshapeEllipse": {
      const g = state.gates[action.gateId];
      if (!g || g.gate_type !== "ellipse") return state;
      // A handle conversion that went wrong (NaN, an infinite or a non-positive covariance) must not
      // be stored: the gate would vanish from the plot and hold no event.
      if (!isFiniteEllipse(action.mean, action.covariance)) {
        console.error(`[GateLab] refused a non-finite ellipse for ${action.gateId}`, action.mean, action.covariance);
        return state;
      }
      const gates = {
        ...state.gates,
        [action.gateId]: { ...withEditRecord(g, action.record), mean: action.mean, covariance: action.covariance },
      };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "moveQuadrantCenter": {
      const g = state.gates[action.gateId];
      if (!g || g.gate_type !== "quadrant") return state;
      // A spider quadrant's centre moves alone, its arm ends staying on their edges, as FlowJo
      // moves it; a centre outside the box they span is refused.
      if (g.arms && !validArms(action.center, g.arms)) return state;
      const gates = { ...state.gates, [action.gateId]: { ...withEditRecord(g, action.record), center: action.center } };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "setQuadrantArm": {
      const g = state.gates[action.gateId];
      if (!g || g.gate_type !== "quadrant" || !g.arms) return state;
      // The end slides along its own edge of the box, held within it. Dropped beyond that edge,
      // it takes the edge out with it, so the box grows to hold events past it (David,
      // 2026-11-10); dropped inside, it stays on the edge: a drag never shrinks the box.
      const [x0, x1, y0, y1] = spiderBox(g.arms);
      const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
      const end: [number, number] =
        action.arm === "down" ? [clamp(action.end[0], x0, x1), Math.min(y0, action.end[1])]
          : action.arm === "up" ? [clamp(action.end[0], x0, x1), Math.max(y1, action.end[1])]
            : action.arm === "left" ? [Math.min(x0, action.end[0]), clamp(action.end[1], y0, y1)]
              : [Math.max(x1, action.end[0]), clamp(action.end[1], y0, y1)];
      const arms = { ...cloneArms(g.arms), [action.arm]: end };
      if (!validArms(g.center, arms)) return state;
      const gates = { ...state.gates, [action.gateId]: { ...withEditRecord(g, action.record), arms } };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "growSpiderBox": {
      const g = state.gates[action.gateId];
      if (!g || g.gate_type !== "quadrant" || !g.arms) return state;
      // Every end moves out along its own arm by one factor about the centre, so no arm turns and
      // the box keeps the shape of the old one, as large as it must be to hold `box`.
      const s = spiderBoxGrowth(g, action.box);
      if (!(s > 1)) return state;
      const [cx, cy] = g.center;
      const out = (e: [number, number]): [number, number] => [cx + (e[0] - cx) * s, cy + (e[1] - cy) * s];
      const arms = { down: out(g.arms.down), right: out(g.arms.right), up: out(g.arms.up), left: out(g.arms.left) };
      if (!validArms(g.center, arms)) return state;
      const gates = { ...state.gates, [action.gateId]: { ...withEditRecord(g, action.record), arms } };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "setQuadrantCurl": {
      const g = state.gates[action.gateId];
      if (!g || g.gate_type !== "quadrant") return state;
      // A fresh gate object: masks are memoised on the object, so the arms move the moment
      // the curl does. Null straightens the crosshair.
      const { curl: _old, ...rest } = withEditRecord(g, action.record);
      void _old;
      const next = action.curl ? { ...rest, curl: { ...action.curl } } : rest;
      const gates = { ...state.gates, [action.gateId]: next };
      return { ...state, ...pushUndo(state), gates, gate_version: state.gate_version + 1 };
    }

    case "renamePopulation": {
      const name = action.name.trim();
      if (!state.populations[action.popId] || !name || state.populations[action.popId].name === name) {
        return state;
      }
      const populations = clonePops(state.populations);
      populations[action.popId].name = name;
      return { ...state, ...pushUndo(state, false), populations, tree_version: state.tree_version + 1 };
    }

    case "setPopulationColor": {
      const pop = state.populations[action.popId];
      if (!pop || action.popId === state.root_population_id) return state;
      const color = action.color === null ? undefined : action.color.toLowerCase();
      if (color !== undefined && !isHexColor(color)) return state;
      if (pop.color === color) return state;
      const populations = clonePops(state.populations);
      if (color === undefined) delete populations[action.popId].color;
      else populations[action.popId].color = color;
      return { ...state, ...pushUndo(state, false), populations, tree_version: state.tree_version + 1 };
    }

    case "renamePopulations": {
      const populations = clonePops(state.populations);
      let changed = false;
      for (const [popId, raw] of Object.entries(action.names)) {
        const name = raw.trim();
        const pop = populations[popId];
        if (!pop || !name || pop.name === name) continue;
        pop.name = name;
        changed = true;
      }
      if (!changed) return state;
      return { ...state, ...pushUndo(state, false), populations, tree_version: state.tree_version + 1 };
    }

    case "setPopulationGateRefs": {
      const population = state.populations[action.popId];
      if (
        !population ||
        action.popId === state.root_population_id ||
        !validPopulationGateRefs(state.gates, action.gateRefs) ||
        sameGateRefs(population.gate_refs, action.gateRefs)
      ) {
        return state;
      }
      const populations = clonePops(state.populations);
      populations[action.popId].gate_refs = action.gateRefs.map((ref) => ({ ...ref }));
      return {
        ...state,
        ...pushUndo(state),
        populations,
        gate_version: state.gate_version + 1,
      };
    }

    case "copyPopulations": {
      // The same gates under another parent: each requested population, pruned to the top-most
      // members and in tree order, is cloned with its subtree under fresh ids, every clone
      // referencing the very gates the original does, and the clones land where a move would.
      const requested = new Set(action.popIds.filter((id) => state.populations[id] && id !== state.root_population_id));
      const hasCopiedAncestor = (id: string): boolean => {
        let cur = state.populations[id]?.parent_id ?? null;
        while (cur) {
          if (requested.has(cur)) return true;
          cur = state.populations[cur]?.parent_id ?? null;
        }
        return false;
      };
      const order = state.root_population_id
        ? populationTreeOrder(state.populations, state.root_population_id).map((row) => row.popId)
        : [];
      const copying = order.filter((id) => requested.has(id) && !hasCopiedAncestor(id));
      const target = state.populations[action.targetId];
      if (!copying.length || !target) return state;
      const destinationParentId = action.placement === "inside" ? action.targetId : target.parent_id;
      if (!destinationParentId || !state.populations[destinationParentId]) return state;
      if (action.placement !== "inside" && !state.populations[destinationParentId].children.includes(action.targetId)) return state;
      const populations = clonePops(state.populations);
      const cloneSubtree = (id: string, parentId: string): string => {
        const pop = populations[id];
        const clone = newPopulation(pop.name, pop.gate_refs.map((r) => ({ ...r })), parentId, pop.gate_logic);
        clone.colorSlot = pickPopColorSlot(populations);
        populations[clone.population_id] = clone;
        clone.children = pop.children.map((childId) => cloneSubtree(childId, clone.population_id));
        return clone.population_id;
      };
      const copies = copying.map((id) => cloneSubtree(id, destinationParentId));
      const destination = populations[destinationParentId];
      let insertionIndex = destination.children.length;
      if (action.placement !== "inside") {
        const targetIndex = destination.children.indexOf(action.targetId);
        if (targetIndex < 0) return state;
        insertionIndex = targetIndex + (action.placement === "after" ? 1 : 0);
      }
      destination.children = [...destination.children];
      destination.children.splice(insertionIndex, 0, ...copies);
      if (state.root_population_id) sortPopulationTree(populations, state.root_population_id);
      return { ...state, ...pushUndo(state), populations, gate_version: state.gate_version + 1 };
    }

    case "addGroup": {
      const name = action.name.trim();
      if (!name || !action.id || state.groups.some((g) => g.id === action.id || g.name === name)) return state;
      // The group's tree is a locked copy of the live template, carrying its coordinates; the
      // group's files follow it as an ungrouped file follows the tree.
      const templateRef = templateOfRef(state, state.active_hierarchy_id);
      const template = templateRef ? treeOfId(state, templateRef.id) : null;
      if (!templateRef || !template?.root_population_id) return state;
      const clone = cloneHierarchyTree(template.populations, template.root_population_id, template.gates, template.gate_order);
      const copy: StoredHierarchy = {
        id: newHierarchyId(),
        name,
        owner_group_id: action.id,
        structure_locked: true,
        source_hierarchy_id: templateRef.id,
        source_gate_ids: invertMap(clone.gateIdMap),
        source_population_ids: invertMap(clone.idMap),
        gates: clone.gates,
        gate_order: clone.gate_order,
        populations: clone.populations,
        root_population_id: clone.root_population_id,
        active_population_id: clone.root_population_id,
        selected_pop_ids: [],
      };
      let next: CoreState = {
        ...state,
        hierarchies: [...state.hierarchies, hierarchyRefFromStored(copy)],
        stored_hierarchies: { ...state.stored_hierarchies, [copy.id]: copy },
        groups: [...state.groups, { id: action.id, name }],
      };
      if (action.fileIds.length) next = moveFilesToGroup(next, action.fileIds, action.id);
      return withOneUndoEntry(state, { ...next, tree_version: state.tree_version + 1 });
    }

    case "renameGroup": {
      const name = action.name.trim();
      const group = state.groups.find((g) => g.id === action.id);
      if (!group || !name || group.name === name || state.groups.some((g) => g.name === name)) return state;
      // The group's tree under every tree of the workspace takes the name.
      const hierarchies = state.hierarchies.map((h) => (h.owner_group_id === action.id ? { ...h, name } : h));
      const stored_hierarchies = { ...state.stored_hierarchies };
      for (const h of state.hierarchies) {
        if (h.owner_group_id === action.id && stored_hierarchies[h.id]) stored_hierarchies[h.id] = { ...stored_hierarchies[h.id], name };
      }
      return {
        ...state,
        ...pushUndo(state, false),
        groups: state.groups.map((g) => (g.id === action.id ? { ...g, name } : g)),
        hierarchies,
        stored_hierarchies,
        tree_version: state.tree_version + 1,
      };
    }

    case "reorderGroups": {
      const named = action.ids.map((id) => state.groups.find((g) => g.id === id)).filter((g): g is WorkspaceGroup => !!g);
      const order = [...new Set([...named, ...state.groups])];
      if (order.every((g, i) => g === state.groups[i])) return state;
      // Colours follow the group, not its position: each takes the one it showed before the move.
      const groups = order.map((g) => ({ ...g, colour: groupColour(state.groups, state.groups.indexOf(g)) }));
      return { ...state, ...pushUndo(state, false), groups };
    }

    case "setGroupColour": {
      const index = state.groups.findIndex((g) => g.id === action.id);
      if (index < 0 || !/^#[0-9a-f]{6}$/i.test(action.colour) || groupColour(state.groups, index).toLowerCase() === action.colour.toLowerCase()) return state;
      return {
        ...state,
        ...pushUndo(state, false),
        groups: state.groups.map((g, i) => (i === index ? { ...g, colour: action.colour.toLowerCase() } : g)),
      };
    }

    case "setFileGroup": {
      if (action.groupId !== null && !state.groups.some((g) => g.id === action.groupId)) return state;
      const next = moveFilesToGroup(state, action.fileIds, action.groupId);
      if (next === state) return state;
      return withOneUndoEntry(state, next);
    }

    case "revertCopyToSource": {
      const ref = state.hierarchies.find((h) => h.id === action.id);
      if (!ref || !isCopyRef(ref) || !ref.source_hierarchy_id) return state;
      const parked = parkActiveHierarchy(state);
      const all = { ...state.stored_hierarchies, [parked.id]: parked };
      const copy = all[action.id];
      const source = all[ref.source_hierarchy_id];
      if (!copy?.root_population_id || !source?.root_population_id) return state;
      const gates = { ...copy.gates };
      let changed = false;
      for (const [own, src] of Object.entries(copy.source_gate_ids ?? {})) {
        const a = gates[own], b = source.gates[src];
        if (!a || !b || gateGeometryEquals(a, b)) continue;
        gates[own] = withGeometryOf(a, b);
        changed = true;
      }
      // Following again switches every gate's tailoring off.
      if (switchedOnGateIds(ref).length) changed = true;
      if (!changed) return state;
      const after: StoredHierarchy = withSwitchedOn({ ...copy, gates }, []);
      const next = withTrees(state, resyncGroup(all, copy, after), state.active_hierarchy_id);
      return { ...next, ...pushUndo(state), gate_version: state.gate_version + 1, tree_version: state.tree_version + 1 };
    }

    case "deleteGroup": {
      const group = state.groups.find((g) => g.id === action.id);
      const copyRef = groupTreeRef(state, action.id) ?? state.hierarchies.find((h) => h.owner_group_id === action.id);
      if (!group || !copyRef) return state;
      const members = Object.entries(state.file_groups).filter(([, gid]) => gid === action.id).map(([fileId]) => fileId);
      let next = members.length ? moveFilesToGroup(state, members, null) : state;
      next = withoutGroupTreesElsewhere(next, action.id, copyRef.id);
      if (next.active_hierarchy_id === copyRef.id) {
        const to = copyRef.source_hierarchy_id ?? next.hierarchies.find((h) => !isCopyRef(h))?.id;
        if (!to) return state;
        next = reduceCore(next, { type: "switchHierarchy", id: to, silent: true });
      }
      const stored_hierarchies = { ...next.stored_hierarchies };
      delete stored_hierarchies[copyRef.id];
      next = {
        ...next,
        hierarchies: next.hierarchies.filter((h) => h.id !== copyRef.id),
        stored_hierarchies,
        groups: next.groups.filter((g) => g.id !== action.id),
        file_groups: Object.fromEntries(Object.entries(next.file_groups).filter(([, gid]) => gid !== action.id)),
        tree_version: next.tree_version + 1,
      };
      return withOneUndoEntry(state, next);
    }

    case "movePopulation":
      return coreReducer(state, {
        type: "movePopulations",
        popIds: [action.popId],
        targetId: action.targetId,
        placement: action.placement,
      });

    case "movePopulations": {
      // The moved set is pruned to its top-most members (a population travels with its
      // subtree) and ordered as the tree shows it, so a dragged selection keeps its order.
      const requested = new Set(action.popIds.filter((id) => state.populations[id] && id !== state.root_population_id));
      const hasMovedAncestor = (id: string): boolean => {
        let cur = state.populations[id]?.parent_id ?? null;
        while (cur) {
          if (requested.has(cur)) return true;
          cur = state.populations[cur]?.parent_id ?? null;
        }
        return false;
      };
      const order = state.root_population_id
        ? populationTreeOrder(state.populations, state.root_population_id).map((row) => row.popId)
        : [];
      const moving = order.filter((id) => requested.has(id) && !hasMovedAncestor(id));
      const target = state.populations[action.targetId];
      if (!moving.length || !target || moving.includes(action.targetId)) return state;

      const destinationParentId =
        action.placement === "inside" ? action.targetId : target.parent_id;
      if (
        !destinationParentId ||
        !state.populations[destinationParentId] ||
        moving.some((id) => wouldCreateCycle(state.populations, id, destinationParentId))
      ) {
        return state;
      }
      if (
        action.placement !== "inside" &&
        !state.populations[destinationParentId].children.includes(action.targetId)
      ) {
        return state;
      }

      const populations = clonePops(state.populations);
      const movingSet = new Set(moving);
      const touchedParents = new Set<string>();
      for (const id of moving) {
        const oldParentId = populations[id].parent_id;
        if (oldParentId && populations[oldParentId]) {
          touchedParents.add(oldParentId);
          populations[oldParentId].children = populations[oldParentId].children.filter(
            (childId) => childId !== id,
          );
        }
      }

      const destination = populations[destinationParentId];
      const destinationChildren = destination.children.filter((childId) => !movingSet.has(childId));
      let insertionIndex = destinationChildren.length;
      if (action.placement !== "inside") {
        const targetIndex = destinationChildren.indexOf(action.targetId);
        if (targetIndex < 0) return state;
        insertionIndex = targetIndex + (action.placement === "after" ? 1 : 0);
      }
      destinationChildren.splice(insertionIndex, 0, ...moving);
      destination.children = destinationChildren;
      for (const id of moving) populations[id].parent_id = destinationParentId;
      if (state.root_population_id) sortPopulationTree(populations, state.root_population_id);

      const parentChanged = moving.some((id) => state.populations[id].parent_id !== destinationParentId);
      if (
        !parentChanged &&
        [...touchedParents].every((pid) =>
          sameStringArray(state.populations[pid].children, populations[pid].children),
        )
      ) {
        return state;
      }
      return {
        ...state,
        ...pushUndo(state, parentChanged),
        populations,
        gate_version: parentChanged ? state.gate_version + 1 : state.gate_version,
        tree_version: parentChanged ? state.tree_version : state.tree_version + 1,
      };
    }

    case "editPopulation": {
      const { popId, name, parentId, gateRefs } = action;
      if (!state.populations[popId] || popId === state.root_population_id) return state;
      if (!validPopulationGateRefs(state.gates, gateRefs)) return state;
      const populations = clonePops(state.populations);
      const pop = populations[popId];
      const nextName = name.trim() || pop.name;
      const nameChanged = nextName !== pop.name;
      const refsChanged = !sameGateRefs(pop.gate_refs, gateRefs);
      pop.name = nextName;
      pop.gate_refs = gateRefs.map((ref) => ({ ...ref }));
      // Re-parent (guarded against cycles; the UI already excludes invalid parents).
      const oldParent = pop.parent_id;
      let parentChanged = false;
      if (
        parentId &&
        parentId !== oldParent &&
        populations[parentId] &&
        !wouldCreateCycle(populations, popId, parentId)
      ) {
        if (oldParent && populations[oldParent]) {
          populations[oldParent].children = populations[oldParent].children.filter((c) => c !== popId);
        }
        linkChildToParent(populations, popId, parentId);
        parentChanged = true;
      }
      if (!nameChanged && !refsChanged && !parentChanged) return state;
      sortPopulationTree(populations, state.root_population_id!);
      const affectsGating = refsChanged || parentChanged;
      return {
        ...state,
        ...pushUndo(state, affectsGating),
        populations,
        gate_version: affectsGating ? state.gate_version + 1 : state.gate_version,
        tree_version: affectsGating ? state.tree_version : state.tree_version + 1,
      };
    }

    case "deletePopulations": {
      const root = state.root_population_id;
      const ids = [...new Set(action.popIds)].filter(
        (id) => id in state.populations && id !== root,
      );
      if (ids.length === 0) return state;
      const populations = clonePops(state.populations);
      for (const pid of ids) {
        if (populations[pid]) removePopulationReparentChildren(populations, pid);
      }
      const gates = pruneOrphanQuadrantGates(state.gates, populations);
      const gate_order = state.gate_order.filter((g) => g in gates);
      const active =
        state.active_population_id && populations[state.active_population_id]
          ? state.active_population_id
          : root;
      return {
        ...state,
        ...pushUndo(state),
        gates,
        gate_order,
        populations,
        active_population_id: active,
        selected_pop_ids: state.selected_pop_ids.filter((id) => populations[id]),
        gate_version: state.gate_version + 1,
      };
    }

    case "bulkRenamePopulations": {
      const populations = clonePops(state.populations);
      let changed = false;
      for (const pop of Object.values(populations)) {
        const nn = action.mapping[pop.name];
        if (nn && nn.trim() && nn.trim() !== pop.name) { pop.name = nn.trim(); changed = true; }
      }
      if (!changed) return state;
      return { ...state, ...pushUndo(state, false), populations, tree_version: state.tree_version + 1 };
    }

    case "bulkEditPopulations": {
      const seenPopulations = new Set<string>();
      for (const update of action.updates) {
        const population = state.populations[update.popId];
        if (!population || seenPopulations.has(update.popId)) return state;
        seenPopulations.add(update.popId);
        if (update.popId === state.root_population_id && update.gateRefs.length > 0) return state;
        const seenRefs = new Set<string>();
        for (const ref of update.gateRefs) {
          const gate = state.gates[ref.gate_id];
          const refKey = `${ref.gate_id}:${ref.quadrant ?? ""}`;
          if (!gate || seenRefs.has(refKey)) return state;
          seenRefs.add(refKey);
          if (
            (gate.gate_type === "quadrant" &&
              (!Number.isInteger(ref.quadrant) || ref.quadrant! < 1 || ref.quadrant! > 4)) ||
            (gate.gate_type !== "quadrant" && ref.quadrant !== undefined)
          ) return state;
        }
      }

      const populations = clonePops(state.populations);
      let changed = false;
      let refsChangedAny = false;
      for (const update of action.updates) {
        const population = populations[update.popId];
        const name = update.name.trim() || population.name;
        const refsChanged =
          population.gate_refs.length !== update.gateRefs.length ||
          population.gate_refs.some((ref, index) => {
            const next = update.gateRefs[index];
            return !next ||
              ref.gate_id !== next.gate_id ||
              ref.include !== next.include ||
              ref.quadrant !== next.quadrant;
          });
        if (name !== population.name) {
          population.name = name;
          changed = true;
        }
        if (refsChanged) {
          population.gate_refs = update.gateRefs.map((ref) => ({ ...ref }));
          changed = true;
          refsChangedAny = true;
        }
      }
      if (!changed) return state;
      return {
        ...state,
        ...pushUndo(state, refsChangedAny),
        populations,
        gate_version: refsChangedAny ? state.gate_version + 1 : state.gate_version,
        tree_version: refsChangedAny ? state.tree_version : state.tree_version + 1,
      };
    }

    case "moveSelectedPopulations": {
      const { parentId } = action;
      if (!state.populations[parentId]) return state;
      const populations = clonePops(state.populations);
      let changed = false;
      for (const id of [...new Set(action.popIds)]) {
        const pop = populations[id];
        if (!pop || id === state.root_population_id) continue;
        if (parentId === pop.parent_id || wouldCreateCycle(populations, id, parentId)) continue;
        if (pop.parent_id && populations[pop.parent_id]) {
          populations[pop.parent_id].children = populations[pop.parent_id].children.filter((c) => c !== id);
        }
        linkChildToParent(populations, id, parentId);
        changed = true;
      }
      if (!changed) return state;
      sortPopulationTree(populations, state.root_population_id!);
      return { ...state, ...pushUndo(state), populations, gate_version: state.gate_version + 1 };
    }

    case "duplicateSelectedPopulations": {
      const populations = clonePops(state.populations);
      const names = new Set(Object.values(populations).map((p) => p.name));
      const copyName = (base: string) => {
        let n = `${base} copy`;
        let i = 2;
        while (names.has(n)) n = `${base} copy ${i++}`;
        names.add(n);
        return n;
      };
      let changed = false;
      for (const id of [...new Set(action.popIds)]) {
        const pop = populations[id];
        if (!pop || id === state.root_population_id || !pop.parent_id) continue;
        const clone = newPopulation(copyName(pop.name), pop.gate_refs.map((r) => ({ ...r })), pop.parent_id);
        clone.colorSlot = pickPopColorSlot(populations); // the copy gets its own stable slot
        populations[clone.population_id] = clone;
        linkChildToParent(populations, clone.population_id, pop.parent_id);
        changed = true;
      }
      if (!changed) return state;
      sortPopulationTree(populations, state.root_population_id!);
      return { ...state, ...pushUndo(state), populations, gate_version: state.gate_version + 1 };
    }

    case "addHierarchy": {
      if (!action.id || state.hierarchies.some((h) => h.id === action.id) || !action.populations[action.root_population_id]) return state;
      // Its own gates: the ones it arrives with (a duplicate brings copies of the source's), else
      // none. A hierarchy owns its geometry, so a new one never inherits what the previous had on
      // screen, and a tree whose references point outside the table it arrives with is refused
      // rather than stored as populations no gate can satisfy -- a workspace holding such a tree
      // cannot be saved.
      const gates = action.gates ? { ...action.gates } : {};
      for (const pop of Object.values(action.populations)) {
        if (pop.gate_refs.some((r) => !gates[r.gate_id])) return state;
      }
      const gate_order = (action.gate_order ?? Object.keys(gates)).filter((id) => gates[id]);
      const populations = clonePops(action.populations);
      ensurePopColorSlots(populations, action.root_population_id);
      const parked = parkActiveHierarchy(state);
      return {
        ...state,
        ...pushUndo(state),
        hierarchies: [...state.hierarchies, {
          id: action.id,
          name: action.name.trim() || DEFAULT_HIERARCHY_NAME,
          ...(action.owner_sample_id ? { owner_sample_id: action.owner_sample_id } : {}),
          ...(action.structure_locked !== undefined ? { structure_locked: action.structure_locked } : {}),
          ...(action.source_hierarchy_id ? { source_hierarchy_id: action.source_hierarchy_id } : {}),
          ...(action.source_gate_ids ? { source_gate_ids: { ...action.source_gate_ids } } : {}),
          ...(action.source_population_ids ? { source_population_ids: { ...action.source_population_ids } } : {}),
        }],
        active_hierarchy_id: action.id,
        stored_hierarchies: { ...state.stored_hierarchies, [parked.id]: parked },
        gates,
        gate_order,
        populations,
        root_population_id: action.root_population_id,
        active_population_id: action.root_population_id,
        selected_gate_id: null,
        selected_gate_ids: [],
        selected_pop_ids: [],
        gate_version: state.gate_version + 1,
      };
    }

    case "addHierarchyCopies": {
      if (!action.copies.length) return state;
      if (action.silent) {
        const { silent: _silent, ...plain } = action;
        void _silent;
        const next = reduceCore(state, plain);
        return next === state ? state : { ...next, undo: state.undo, redo: state.redo };
      }
      if (action.assignments) {
        const { assignments, ...plain } = action;
        const added = reduceCore(state, plain);
        if (added === state) return state;
        return withOneUndoEntry(state, reduceCore(added, { type: "assignFileHierarchies", assignments }));
      }
      const knownIds = new Set(state.hierarchies.map((hierarchy) => hierarchy.id));
      const incomingIds = new Set<string>();
      const copies: StoredHierarchy[] = [];
      for (const copy of action.copies) {
        if (!copy.id || knownIds.has(copy.id) || incomingIds.has(copy.id) ||
            !copy.root_population_id || !copy.populations[copy.root_population_id]) return state;
        const gates = { ...copy.gates };
        for (const pop of Object.values(copy.populations)) {
          if (pop.gate_refs.some((ref) => !gates[ref.gate_id])) return state;
        }
        const populations = clonePops(copy.populations);
        ensurePopColorSlots(populations, copy.root_population_id);
        incomingIds.add(copy.id);
        copies.push({
          ...copy,
          name: copy.name.trim() || DEFAULT_HIERARCHY_NAME,
          gates,
          gate_order: copy.gate_order.filter((id) => gates[id]),
          populations,
          active_population_id: copy.active_population_id && populations[copy.active_population_id]
            ? copy.active_population_id
            : copy.root_population_id,
          selected_pop_ids: copy.selected_pop_ids.filter((id) => populations[id]),
        });
      }
      const active = copies.find((copy) => copy.id === action.activeHierarchyId);
      if (!active && action.activeHierarchyId !== state.active_hierarchy_id) return state;
      const parked = parkActiveHierarchy(state);
      const stored_hierarchies = { ...state.stored_hierarchies, [parked.id]: parked };
      for (const copy of copies) stored_hierarchies[copy.id] = copy;
      if (!active) {
        delete stored_hierarchies[state.active_hierarchy_id];
        return {
          ...state,
          ...pushUndo(state),
          hierarchies: [
            ...state.hierarchies,
            ...copies.map(hierarchyRefFromStored),
          ],
          stored_hierarchies,
          tree_version: state.tree_version + 1,
        };
      }
      delete stored_hierarchies[active.id];
      return {
        ...state,
        ...pushUndo(state),
        hierarchies: [
          ...state.hierarchies,
          ...copies.map(hierarchyRefFromStored),
        ],
        active_hierarchy_id: active.id,
        stored_hierarchies,
        gates: active.gates,
        gate_order: active.gate_order,
        populations: active.populations,
        root_population_id: active.root_population_id,
        active_population_id: active.active_population_id,
        selected_gate_id: null,
        selected_gate_ids: [],
        selected_pop_ids: active.selected_pop_ids,
        ...(action.keepBrowsingPosition ? selectionAcrossHierarchies(parked, active, { ...stored_hierarchies, [active.id]: active }) : {}),
        gate_version: state.gate_version + 1,
      };
    }

    case "switchHierarchy": {
      const target = state.stored_hierarchies[action.id];
      if (!target || action.id === state.active_hierarchy_id) return state;
      const parked = parkActiveHierarchy(state);
      const stored_hierarchies = { ...state.stored_hierarchies, [parked.id]: parked };
      delete stored_hierarchies[action.id];
      return {
        ...state,
        ...(action.silent ? {} : pushUndo(state)),
        active_hierarchy_id: action.id,
        stored_hierarchies,
        gates: target.gates,
        gate_order: target.gate_order,
        populations: target.populations,
        root_population_id: target.root_population_id,
        ...selectionAcrossHierarchies(parked, target, { ...stored_hierarchies, [target.id]: target }),
        selected_gate_id: state.selected_gate_id
          ? correspondingHierarchyId(parked, state.selected_gate_id, target, { ...stored_hierarchies, [target.id]: target }, "gate")
          : null,
        selected_gate_ids: [],
        gate_version: state.gate_version + 1,
      };
    }

    case "revertGateToGroup": {
      if (!activeHierarchy || !isCopyRef(activeHierarchy) || !activeHierarchy.structure_locked || !activeHierarchy.source_hierarchy_id) return state;
      const own = state.gates[action.gateId];
      const sourceId = activeHierarchy.source_gate_ids?.[action.gateId];
      const source = sourceId ? state.stored_hierarchies[activeHierarchy.source_hierarchy_id]?.gates[sourceId] : null;
      if (!own || !source || gateGeometryEquals(own, source)) return state;
      // Keep local presentation and ids; restoring scientific geometry makes subsequent group edits follow again.
      // The axes stay the copy's: they name its own file's channels (withGeometryOf says why), and
      // what the source keys by channel goes onto them (onChannels).
      const restored: Gate = onChannels({ ...structuredClone(source), gate_id: own.gate_id, name: own.name, color: own.color, label_offset: own.label_offset } as Gate, own.x_channel, own.y_channel);
      return { ...state, ...pushUndo(state), gates: { ...state.gates, [own.gate_id]: restored }, gate_version: state.gate_version + 1 };
    }

    case "applyGateToGroup": {
      const live = liveCopyAndTemplate(state);
      if (!live) return state;
      const { copy, template, all } = live;
      const own = copy.gates[action.gateId];
      const sourceId = copy.source_gate_ids?.[action.gateId];
      const source = sourceId ? template.gates[sourceId] : undefined;
      if (!own || !sourceId || !source || gateGeometryEquals(own, source)) return state;
      const after: StoredHierarchy = { ...template, gates: { ...template.gates, [sourceId]: withGeometryOf(source, own) } };
      const next = withTrees(state, resyncGroup(all, template, after), state.active_hierarchy_id);
      return { ...next, ...pushUndo(state), gate_version: state.gate_version + 1, tree_version: state.tree_version + 1 };
    }

    case "editGatesIn": {
      let next = state;
      for (const group of action.groups) {
        next = coreReducer(next, { type: "editGateIn", hierarchyId: group.hierarchyId, edit: { type: "editGates", edits: group.edits } });
      }
      return next === state ? state : withOneUndoEntry(state, next);
    }

    case "editGateIn": {
      if (action.hierarchyId === state.active_hierarchy_id) return coreReducer(state, action.edit);
      if (!state.stored_hierarchies[action.hierarchyId]) return state;
      const there = reduceCore(state, { type: "switchHierarchy", id: action.hierarchyId, silent: true });
      const edited = coreReducer(there, action.edit);
      if (edited === there) return state;
      const back = reduceCore(edited, { type: "switchHierarchy", id: state.active_hierarchy_id, silent: true });
      return {
        ...back,
        ...pushUndo(state),
        active_population_id: state.active_population_id,
        selected_pop_ids: state.selected_pop_ids,
        selected_gate_id: state.selected_gate_id,
        selected_gate_ids: state.selected_gate_ids,
        gate_version: back.gate_version + 1,
      };
    }

    case "setGateTailored": {
      const treeId = fileHierarchyId(state.file_hierarchies[action.fileId], state.hierarchies);
      const ref = state.hierarchies.find((h) => h.id === treeId);
      if (!ref || ref.owner_sample_id !== action.fileId || !ref.source_hierarchy_id) return state;
      const activeRef = state.hierarchies.find((h) => h.id === state.active_hierarchy_id);
      const trees: Record<string, StoredHierarchy> = activeRef ? { ...state.stored_hierarchies, [activeRef.id]: storeHierarchy(activeRef, state) } : { ...state.stored_hierarchies };
      const live = trees[state.active_hierarchy_id];
      const gateId = live && trees[ref.id] ? correspondingHierarchyId(live, action.gateId, trees[ref.id], trees, "gate") : null;
      if (!gateId) return state;
      const on = switchedOnGateIds(ref);
      const store = (next: CoreState, ids: readonly string[]): CoreState => {
        const hierarchies = next.hierarchies.map((h) => (h.id === ref.id ? withSwitchedOn(h, ids) : h));
        const stored = next.stored_hierarchies[ref.id];
        return { ...next, hierarchies, ...(stored ? { stored_hierarchies: { ...next.stored_hierarchies, [ref.id]: withSwitchedOn(stored, ids) } } : {}) };
      };
      if (action.on) {
        if (on.includes(gateId)) return state;
        return { ...store(state, [...on, gateId]), ...pushUndo(state), gate_version: state.gate_version + 1 };
      }
      // Off: the version it follows again, or given to what it follows first.
      let next = reduceCore(state, { type: "editGateIn", hierarchyId: ref.id, edit: { type: action.share ? "applyGateToGroup" : "revertGateToGroup", gateId } });
      next = store(next, on.filter((id) => id !== gateId));
      // A copy with nothing left of its own goes: the file follows its source again.
      const copyRef = next.hierarchies.find((h) => h.id === ref.id);
      const copy = treeOfId(next, ref.id);
      const source = treeOfId(next, ref.source_hierarchy_id);
      if (copyRef && copy && source && !switchedOnGateIds(copyRef).length && copyFollows(copy, source)) {
        next = reduceCore(next, { type: "assignFileHierarchies", assignments: { [action.fileId]: ref.source_hierarchy_id }, silent: true });
      }
      if (next === state) return state;
      return { ...next, ...pushUndo(state), gate_version: Math.max(next.gate_version, state.gate_version + 1) };
    }

    case "promoteCopyToTemplate": {
      if (promoteRefusal(state, action.copyId)) return state;
      const copyRef = state.hierarchies.find((h) => h.id === action.copyId)!;
      const parked = parkActiveHierarchy(state);
      const all = { ...state.stored_hierarchies, [parked.id]: parked };
      const copy = all[action.copyId];
      const template = all[copyRef.source_hierarchy_id!];
      // The template's gates take the copy's geometry, id by id; names and paint stay the template's.
      // A copy on channels of its own (its file labels a detector differently) gives each gate on
      // the template's channels, as Apply to the tree does (withGeometryOf).
      const gates = { ...template.gates };
      for (const [copyGateId, sourceId] of Object.entries(copy.source_gate_ids ?? {})) {
        const own = copy.gates[copyGateId];
        const source = template.gates[sourceId];
        if (own && source && !gateGeometryEquals(own, source)) gates[sourceId] = withGeometryOf(source, own);
      }
      const after: StoredHierarchy = { ...template, gates };
      const next = withTrees(state, resyncGroup(all, template, after), state.active_hierarchy_id);
      // Every file of the group follows the template again; their copies, this one included, go
      // with the move, and the template becomes live if the live tree was one of them -- except
      // the copy of a file on channels of its own, which stays and takes the template's
      // coordinates (followSourceAgain).
      const assignments: Record<string, string> = {};
      for (const [fileId, treeId] of Object.entries(state.file_hierarchies)) {
        const ref = state.hierarchies.find((h) => h.id === treeId);
        if (ref?.owner_sample_id && ref.source_hierarchy_id === template.id) assignments[fileId] = template.id;
      }
      return withOneUndoEntry(state, followSourceAgain(next, assignments));
    }

    case "followSourceAgain": {
      const next = followSourceAgain(state, action.assignments);
      return next === state ? state : withOneUndoEntry(state, next);
    }

    case "replaceHierarchyCopies": {
      if (!action.copies.length) return state;
      if (action.added?.length || action.assignments) {
        const { added, assignments, ...plain } = action;
        let next = state;
        if (added?.length) {
          next = reduceCore(next, { type: "addHierarchyCopies", copies: added, activeHierarchyId: next.active_hierarchy_id });
          if (next === state) return state;
        }
        const replaced = reduceCore(next, plain);
        if (replaced === next) return state;
        next = replaced;
        if (assignments) next = reduceCore(next, { type: "assignFileHierarchies", assignments });
        return withOneUndoEntry(state, next);
      }
      const parked = parkActiveHierarchy(state);
      const all = { ...state.stored_hierarchies, [parked.id]: parked };
      const ids = new Set<string>();
      for (const copy of action.copies) {
        const old = all[copy.id];
        if (!old?.owner_sample_id || copy.owner_sample_id !== old.owner_sample_id || ids.has(copy.id) ||
            !copy.root_population_id || !copy.populations[copy.root_population_id] ||
            Object.values(copy.populations).some((pop) => pop.gate_refs.some((ref) => !copy.gates[ref.gate_id]))) return state;
        ids.add(copy.id);
        all[copy.id] = copy;
      }
      const live = all[state.active_hierarchy_id];
      delete all[state.active_hierarchy_id];
      return {
        ...state, ...pushUndo(state),
        hierarchies: state.hierarchies.map((ref) => ids.has(ref.id) ? hierarchyRefFromStored(action.copies.find((copy) => copy.id === ref.id)!) : ref),
        stored_hierarchies: all,
        gates: live.gates, gate_order: live.gate_order, populations: live.populations,
        root_population_id: live.root_population_id, active_population_id: live.active_population_id,
        selected_pop_ids: live.selected_pop_ids,
        selected_gate_id: state.selected_gate_id && live.gates[state.selected_gate_id] ? state.selected_gate_id : null,
        selected_gate_ids: state.selected_gate_ids.filter((id) => live.gates[id]),
        gate_version: state.gate_version + 1,
      };
    }

    case "unlinkHierarchy": {
      const ref = state.hierarchies.find((hierarchy) => hierarchy.id === action.id);
      if (!ref?.owner_sample_id && !ref?.source_hierarchy_id) return state;
      const hierarchies = state.hierarchies.map((hierarchy) => (hierarchy.id === action.id ? unlinkedRef(hierarchy) : hierarchy));
      const stored = state.stored_hierarchies[action.id];
      return {
        ...state,
        ...pushUndo(state, false),
        hierarchies,
        stored_hierarchies: stored
          ? { ...state.stored_hierarchies, [action.id]: unlinkedRef(stored) }
          : state.stored_hierarchies,
        tree_version: state.tree_version + 1,
      };
    }

    case "setHierarchyStructureLocked": {
      const ref = state.hierarchies.find((hierarchy) => hierarchy.id === action.id);
      if (!ref?.owner_sample_id || ref.structure_locked === action.locked) return state;
      const hierarchies = state.hierarchies.map((hierarchy) =>
        hierarchy.id === action.id ? { ...hierarchy, structure_locked: action.locked } : hierarchy);
      const stored = state.stored_hierarchies[action.id];
      return {
        ...state,
        ...pushUndo(state, false),
        hierarchies,
        stored_hierarchies: stored
          ? { ...state.stored_hierarchies, [action.id]: { ...stored, structure_locked: action.locked } }
          : state.stored_hierarchies,
        tree_version: state.tree_version + 1,
      };
    }

    case "renameHierarchy": {
      const name = action.name.trim();
      const ref = state.hierarchies.find((h) => h.id === action.id);
      if (!ref || !name || ref.name === name) return state;
      // Its copies are named after it ("D2.fcs · <tree>", "D2.fcs · copy of <tree>", with a number
      // where two would clash); a copy still so named takes the new name, and one the user named
      // otherwise keeps it. The copies of an imported tree went on carrying the import's name.
      const renamed = new Map<string, string>([[action.id, name]]);
      const named = new RegExp(`^(.+ · (?:copy of )?)${ref.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+)?$`);
      for (const h of state.hierarchies) {
        const m = h.source_hierarchy_id === action.id ? named.exec(h.name) : null;
        if (m) renamed.set(h.id, `${m[1]}${name}${m[2] ?? ""}`);
      }
      const hierarchies = state.hierarchies.map((h) => (renamed.has(h.id) ? { ...h, name: renamed.get(h.id)! } : h));
      const stored_hierarchies = { ...state.stored_hierarchies };
      for (const [id, newName] of renamed) if (stored_hierarchies[id]) stored_hierarchies[id] = { ...stored_hierarchies[id], name: newName };
      return {
        ...state,
        ...pushUndo(state, false),
        hierarchies,
        stored_hierarchies,
        tree_version: state.tree_version + 1,
      };
    }

    case "makeCurrentHierarchy": {
      const target = state.hierarchies.find((h) => h.id === action.id);
      if (!target || isCopyRef(target)) return state;
      const parked = parkActiveHierarchy(state);
      const all: Record<string, StoredHierarchy> = { ...state.stored_hierarchies, [parked.id]: parked };
      const tree = all[target.id];
      if (!tree?.root_population_id) return state;
      const inFamily = (h: HierarchyRef) => familyOf(state, h.id) === target.id;
      // Each group has its own gates under every tree: a group that has none under this one yet
      // gets a tree in step with it, as a new group gets one under the current tree.
      const groupTrees: StoredHierarchy[] = [];
      for (const group of state.groups) {
        if (state.hierarchies.some((h) => h.owner_group_id === group.id && inFamily(h))) continue;
        const made = groupTreeOf(tree, group.id, group.name);
        if (made) groupTrees.push(made);
      }
      for (const made of groupTrees) all[made.id] = made;
      const groupTreeId = new Map<string, string>([
        ...state.hierarchies.filter((h) => h.owner_group_id && inFamily(h)).map((h) => [h.owner_group_id!, h.id] as [string, string]),
        ...groupTrees.map((made) => [made.owner_group_id!, made.id] as [string, string]),
      ]);
      // A file with tailoring of this tree is gated with its own copy of it, a file in a group
      // with the group's tree, and any other file with the tree itself, which an absent
      // assignment means once the tree is first in the list.
      const file_hierarchies: Record<string, string> = {};
      for (const [fileId, groupId] of Object.entries(state.file_groups)) {
        const id = groupTreeId.get(groupId);
        if (id) file_hierarchies[fileId] = id;
      }
      for (const h of state.hierarchies) {
        if (h.owner_sample_id && inFamily(h)) file_hierarchies[h.owner_sample_id] = h.id;
      }
      const hierarchies = [
        target,
        ...state.hierarchies.filter((h) => h.id !== target.id),
        ...groupTrees.map(hierarchyRefFromStored),
      ];
      const sameAssignments = Object.keys(file_hierarchies).length === Object.keys(state.file_hierarchies).length
        && Object.entries(file_hierarchies).every(([fileId, id]) => state.file_hierarchies[fileId] === id);
      if (currentHierarchyId(state) === target.id && state.hierarchies[0]?.id === target.id && !groupTrees.length && sameAssignments) return state;
      // A tree already current stays in view as it is (a file's copy of it may be the live one).
      const live = currentHierarchyId(state) === target.id ? state.active_hierarchy_id : target.id;
      let next = withTrees({ ...state, hierarchies, file_hierarchies }, all, live);
      // A file that moved to another group, or out of one, while this tree was parked has a copy
      // that still follows the group it left: it follows what it is under now, re-based with its
      // tailoring kept or, where it tailors nothing, replaced, as a move under the current tree does.
      const moved = new Map<string | null, string[]>();
      for (const h of next.hierarchies) {
        if (!h.owner_sample_id || !h.source_hierarchy_id || next.file_hierarchies[h.owner_sample_id] !== h.id) continue;
        const source = next.hierarchies.find((s) => s.id === h.source_hierarchy_id);
        if (!source || (source.owner_group_id === undefined && source.id !== target.id)) continue;
        const groupId = next.file_groups[h.owner_sample_id] ?? null;
        const expected = groupId ? groupTreeId.get(groupId) : target.id;
        if (!expected || source.id === expected) continue;
        moved.set(groupId, [...(moved.get(groupId) ?? []), h.owner_sample_id]);
      }
      for (const [groupId, fileIds] of moved) next = moveFilesToGroup(next, fileIds, groupId);
      return { ...next, ...pushUndo(state), gate_version: state.gate_version + 1, tree_version: state.tree_version + 1 };
    }

    case "addHierarchyFamily": {
      const incoming = [action.template, ...(action.copies ?? [])];
      const known = new Set(state.hierarchies.map((h) => h.id));
      const ids = new Set<string>();
      if (isCopyRef(action.template) || action.template.source_hierarchy_id) return state;
      const added: StoredHierarchy[] = [];
      for (const h of incoming) {
        if (!h.id || known.has(h.id) || ids.has(h.id) || !h.root_population_id || !h.populations[h.root_population_id]) return state;
        // Every reference resolves in the tree's own gates, and a copy follows a tree that arrives with it.
        if (Object.values(h.populations).some((pop) => pop.gate_refs.some((r) => !h.gates[r.gate_id]))) return state;
        if (h !== action.template && (!isCopyRef(h) || !h.source_hierarchy_id || !ids.has(h.source_hierarchy_id))) return state;
        ids.add(h.id);
        const populations = clonePops(h.populations);
        ensurePopColorSlots(populations, h.root_population_id);
        added.push({
          ...h,
          name: h.name.trim() || DEFAULT_HIERARCHY_NAME,
          gates: { ...h.gates },
          gate_order: h.gate_order.filter((id) => h.gates[id]),
          populations,
          active_population_id: h.active_population_id && populations[h.active_population_id] ? h.active_population_id : h.root_population_id,
          selected_pop_ids: h.selected_pop_ids.filter((id) => populations[id]),
        });
      }
      const stored_hierarchies = { ...state.stored_hierarchies };
      for (const h of added) stored_hierarchies[h.id] = h;
      // The tree in view and every file's gating stay as they are, so no membership changes.
      return {
        ...state,
        ...pushUndo(state, false),
        hierarchies: [...state.hierarchies, ...added.map(hierarchyRefFromStored)],
        stored_hierarchies,
        tree_version: state.tree_version + 1,
      };
    }

    case "deleteHierarchyFamily": {
      const ref = state.hierarchies.find((h) => h.id === action.id);
      if (!ref || isCopyRef(ref)) return state;
      const others = state.hierarchies.filter((h) => !isCopyRef(h) && h.id !== ref.id);
      if (!others.length) return state;
      // The current tree hands over first, so that what is deleted is parked and no file is on it.
      const base = currentHierarchyId(state) === ref.id ? reduceCore(state, { type: "makeCurrentHierarchy", id: others[0].id }) : state;
      const gone = new Set(base.hierarchies.filter((h) => familyOf(base, h.id) === ref.id).map((h) => h.id));
      if (gone.has(base.active_hierarchy_id)) return state;
      const hierarchies = base.hierarchies.filter((h) => !gone.has(h.id));
      const stored_hierarchies = { ...base.stored_hierarchies };
      for (const id of gone) delete stored_hierarchies[id];
      // A group whose only tree went with this one is no group (as on loading a workspace).
      const groups = base.groups.filter((g) => hierarchies.some((h) => h.owner_group_id === g.id));
      return withOneUndoEntry(state, {
        ...base,
        hierarchies,
        stored_hierarchies,
        file_hierarchies: Object.fromEntries(Object.entries(base.file_hierarchies).filter(([, id]) => !gone.has(id))),
        groups,
        file_groups: Object.fromEntries(Object.entries(base.file_groups).filter(([, gid]) => groups.some((g) => g.id === gid))),
        tree_version: state.tree_version + 1,
      });
    }

    case "deleteHierarchy": {
      if (state.hierarchies.length < 2 || !state.hierarchies.some((h) => h.id === action.id)) return state;
      // A template's copies lose their link rather than their tree: each becomes a hierarchy of
      // its own, still gating its file, with nothing left to follow.
      const hierarchies = state.hierarchies
        .filter((h) => h.id !== action.id)
        .map((h) => (h.source_hierarchy_id === action.id ? unlinkedRef(h) : h));
      const unlinkedStored: Record<string, StoredHierarchy> = {};
      for (const h of state.hierarchies) {
        if (h.source_hierarchy_id !== action.id) continue;
        const stored = state.stored_hierarchies[h.id];
        if (stored) unlinkedStored[h.id] = unlinkedRef(stored);
      }
      // Files gated directly under it fall back to the first hierarchy, which is what an absent
      // assignment means; files on its copies keep them, now as trees of their own.
      const file_hierarchies = Object.fromEntries(
        Object.entries(state.file_hierarchies).filter(([, id]) => id !== action.id),
      );
      if (action.id !== state.active_hierarchy_id) {
        const stored_hierarchies = { ...state.stored_hierarchies, ...unlinkedStored };
        delete stored_hierarchies[action.id];
        return { ...state, ...pushUndo(state, false), hierarchies, stored_hierarchies, file_hierarchies, tree_version: state.tree_version + 1 };
      }
      // Deleting the active hierarchy: the next one in the menu becomes live.
      const next = hierarchies[0];
      const target = { ...state.stored_hierarchies, ...unlinkedStored }[next.id];
      if (!target) return state;
      const stored_hierarchies = { ...state.stored_hierarchies, ...unlinkedStored };
      delete stored_hierarchies[next.id];
      return {
        ...state,
        ...pushUndo(state),
        hierarchies,
        active_hierarchy_id: next.id,
        stored_hierarchies,
        file_hierarchies,
        // The deleted hierarchy's gates go with it; the next one brings its own.
        gates: target.gates,
        gate_order: target.gate_order,
        populations: target.populations,
        root_population_id: target.root_population_id,
        active_population_id: target.active_population_id && target.populations[target.active_population_id]
          ? target.active_population_id
          : target.root_population_id,
        selected_gate_id: null,
        selected_gate_ids: [],
        selected_pop_ids: target.selected_pop_ids.filter((id) => target.populations[id]),
        gate_version: state.gate_version + 1,
      };
    }

    case "deleteGates": {
      const ids = [...new Set(action.gateIds)].filter((id) => id in state.gates);
      if (ids.length === 0) return state;
      const idSet = new Set(ids);
      const populations = clonePops(state.populations);
      // Cascade: quadrant gates take their populations with them (reparent children).
      for (const gid of ids) {
        if (state.gates[gid]?.gate_type !== "quadrant") continue;
        const quadPops = Object.keys(populations).filter((pid) =>
          populations[pid].gate_refs.some((r) => r.gate_id === gid),
        );
        for (const pid of quadPops) {
          if (populations[pid]) removePopulationReparentChildren(populations, pid);
        }
      }
      // Drop the gates and any remaining gate_refs pointing at them.
      const gates = { ...state.gates };
      for (const gid of ids) delete gates[gid];
      for (const pid of Object.keys(populations)) {
        const pop = populations[pid];
        if (pop.gate_refs.some((r) => idSet.has(r.gate_id))) {
          pop.gate_refs = pop.gate_refs.filter((r) => !idSet.has(r.gate_id));
        }
      }
      if (state.root_population_id) sortPopulationTree(populations, state.root_population_id);
      // Each hierarchy owns its gates, so the parked ones are untouched: a hierarchy that holds
      // a gate under the same id (a duplicate, or an old workspace's shared ids) keeps it.
      const active =
        state.active_population_id && populations[state.active_population_id]
          ? state.active_population_id
          : state.root_population_id;
      return {
        ...state,
        ...pushUndo(state),
        gates,
        gate_order: state.gate_order.filter((g) => g in gates),
        populations,
        selected_gate_id: state.selected_gate_id && idSet.has(state.selected_gate_id) ? null : state.selected_gate_id,
        selected_gate_ids: state.selected_gate_ids.filter((g) => !idSet.has(g)),
        active_population_id: active,
        selected_pop_ids: state.selected_pop_ids.filter((id) => populations[id]),
        gate_version: state.gate_version + 1,
      };
    }

    case "importGating": {
      const shouldMerge = action.mode === "merge" && state.root_population_id !== null &&
        state.populations[state.root_population_id] !== undefined;
      const graph = shouldMerge
        ? mergeGatingStrategies(
            {
              gates: state.gates,
              gate_order: state.gate_order,
              populations: state.populations,
              root_population_id: state.root_population_id!,
            },
            {
              gates: action.gates,
              gate_order: action.gate_order,
              populations: action.populations,
              root_population_id: action.root_population_id,
            },
            action.attachTo && state.populations[action.attachTo] ? action.attachTo : state.root_population_id!,
          )
        : action;
      // GatingML populations carry no colorSlot — backfill so imported pops get stable, frozen colours.
      const importedPops = clonePops(graph.populations);
      ensurePopColorSlots(importedPops, graph.root_population_id);
      // Replacing the active hierarchy no longer touches the parked ones: each owns its gates,
      // so there is nothing to retain on their behalf. This used to hold on to any gate a parked
      // hierarchy referenced, which is what made one shared table necessary in the first place.
      // A rectangle arriving without an edge rule is closed (models.ts, RectangleBounds); it is
      // stated here so that a file saved from now on says so.
      const gates = withExplicitRectangleBounds(graph.gates);
      const gate_order = graph.gate_order;
      const activePopulationId = shouldMerge && state.active_population_id && importedPops[state.active_population_id]
        ? state.active_population_id
        : graph.root_population_id;
      return {
        ...state,
        ...(action.clearHistory ? { undo: [], redo: [] } : pushUndo(state)),
        gates,
        gate_order,
        populations: importedPops,
        root_population_id: graph.root_population_id,
        active_population_id: activePopulationId,
        selected_gate_id: shouldMerge && state.selected_gate_id && graph.gates[state.selected_gate_id]
          ? state.selected_gate_id
          : null,
        selected_pop_ids: shouldMerge
          ? state.selected_pop_ids.filter((id) => importedPops[id])
          : [],
        selected_gate_ids: shouldMerge
          ? state.selected_gate_ids.filter((id) => graph.gates[id])
          : [],
        gate_version: state.gate_version + 1,
      };
    }

    case "loadWorkspace": {
      // Restore a saved gating tree wholesale (fresh undo history). Backfill colorSlot for pops from
      // a pre-colorSlot workspace or a GatingML import (which has none), so colours are stable + frozen.
      const loadedPops = clonePops(action.populations);
      ensurePopColorSlots(loadedPops, action.root_population_id);
      const hierarchies = action.hierarchies?.length
        ? action.hierarchies.map((h) => ({ ...h }))
        : [{ id: DEFAULT_HIERARCHY_ID, name: DEFAULT_HIERARCHY_NAME }];
      // A group whose tree is missing is no group; a membership naming no listed group is dropped.
      const loadedGroups = (action.groups ?? []).filter((g) => hierarchies.some((h) => h.owner_group_id === g.id));
      const active_hierarchy_id = action.active_hierarchy_id && hierarchies.some((h) => h.id === action.active_hierarchy_id)
        ? action.active_hierarchy_id
        : hierarchies[0].id;
      const stored_hierarchies: Record<string, StoredHierarchy> = {};
      for (const h of action.stored_hierarchies ?? []) {
        if (h.id === active_hierarchy_id || !hierarchies.some((ref) => ref.id === h.id)) continue;
        const pops = clonePops(h.populations);
        ensurePopColorSlots(pops, h.root_population_id);
        // A gate's tailoring switch is on the record in the hierarchy list as well; either copy holds it.
        const switched = switchedOnGateIds(h).length ? switchedOnGateIds(h) : switchedOnGateIds(hierarchies.find((ref) => ref.id === h.id));
        // A workspace saved before rectangles carried an edge rule evaluated them closed, which
        // is what a rectangle without one means; the rule is stated so the next save records it.
        stored_hierarchies[h.id] = withSwitchedOn({
          ...h,
          ...(h.gates ? { gates: withExplicitRectangleBounds(h.gates) } : {}),
          populations: pops,
          selected_pop_ids: [],
        }, switched);
      }
      return {
        ...state,
        gates: withExplicitRectangleBounds(action.gates),
        gate_order: action.gate_order,
        populations: loadedPops,
        root_population_id: action.root_population_id,
        active_population_id: action.active_population_id,
        selected_gate_id: action.selected_gate_id,
        selected_pop_ids: [],
        selected_gate_ids: [],
        hierarchies,
        active_hierarchy_id,
        stored_hierarchies,
        file_hierarchies: knownAssignments(action.file_hierarchies ?? {}, hierarchies),
        groups: loadedGroups,
        file_groups: Object.fromEntries(Object.entries(action.file_groups ?? {}).filter(([, gid]) => loadedGroups.some((g) => g.id === gid))),
        gate_version: state.gate_version + 1,
        undo: [],
        redo: [],
      };
    }

    case "assignFileHierarchies": {
      const known = new Set(state.hierarchies.map((h) => h.id));
      const next = { ...state.file_hierarchies };
      let changed = false;
      for (const [fileId, treeId] of Object.entries(action.assignments)) {
        if (treeId === null || !known.has(treeId)) {
          if (fileId in next) { delete next[fileId]; changed = true; }
        } else if (next[fileId] !== treeId) {
          next[fileId] = treeId; changed = true;
        }
      }
      if (!changed) return state;
      const assigned = { ...state, file_hierarchies: next };
      // Silent: the same move, orphan copies dropped the same way, but history untouched; a
      // navigation that drops an untailored copy loses nothing worth an entry.
      if (action.silent) return { ...dropOrphanCopies(assigned), undo: state.undo, redo: state.redo, gate_version: state.gate_version + 1 };
      return withOneUndoEntry(state, dropOrphanCopies(assigned));
    }

    case "removeFiles": {
      const removed = new Set(action.fileIds);
      const without = (entries: Snapshot[]): Snapshot[] => entries.map((entry) => {
        const { affects_gating: affectsGating, ...graph } = entry;
        const before: CoreState = { ...state, ...graph };
        const after = withoutFiles(before, removed);
        return after === before ? entry : snapshot(after, affectsGating);
      });
      const next = withoutFiles(state, removed);
      const undo = without(state.undo);
      const redo = without(state.redo);
      if (next === state && undo.every((entry, i) => entry === state.undo[i]) && redo.every((entry, i) => entry === state.redo[i])) return state;
      return { ...next, undo, redo, gate_version: next === state ? state.gate_version : Math.max(next.gate_version, state.gate_version + 1) };
    }

    case "clearGateSelection":
      return { ...state, selected_gate_ids: [] };

    case "clearPopSelection":
      return { ...state, selected_pop_ids: [] };

    case "sortGatesAlpha": {
      const order = [...state.gate_order].sort((a, b) => {
        const na = (state.gates[a]?.name || a).toLowerCase();
        const nb = (state.gates[b]?.name || b).toLowerCase();
        return na < nb ? -1 : na > nb ? 1 : a < b ? -1 : a > b ? 1 : 0;
      });
      return { ...state, gate_order: order };
    }

    case "sortPopulationsAlpha": {
      if (!state.root_population_id || !state.populations[state.root_population_id]) return state;
      const populations = clonePops(state.populations);
      sortPopulationTreeAlpha(populations, state.root_population_id);
      const changed = Object.keys(state.populations).some((popId) =>
        !sameStringArray(
          state.populations[popId].children,
          populations[popId]?.children ?? [],
        ),
      );
      if (!changed) return state;
      return {
        ...state,
        ...pushUndo(state, false),
        populations,
        tree_version: state.tree_version + 1,
      };
    }

    case "adoptStrategy":
      return sameGatingStructure(state, action.base) ? withOneUndoEntry(state, action.next) : state;

    case "undo": {
      if (state.undo.length === 0) return state;
      const prev = state.undo[0];
      const { affects_gating: affectsGating, ...previousGraph } = prev;
      return {
        ...state,
        ...previousGraph,
        undo: state.undo.slice(1),
        redo: [snapshot(state, affectsGating), ...state.redo].slice(0, MAX_UNDO),
        gate_version: affectsGating ? state.gate_version + 1 : state.gate_version,
        tree_version: affectsGating ? state.tree_version : state.tree_version + 1,
      };
    }

    case "redo": {
      if (state.redo.length === 0) return state;
      const next = state.redo[0];
      const { affects_gating: affectsGating, ...nextGraph } = next;
      return {
        ...state,
        ...nextGraph,
        redo: state.redo.slice(1),
        undo: [snapshot(state, affectsGating), ...state.undo].slice(0, MAX_UNDO),
        gate_version: affectsGating ? state.gate_version + 1 : state.gate_version,
        tree_version: affectsGating ? state.tree_version : state.tree_version + 1,
      };
    }

    default:
      // Every Action type has its case above, or this does not compile. At run time an action from
      // outside the type (an untyped caller) is still ignored, as before.
      assertNever(action);
      return state;
  }
}

/** Compile-time exhaustiveness: `action` is `never` only when every Action type has its case. */
function assertNever(_action: never): void {}

/** Drop quadrant gates once no population references them any more
 *  (.prune_orphaned_quadrant_gates). Poly/rect gates persist even if unreferenced. */
function pruneOrphanQuadrantGates(
  gates: Record<string, Gate>,
  populations: PopulationMap,
): Record<string, Gate> {
  const referenced = new Set<string>();
  for (const pid of Object.keys(populations)) {
    for (const ref of populations[pid].gate_refs) referenced.add(ref.gate_id);
  }
  let changed = false;
  const out: Record<string, Gate> = {};
  for (const gid of Object.keys(gates)) {
    if (gates[gid].gate_type === "quadrant" && !referenced.has(gid)) {
      changed = true;
      continue;
    }
    out[gid] = gates[gid];
  }
  return changed ? out : gates;
}

/** Shallow-clone each population (so applyGatingStrategy's count writes don't
 *  mutate a prior snapshot); children arrays are replaced on structural edits. */
function clonePops(pops: PopulationMap): PopulationMap {
  const out: PopulationMap = {};
  for (const k of Object.keys(pops)) out[k] = { ...pops[k], children: [...pops[k].children] };
  return out;
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameGateRefs(left: readonly GateRef[], right: readonly GateRef[]): boolean {
  return left.length === right.length && left.every((ref, index) => {
    const next = right[index];
    return !!next &&
      ref.gate_id === next.gate_id &&
      ref.include === next.include &&
      ref.quadrant === next.quadrant;
  });
}

function validPopulationGateRefs(
  gates: Readonly<Record<string, Gate>>,
  refs: readonly GateRef[],
): boolean {
  const seen = new Set<string>();
  for (const ref of refs) {
    const gate = gates[ref.gate_id];
    const key = `${ref.gate_id}:${ref.quadrant ?? ""}`;
    if (!gate || seen.has(key)) return false;
    seen.add(key);
    if (
      (gate.gate_type === "quadrant" &&
        (!Number.isInteger(ref.quadrant) || ref.quadrant! < 1 || ref.quadrant! > 4)) ||
      (gate.gate_type !== "quadrant" && ref.quadrant !== undefined)
    ) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Derived stats — apply the strategy and compute the tree's counts/percentages
// ---------------------------------------------------------------------------

export interface TreeStats {
  event_count: Record<string, number | null>;
  percent_of_parent: Record<string, number | null>;
  percent_of_total: Record<string, number | null>;
  /**
   * Per population, its parent's events with no value (NaN) on a referenced gate's axis, which are
   * counted outside that gate (applyGatingStrategy). A population left out, or no record, means none.
   */
  not_evaluated?: Record<string, number>;
}

export interface Derived {
  masks: MaskMap;
  stats: TreeStats;
  gateCounts: Record<string, GateCount>;
  activeMask: Uint8Array | null;
  /** Events to DRAW: union of the checked populations, else the active population. */
  displayMask: Uint8Array | null;
  /** Number of checked populations contributing to displayMask (0 → just the active pop). */
  displayPopCount: number;
  populations: PopulationMap; // with event_count / percent_of_parent filled in
}

export interface PopulationDisplaySelection {
  activeMask: Uint8Array | null;
  /** Events to draw: union of checked populations, otherwise the active population. */
  displayMask: Uint8Array | null;
  displayPopCount: number;
}

/** Expensive results that depend on data/gates, but not on the active population. */
export interface GatingDerived {
  masks: MaskMap;
  stats: TreeStats;
  populations: PopulationMap;
  gateMasks: GateMaskCache;
}

const EMPTY_DERIVED: Derived = {
  masks: {},
  stats: { event_count: {}, percent_of_parent: {}, percent_of_total: {} },
  gateCounts: {},
  activeMask: null,
  displayMask: null,
  displayPopCount: 0,
  populations: {},
};

const EMPTY_GATING_DERIVED: GatingDerived = {
  masks: {},
  stats: { event_count: {}, percent_of_parent: {}, percent_of_total: {} },
  populations: {},
  gateMasks: {},
};

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/**
 * One gate-mask memo per sample, so a regate only recomputes the gates that actually changed.
 *
 * Weakly held: a sample that leaves the workspace takes its memo with it. Each pooled sample
 * keeps its own, since a mask belongs to the columns it was measured on.
 */
const gateMaskMemos = new WeakMap<Sample, GateMaskMemo>();

/**
 * The memo for a file's own tree while another tree of its family is live (recomputeGatingUnder):
 * kept apart from the live tree's, since a memo forgets every gate it is not given.
 */
const ownTreeMaskMemos = new WeakMap<Sample, GateMaskMemo>();

/**
 * Drops a sample's gate-mask memos at once, for a sample released as it leaves the workspace
 * (Sample.release): weakly held, they would otherwise stay as long as anything holds the sample.
 */
export function releaseGateMaskMemos(sample: Sample): void {
  gateMaskMemos.delete(sample);
  ownTreeMaskMemos.delete(sample);
}

/** Recompute full-data gate masks, population masks, and tree stats. */
export function recomputeGating(sample: Sample | null, state: CoreState): GatingDerived {
  return recomputeGatingWith(sample, state, gateMaskMemos);
}

/** The parts of a tree its gating reads. */
type GatingTree = Pick<CoreState, "gates" | "populations" | "root_population_id">;

/**
 * A file's gating under the tree it is gated under, `own`, while another tree of its family is
 * live (`live`: the tree itself, or a group's copy, while the file keeps its tailored gates):
 * each live population's mask and counts are its counterpart's in `own` (`counterpart`, by
 * provenance), and a live population with no counterpart there holds no event and no count. The
 * live tree's gate masks ride along, so the gates drawn on the plot, which edits move, are counted
 * within the file's own populations. Evaluated with the live tree's gates instead, a tailored file
 * showed the tree's gating and not its own, and none at all on a gate whose channel it labels
 * differently.
 */
export function recomputeGatingUnder(
  sample: Sample | null,
  live: CoreState,
  own: GatingTree,
  counterpart: (livePopulationId: string) => string | null,
): GatingDerived {
  if (!sample || !live.root_population_id || !own.root_population_id) return recomputeGating(sample, live);
  return gatingKeyedByLiveTree(sample, live, recomputeOwnTreeGating(sample, own), own.root_population_id, counterpart);
}

/**
 * A file's own tree's gating, with a memo of its own (recomputeGatingUnder): its populations and
 * gates do not change while the live tree is edited, so the caller can keep the result and only
 * key it by the live tree again (gatingKeyedByLiveTree).
 */
export function recomputeOwnTreeGating(sample: Sample | null, own: GatingTree): GatingDerived {
  return recomputeGatingWith(sample, own, ownTreeMaskMemos);
}

/** `own`, a file's own tree's gating, keyed by the live tree's populations; see recomputeGatingUnder. */
export function gatingKeyedByLiveTree(
  sample: Sample | null,
  live: CoreState,
  own: GatingDerived,
  ownRootId: string,
  counterpart: (livePopulationId: string) => string | null,
): GatingDerived {
  if (!sample || !live.root_population_id || !Object.keys(own.populations).length) return recomputeGating(sample, live);
  let memo = gateMaskMemos.get(sample);
  if (!memo) {
    memo = createGateMaskMemo();
    gateMaskMemos.set(sample, memo);
  }
  const gateMasks = computeGateMasks(live.gates, sample.gateAssayData(), memo);
  const n = sample.fcs.nEvents;
  /** Each live population's counterpart in `own`, or null: the mapping the masks are keyed by. */
  const ownIdOf: Record<string, string | null> = {};
  const populations: PopulationMap = {};
  const event_count: Record<string, number | null> = {};
  const percent_of_parent: Record<string, number | null> = {};
  const percent_of_total: Record<string, number | null> = {};
  for (const [pid, pop] of Object.entries(live.populations)) {
    const ownId = pid === live.root_population_id ? ownRootId : counterpart(pid);
    const found = ownId !== null && own.populations[ownId] !== undefined;
    ownIdOf[pid] = found ? ownId : null;
    event_count[pid] = found ? own.stats.event_count[ownId!] ?? null : null;
    percent_of_parent[pid] = found ? own.stats.percent_of_parent[ownId!] ?? null : null;
    percent_of_total[pid] = found ? own.stats.percent_of_total[ownId!] ?? null : null;
    populations[pid] = { ...pop, event_count: event_count[pid], percent_of_parent: percent_of_parent[pid] };
  }
  const keyedMasks = (): MaskMap => {
    const ownMasks = own.masks;
    const none = new Uint8Array(n);
    const masks: MaskMap = {};
    for (const [pid, ownId] of Object.entries(ownIdOf)) masks[pid] = ownId !== null ? ownMasks[ownId] ?? none : none;
    return masks;
  };
  return withRetainedMasks<GatingDerived>(
    { stats: { event_count, percent_of_parent, percent_of_total }, populations, gateMasks },
    keyedMasks(),
    keyedMasks,
    keyedGatingScope,
    sample,
    `${live.root_population_id}\u0000${ownRootId}`,
  );
}

/** The family scope of gatingKeyedByLiveTree's results (gatingMaskRetention). */
const keyedGatingScope = {};

function recomputeGatingWith(sample: Sample | null, state: GatingTree, memos: WeakMap<Sample, GateMaskMemo>): GatingDerived {
  if (!sample || !state.root_population_id || Object.keys(state.populations).length === 0) {
    return EMPTY_GATING_DERIVED;
  }
  const data = sample.gateAssayData();
  let memo = memos.get(sample);
  if (!memo) {
    memo = createGateMaskMemo();
    memos.set(sample, memo);
  }
  const gateMasks = computeGateMasks(state.gates, data, memo);
  // The newest result of this tree on this sample, when it was made from the very same gates,
  // tree and gate masks: the same answer, so it is returned rather than made again (and rather than
  // two results of one tree each pushing the other's masks out, gatingMaskRetention).
  const newest = newestResult<GatingDerived>(memos, sample, state.root_population_id);
  const madeFrom = newest ? gatingInputs.get(newest) : undefined;
  if (newest && madeFrom && madeFrom.gates === state.gates && madeFrom.populations === state.populations && sameMasks(madeFrom.gateMasks, gateMasks)) {
    return newest;
  }
  const pops = clonePops(state.populations);
  // The last gating of this tree on this sample, when only gate masks changed since: populations
  // that depend on none of the changed masks are taken from it (a moved leaf gate regates only the
  // leaves that use it). Each such population's members are the same, so its mask and count are.
  const reuse = reuseOfLastGating(lastGatings.get(memos)?.get(sample), state, data.n, gateMasks);
  const { masks, populations, notEvaluated } = applyGatingStrategy(
    state.gates,
    pops,
    state.root_population_id,
    data,
    gateMasks,
    reuse,
  );

  const rootCount = populations[state.root_population_id].event_count ?? 0;
  // Of total is not available (null) in a file with no events, and for a population whose count is
  // not available; it was 0, and 100 for the root of an empty file.
  const event_count: Record<string, number | null> = {};
  const percent_of_parent: Record<string, number | null> = {};
  const percent_of_total: Record<string, number | null> = {};
  for (const pid of Object.keys(populations)) {
    const pop = populations[pid];
    event_count[pid] = pop.event_count;
    percent_of_parent[pid] = pop.percent_of_parent;
    if (rootCount <= 0 || pop.event_count === null) percent_of_total[pid] = null;
    else if (pid === state.root_population_id) percent_of_total[pid] = 100;
    else percent_of_total[pid] = round2((pop.event_count / rootCount) * 100);
  }

  let byMemo = lastGatings.get(memos);
  if (!byMemo) lastGatings.set(memos, (byMemo = new WeakMap()));
  byMemo.set(sample, { populations: state.populations, rootId: state.root_population_id, n: data.n, gateMasks, masks, counts: event_count, notEvaluated });

  const result = withRetainedMasks<GatingDerived>(
    { stats: { event_count, percent_of_parent, percent_of_total, not_evaluated: notEvaluated }, populations, gateMasks },
    masks,
    masksRebuiltFrom(sample, state.gates, state.populations, state.root_population_id, gateMasks),
    memos,
    sample,
    state.root_population_id,
  );
  gatingInputs.set(result, { gates: state.gates, populations: state.populations, gateMasks });
  return result;
}

/**
 * What a result's masks are rebuilt from once given up (gatingMaskRetention): the tree and every
 * gate's mask as first computed, so the same function sees the same inputs whatever the sample
 * holds by then. Made here, apart from recomputeGatingWith: a closure keeps its whole enclosing
 * scope, and there it would keep whatever else that scope holds.
 */
function masksRebuiltFrom(
  sample: Sample,
  gates: CoreState["gates"],
  treePopulations: PopulationMap,
  rootId: string,
  gateMasks: GateMaskCache,
): () => MaskMap {
  return () => applyGatingStrategy(gates, clonePops(treePopulations), rootId, sample.gateAssayData(), gateMasks).masks;
}

/** What each result of recomputeGatingWith was made from. */
const gatingInputs = new WeakMap<GatingDerived, { gates: CoreState["gates"]; populations: PopulationMap; gateMasks: GateMaskCache }>();

function sameMasks(a: GateMaskCache, b: GateMaskCache): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/**
 * The last gating of the same tree, if only gate masks changed since. A function of its own, not
 * closures in recomputeGatingWith: a closure there would keep that scope, and the last gating's
 * masks with it, for as long as anything keeps a closure made there.
 */
function reuseOfLastGating(last: LastGating | undefined, state: GatingTree, n: number, gateMasks: GateMaskCache): GatingReuse | undefined {
  if (!last || last.populations !== state.populations || last.rootId !== state.root_population_id || last.n !== n) return undefined;
  const keys = Object.keys(gateMasks);
  if (keys.length !== Object.keys(last.gateMasks).length) return undefined;
  const changed = new Set<string>();
  for (const key of keys) {
    if (!(key in last.gateMasks)) return undefined;
    if (gateMasks[key] !== last.gateMasks[key]) changed.add(key);
  }
  return { masks: last.masks, counts: last.counts, notEvaluated: last.notEvaluated, changed };
}

interface LastGating {
  populations: PopulationMap;
  rootId: string;
  n: number;
  gateMasks: GateMaskCache;
  masks: MaskMap;
  counts: Record<string, number | null>;
  notEvaluated: Record<string, number>;
}

/** The last gating made with each memo map for each sample, and what it was made from (recomputeGatingWith). */
const lastGatings = new WeakMap<object, WeakMap<Sample, LastGating>>();

/**
 * Derive the cheap, selection-specific view from stable gating results. This runs
 * when the active/checked population changes without recalculating any gate geometry.
 */
export function derivePopulationView(
  sample: Sample | null,
  state: CoreState,
  gating: GatingDerived,
): Derived {
  if (!sample || !state.root_population_id || Object.keys(gating.populations).length === 0) {
    return EMPTY_DERIVED;
  }
  const { stats, populations, gateMasks } = gating;
  const data = sample.gateAssayData();

  const { activeMask, displayMask, displayPopCount } =
    derivePopulationDisplaySelection(sample, state, gating);
  const gateCounts = gateCountsReusing(sample, state.gates, activeMask, data, gateMasks);

  // The masks stay the gating's, read through it and not copied, so a superseded view holds none
  // of them (gatingMaskRetention).
  const view = { stats, gateCounts, activeMask, displayMask, displayPopCount, populations } as Omit<Derived, "masks">;
  Object.defineProperty(view, "masks", { enumerable: true, get: () => gating.masks });
  return view as Derived;
}

/** The last gate counts made for each sample, and what they were counted from. */
const gateCountMemos = new WeakMap<Sample, { activeMask: Uint8Array | null; gateMasks: GateMaskCache; counts: Record<string, GateCount> }>();

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * computeGateCounts, counting again only the gates whose masks changed since the sample's last
 * counts, when the population they are counted within holds the same events: each gate's count
 * depends only on its own mask(s) and that population's events, so a gate whose mask objects are
 * the same keeps the same count. After a gate move this counts one gate over the file, not every
 * gate (about 0.23 s per move on a 3.2M-event, 26-gate workspace).
 */
function gateCountsReusing(
  sample: Sample,
  gates: Record<string, Gate>,
  activeMask: Uint8Array | null,
  data: GateAssayData,
  gateMasks: GateMaskCache,
): Record<string, GateCount> {
  const previous = gateCountMemos.get(sample);
  let counts: Record<string, GateCount>;
  if (!previous || !sameBytes(previous.activeMask, activeMask)) {
    counts = computeGateCounts(gates, activeMask, data, gateMasks);
  } else {
    const keysOf = (gid: string): string[] => gates[gid].gate_type === "quadrant"
      ? [1, 2, 3, 4].map((q) => gateMaskKey(gid, q))
      : [gateMaskKey(gid)];
    const changed: Record<string, Gate> = {};
    for (const gid of Object.keys(gates)) {
      const kept = previous.counts[gid] !== undefined &&
        keysOf(gid).every((key) => gateMasks[key] !== undefined && gateMasks[key] === previous.gateMasks[key]);
      if (!kept) changed[gid] = gates[gid];
    }
    const fresh = computeGateCounts(changed, activeMask, data, gateMasks);
    counts = {};
    for (const gid of Object.keys(gates)) counts[gid] = fresh[gid] ?? previous.counts[gid];
  }
  gateCountMemos.set(sample, { activeMask, gateMasks, counts });
  return counts;
}

/**
 * Select the active/checked-population masks without recomputing gate counts.
 * The combined-sample gating display uses this cheap path for inactive files so
 * changing populations never scans every event once per gate and per file.
 */
export function derivePopulationDisplaySelection(
  sample: Sample | null,
  state: CoreState,
  gating: GatingDerived,
): PopulationDisplaySelection {
  if (!sample || !state.root_population_id || Object.keys(gating.populations).length === 0) {
    return { activeMask: null, displayMask: null, displayPopCount: 0 };
  }

  const activeId = state.active_population_id ?? state.root_population_id;
  const activeMask = gating.masks[activeId] ?? gating.masks[state.root_population_id] ?? null;
  const selectedIds = (state.selected_pop_ids ?? [])
    .filter((id) => gating.masks[id] && id !== state.root_population_id);
  if (selectedIds.length === 0) {
    return { activeMask, displayMask: activeMask, displayPopCount: 0 };
  }

  const union = new Uint8Array(sample.fcs.nEvents);
  for (const id of selectedIds) {
    const mask = gating.masks[id];
    for (let index = 0; index < union.length; index++) {
      if (mask[index]) union[index] = 1;
    }
  }
  return { activeMask, displayMask: union, displayPopCount: selectedIds.length };
}

/** One-shot compatibility helper for non-React callers and tests. */
export function recompute(sample: Sample | null, state: CoreState): Derived {
  return derivePopulationView(sample, state, recomputeGating(sample, state));
}
