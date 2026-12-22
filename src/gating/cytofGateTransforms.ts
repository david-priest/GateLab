// cytofGateTransforms.ts — a mass cytometry gate records the display transform it is read in.
//
// A gate drawn on CyTOF data before 2026-12-15 was stored in display coordinates with no record of
// the transform it was drawn under (a "legacy CyTOF gate"). Each file read it in its own current
// display (sample.ts gatingDataFor), so its raw region followed each file's arcsinh cofactor. Pooled
// drawing and the agent's per-file edges then disagreed with the counts (design note "GateLab
// architecture changes against recurring defects", section 4: STRAT-2, STRAT-6, ILLU-1, HEAD-1,
// HEAD-2, CHOR-3, COMP-2).
//
// recordLegacyCytofTransforms runs when a workspace is opened (sessionFromWorkspace, which feeds the
// file open, Revert and the hosted restore; and the headless reader) and when a saved gating state
// is restored. Each legacy gate takes the transform of the files that read it, so no count changes:
// a display gate with a transform is read on the raw column through that transform (pinnedColumn),
// which is the computation gatingColumn makes for the file's own transform, value for value.
// Where the files reading one tree disagree (a Gating-ML import at another cofactor, cofactors set
// per file), the tree's gate records the transform most of them read it in (ties: the first file
// in the workspace's order), and each other file gets its own copy of the tree, as "Tailor for this
// file" makes one, whose gate records that file's transform (David, 2026-12-15, option b).
//
// Outside src/engine on purpose: it composes exported functions and changes none of them.

import type { Gate, GateTransforms, PopulationMap, TransformSpec } from "../engine/models";
import {
  cloneHierarchyTree,
  DEFAULT_HIERARCHY_ID,
  DEFAULT_HIERARCHY_NAME,
  fileHierarchyId,
  uniqueHierarchyName,
  type HierarchyRef,
  type StoredHierarchy,
} from "../engine/hierarchies";
import type { Sample } from "../engine/sample";
import { isCytofRawChannel } from "../engine/transforms";
import type { Action } from "../store";
import type { TailoringReasons } from "../reports/tailoringReport";

type LoadWorkspaceAction = Extract<Action, { type: "loadWorkspace" }>;

/** How one loaded file reads a gate that records no transform for an axis. */
export interface FileGateTransforms {
  readonly id: string;
  readonly name: string;
  /** A gate with no space is raw on flow; only mass cytometry reads it in the display. */
  readonly instrument: "flow" | "cytof";
  /** The transform the file reads the channel in (sample.transformSpec); null when it has no such channel. */
  readonly transformOf: (channel: string) => TransformSpec | null;
}

/** A loaded file as recordLegacyCytofTransforms needs it, from its sample. */
export function fileGateTransforms(
  id: string,
  name: string,
  sample: Pick<Sample, "instrument" | "index" | "transformSpec" | "arcsinhCofactor">,
): FileGateTransforms {
  return {
    id,
    name,
    instrument: sample.instrument,
    transformOf: (channel) => (sample.index(channel) === undefined ? null : legacyTransformOf(sample, channel)),
  };
}

/**
 * The transform a legacy gate was drawn and counted in on this file. That is the file's
 * transformSpec, except on a mass cytometry channel whose $PnN is Time, Event_length,
 * Cell_length or File_number and whose key is a $PnS that is not: before T-D2 was fixed the
 * linear channels were decided by the key, so such a channel was drawn and gated on arcsinh at
 * the file's cofactor, and a gate drawn on it then holds arcsinh coordinates. Recording that
 * keeps its events; the file itself now shows the channel linear.
 */
function legacyTransformOf(sample: Pick<Sample, "instrument" | "transformSpec" | "arcsinhCofactor">, channel: string): TransformSpec {
  const spec = sample.transformSpec(channel);
  if (sample.instrument === "cytof" && spec.kind === "identity" && !isCytofRawChannel(channel)) {
    return { kind: "asinh", cofactor: sample.arcsinhCofactor };
  }
  return spec;
}

/** A file given its own copy of a tree, with the gates that record its transform there. */
export interface TailoredForTransform {
  fileId: string;
  fileName: string;
  /** The tree the file was gated under, and its copy. */
  treeId: string;
  copyId: string;
  /** Names of the gates that record the file's own transform in the copy. */
  gates: string[];
  /** Why each of those gates is the file's own, by its id in the copy: the tailoring reason saved with it. */
  reasons: Record<string, string>;
  /** The tree's population id → the copy's, to carry population metadata. */
  populationIds: Record<string, string>;
}

export interface LegacyCytofTransformsResult {
  load: LoadWorkspaceAction;
  /** Gates that took a transform, counted once per tree that holds them. */
  recorded: number;
  /** The names of the gates that took a transform, each once, in the trees' order. */
  recordedGates: string[];
  tailored: TailoredForTransform[];
  /** The sentence the open shows when files were given their own copies; null otherwise. */
  note: string | null;
}

/** A transform as the reason states it. */
function specText(spec: TransformSpec): string {
  return spec.kind === "asinh" ? `arcsinh cofactor ${spec.cofactor}` : spec.kind === "identity" ? "linear" : spec.kind;
}

/** The tailoring reason of a gate the migration gave a file its own copy of. */
export function transformCopyReason(axes: readonly { channel: string; own: TransformSpec; tree: TransformSpec }[]): string {
  const read = axes.map((a) => `${a.channel} at ${specText(a.own)} (the tree: ${specText(a.tree)})`).join(", ");
  return `Given its own copy when the workspace was opened, so that its count stays as it was: this file reads ${read}.`;
}

/**
 * The tailoring reasons of the copies the migration made, by copy and gate id, merged under the
 * reasons the workspace already holds: a reason the user gave for the same gate is kept.
 */
export function withTransformCopyReasons(saved: TailoringReasons, tailored: readonly TailoredForTransform[]): TailoringReasons {
  const out: TailoringReasons = { ...saved };
  for (const t of tailored) out[t.copyId] = { ...t.reasons, ...saved[t.copyId] };
  return out;
}

/** The axes a gate reads in the file's display with no transform of its own; empty when none. */
function axesWithoutTransform(gate: Gate): string[] {
  if (gate.space === "raw") return [];
  return [...new Set([gate.x_channel, gate.y_channel])].filter((channel) => !gate.transforms?.[channel]);
}

const specKey = (spec: TransformSpec): string => JSON.stringify(spec);

interface Tree {
  ref: HierarchyRef;
  gates: Record<string, Gate>;
  gate_order: string[];
  populations: PopulationMap;
  root_population_id: string | null;
}

/**
 * `gate` with each axis lacking a transform given `transformOf`'s, and its space stated, as
 * fixGateSpaces (gatingTemplate.ts) states a template's gates.
 */
function withTransforms(gate: Gate, transformOf: (channel: string) => TransformSpec): Gate {
  const lacking = axesWithoutTransform(gate);
  if (!lacking.length) return gate;
  const transforms: GateTransforms = { ...(gate.transforms ?? {}) };
  for (const channel of lacking) transforms[channel] = transformOf(channel);
  return { ...gate, space: "display", transforms } as Gate;
}

/**
 * An id for a tree, population or gate of a copy made on opening, the same each time the same
 * workspace is opened: a 128-bit hash of what it copies (the tree, the file's place among the
 * workspace's files and the original's id), written as a UUID. A random id differed on every
 * open, so a host that keeps what one open counted (GateLabR stores every hierarchy's memberships
 * by id) found other trees on the next. The file's place, not its sample id: GateLabR writes a
 * workspace with sample ids of its own and the files in the same order.
 */
function openingCopyId(...parts: string[]): string {
  const text = parts.join("\u0000");
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  const hex = [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("");
  // Version 8 (custom) and the RFC 4122 variant, so it reads as any other UUID.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** `clone` (cloneHierarchyTree's) with its random population and gate ids replaced by `idOf`'s. */
function rekeyClone(clone: ReturnType<typeof cloneHierarchyTree>, idOf: (kind: "population" | "gate", originalId: string) => string): ReturnType<typeof cloneHierarchyTree> {
  const idMap = Object.fromEntries(Object.keys(clone.idMap).map((original) => [original, idOf("population", original)]));
  const gateIdMap = Object.fromEntries(Object.keys(clone.gateIdMap).map((original) => [original, idOf("gate", original)]));
  const pop: Record<string, string> = Object.fromEntries(Object.entries(clone.idMap).map(([original, random]) => [random, idMap[original]]));
  const gate: Record<string, string> = Object.fromEntries(Object.entries(clone.gateIdMap).map(([original, random]) => [random, gateIdMap[original]]));
  const populations: PopulationMap = Object.fromEntries(Object.values(clone.populations).map((p) => {
    const id = pop[p.population_id];
    return [id, {
      ...p,
      population_id: id,
      parent_id: p.parent_id ? pop[p.parent_id] ?? p.parent_id : null,
      children: p.children.map((child) => pop[child] ?? child),
      gate_refs: p.gate_refs.map((r) => ({ ...r, gate_id: gate[r.gate_id] ?? r.gate_id })),
    }];
  }));
  const gates: Record<string, Gate> = Object.fromEntries(Object.values(clone.gates).map((g) => [gate[g.gate_id], { ...g, gate_id: gate[g.gate_id] }]));
  return { populations, root_population_id: pop[clone.root_population_id], idMap, gates, gate_order: clone.gate_order.map((id) => gate[id]), gateIdMap };
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The workspace's gating with every legacy CyTOF gate given the transform its files read it in.
 * `files` are the loaded files in the workspace's order. Counts do not change; a workspace with
 * no legacy CyTOF gate is returned as it was (the same `load`).
 */
export function recordLegacyCytofTransforms(
  load: LoadWorkspaceAction,
  files: readonly FileGateTransforms[],
): LegacyCytofTransformsResult {
  const unchanged: LegacyCytofTransformsResult = { load, recorded: 0, recordedGates: [], tailored: [], note: null };
  if (!files.some((f) => f.instrument === "cytof")) return unchanged;
  const hierarchies: HierarchyRef[] = load.hierarchies?.length
    ? load.hierarchies
    : [{ id: DEFAULT_HIERARCHY_ID, name: DEFAULT_HIERARCHY_NAME }];
  const activeId = load.active_hierarchy_id && hierarchies.some((h) => h.id === load.active_hierarchy_id)
    ? load.active_hierarchy_id
    : hierarchies[0].id;
  // The trees as the reducer will hold them: the live one from the action's own fields, each other
  // listed one from its stored record (one the list does not name is dropped by loadWorkspace).
  const storedById = new Map((load.stored_hierarchies ?? []).map((h) => [h.id, h]));
  const trees: Tree[] = hierarchies.flatMap((ref): Tree[] => {
    if (ref.id === activeId) {
      return [{ ref, gates: load.gates, gate_order: load.gate_order, populations: load.populations, root_population_id: load.root_population_id }];
    }
    const stored = storedById.get(ref.id);
    return stored ? [{ ref, gates: stored.gates ?? {}, gate_order: stored.gate_order, populations: stored.populations, root_population_id: stored.root_population_id }] : [];
  });
  const listedIds = new Set(hierarchies.map((h) => h.id));
  const assignments = Object.fromEntries(Object.entries(load.file_hierarchies ?? {}).filter(([, treeId]) => listedIds.has(treeId)));
  const treeOfFile = (fileId: string) => fileHierarchyId(assignments[fileId], hierarchies);

  let recorded = 0;
  const recordedGates: string[] = [];
  const newGates = new Map<string, Record<string, Gate>>();
  const copies: StoredHierarchy[] = [];
  const tailored: TailoredForTransform[] = [];
  const taken: HierarchyRef[] = [...hierarchies];
  const nextAssignments: Record<string, string> = { ...assignments };

  for (const tree of trees) {
    const legacy = tree.gate_order.filter((id) => tree.gates[id] && axesWithoutTransform(tree.gates[id]).length)
      .concat(Object.keys(tree.gates).filter((id) => !tree.gate_order.includes(id) && axesWithoutTransform(tree.gates[id]).length));
    if (!legacy.length) continue;
    // The files that read this tree: those gated under it. A tree no file is gated under is read by
    // its owner file when it is made current, by its group's files, or by any file.
    const assigned = files.filter((f) => treeOfFile(f.id) === tree.ref.id);
    const readers = assigned.length ? assigned
      : tree.ref.owner_sample_id ? files.filter((f) => f.id === tree.ref.owner_sample_id)
        : tree.ref.owner_group_id ? files.filter((f) => (load.file_groups ?? {})[f.id] === tree.ref.owner_group_id)
          : files;
    const effective = readers.length ? readers : files;
    // A gate with no space is raw on a flow file: only a tree read on mass cytometry alone is touched.
    if (!effective.length || effective.some((f) => f.instrument !== "cytof")) continue;
    const channels = [...new Set(legacy.flatMap((id) => axesWithoutTransform(tree.gates[id])))];
    // The transform each channel takes in the tree: the one most of its files read it in, the
    // first file's on a tie. A file without the channel has no say on it.
    const chosen = new Map<string, TransformSpec>();
    for (const channel of channels) {
      const tally = new Map<string, { spec: TransformSpec; n: number; first: number }>();
      effective.forEach((f, index) => {
        const spec = f.transformOf(channel);
        if (!spec) return;
        const key = specKey(spec);
        const entry = tally.get(key);
        if (entry) entry.n += 1;
        else tally.set(key, { spec, n: 1, first: index });
      });
      const best = [...tally.values()].sort((a, b) => b.n - a.n || a.first - b.first)[0];
      // No reader has the channel: it holds no event anywhere; arcsinh at 5, the default, states it.
      chosen.set(channel, best?.spec ?? { kind: "asinh", cofactor: 5 });
    }
    const treeTransform = (channel: string) => chosen.get(channel) ?? { kind: "asinh" as const, cofactor: 5 };
    const gates = { ...tree.gates };
    for (const id of legacy) gates[id] = withTransforms(tree.gates[id], treeTransform);
    newGates.set(tree.ref.id, gates);
    recorded += legacy.length;
    for (const id of legacy) if (!recordedGates.includes(tree.gates[id].name)) recordedGates.push(tree.gates[id].name);
    if (!tree.root_population_id || !tree.populations[tree.root_population_id]) continue;
    // Each file gated under the tree that reads a channel in another transform: a copy of its own.
    for (const f of assigned) {
      const place = String(files.indexOf(f));
      const own = (channel: string) => f.transformOf(channel) ?? treeTransform(channel);
      const differs = (id: string) => axesWithoutTransform(tree.gates[id]).some((ch) => specKey(own(ch)) !== specKey(treeTransform(ch)));
      const ownGates = legacy.filter(differs);
      if (!ownGates.length) continue;
      const clone = rekeyClone(
        cloneHierarchyTree(tree.populations, tree.root_population_id, gates, tree.gate_order),
        (kind, original) => openingCopyId(kind, tree.ref.id, place, original),
      );
      for (const id of ownGates) {
        const copyId = clone.gateIdMap[id];
        clone.gates[copyId] = { ...withTransforms(tree.gates[id], own), gate_id: copyId };
      }
      const id = openingCopyId("hierarchy", tree.ref.id, place);
      const name = uniqueHierarchyName(tree.ref.source_hierarchy_id ? `${f.name} · copy of ${tree.ref.name}` : `${f.name} · ${tree.ref.name}`, taken);
      taken.push({ id, name });
      const invert = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([a, b]) => [b, a]));
      const copy: StoredHierarchy & { tailored_gate_ids: string[] } = {
        id,
        name,
        owner_sample_id: f.id,
        structure_locked: true,
        source_hierarchy_id: tree.ref.id,
        source_gate_ids: invert(clone.gateIdMap),
        source_population_ids: invert(clone.idMap),
        // Switched on: the file's own from now, so a later edit of the tree does not move it.
        tailored_gate_ids: ownGates.map((gid) => clone.gateIdMap[gid]),
        gates: clone.gates,
        gate_order: clone.gate_order,
        populations: clone.populations,
        root_population_id: clone.root_population_id,
        active_population_id: clone.root_population_id,
        selected_pop_ids: [],
      };
      copies.push(copy);
      nextAssignments[f.id] = id;
      const reasons = Object.fromEntries(ownGates.map((gid) => [clone.gateIdMap[gid], transformCopyReason(
        axesWithoutTransform(tree.gates[gid]).filter((ch) => specKey(own(ch)) !== specKey(treeTransform(ch))).map((ch) => ({ channel: ch, own: own(ch), tree: treeTransform(ch) })),
      )]));
      tailored.push({ fileId: f.id, fileName: f.name, treeId: tree.ref.id, copyId: id, gates: ownGates.map((gid) => tree.gates[gid].name), reasons, populationIds: clone.idMap });
    }
  }
  if (!recorded) return unchanged;

  const refOf = (copy: StoredHierarchy & { tailored_gate_ids?: string[] }): HierarchyRef => {
    const { gates: _g, gate_order: _o, populations: _p, root_population_id: _r, active_population_id: _a, selected_pop_ids: _s, ...ref } = copy;
    void _g; void _o; void _p; void _r; void _a; void _s;
    return ref;
  };
  const next: LoadWorkspaceAction = {
    ...load,
    gates: newGates.get(activeId) ?? load.gates,
    stored_hierarchies: [
      ...(load.stored_hierarchies ?? []).map((h) => (newGates.has(h.id) && h.id !== activeId ? { ...h, gates: newGates.get(h.id)! } : h)),
      ...copies,
    ],
  };
  if (copies.length) {
    next.hierarchies = [...hierarchies, ...copies.map(refOf)];
    next.active_hierarchy_id = activeId;
    next.file_hierarchies = nextAssignments;
  }
  const fileNames = [...new Set(tailored.map((t) => t.fileName))];
  const gateNames = [...new Set(tailored.flatMap((t) => t.gates))];
  const note = tailored.length
    ? `${listed(fileNames)} ${fileNames.length === 1 ? "is" : "are"} shown at another arcsinh cofactor than the other files, so ` +
      `${fileNames.length === 1 ? "it now has" : "each now has"} its own copy of ${listed(gateNames)}, read at its own cofactor; no count changes.`
    : null;
  return { load: next, recorded, recordedGates, tailored, note };
}

/**
 * Population metadata for the copies `tailored` made: each copy's population takes the metadata of
 * the tree's population it was copied from, as a copy made in the app does (ensureCopyForFile).
 */
export function withCopiedPopulationMetadata(
  metadata: Record<string, Record<string, string>>,
  tailored: readonly TailoredForTransform[],
): Record<string, Record<string, string>> {
  if (!tailored.length) return metadata;
  const next = { ...metadata };
  for (const t of tailored) {
    for (const [from, to] of Object.entries(t.populationIds)) if (metadata[from]) next[to] = { ...metadata[from] };
  }
  return next;
}

/**
 * The transforms an edit of a legacy CyTOF gate records: the viewed file's, for each axis the gate
 * reads in the file's display with none of its own. The edit's coordinates are the same either way
 * (displayToGate reads such an axis through the file's transform), so the gate keeps its region on
 * the viewed file and holds it on every other from then on. Undefined for every other gate.
 */
export function editRecordFor(
  sample: Pick<Sample, "instrument" | "index" | "transformSpec">,
  gate: Gate | undefined,
): GateTransforms | undefined {
  if (!gate || sample.instrument !== "cytof") return undefined;
  const axes = axesWithoutTransform(gate);
  if (!axes.length || axes.some((channel) => sample.index(channel) === undefined)) return undefined;
  return Object.fromEntries(axes.map((channel) => [channel, sample.transformSpec(channel)]));
}

/** `gate` with an edit's record (editRecordFor) added to the axes that had no transform. */
export function withEditRecord<G extends Gate>(gate: G, record: GateTransforms | undefined): G {
  if (!record) return gate;
  const lacking = axesWithoutTransform(gate).filter((channel) => record[channel]);
  if (!lacking.length) return gate;
  return { ...gate, space: "display", transforms: { ...(gate.transforms ?? {}), ...Object.fromEntries(lacking.map((ch) => [ch, record[ch]])) } } as G;
}

type GateEditAction = Extract<Action, {
  type: "editGate" | "editGates" | "moveEllipse" | "reshapeEllipse" | "moveQuadrantCenter" | "setQuadrantCurl" | "setQuadrantArm" | "growSpiderBox" | "revertGateToGroup" | "applyGateToGroup";
}>;

/** A gate edit with the record (editRecordFor) of each gate it moves; unchanged when none needs one. */
export function withEditRecords<E extends GateEditAction>(edit: E, recordOf: (gateId: string) => GateTransforms | undefined): E {
  if (edit.type === "revertGateToGroup" || edit.type === "applyGateToGroup") return edit;
  if (edit.type === "editGates") {
    let any = false;
    const edits = edit.edits.map((one) => {
      const record = recordOf(one.gateId);
      if (!record) return one;
      any = true;
      return { ...one, record };
    });
    return any ? { ...edit, edits } : edit;
  }
  const record = recordOf(edit.gateId);
  return record ? { ...edit, record } : edit;
}
