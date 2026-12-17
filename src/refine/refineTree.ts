// refineTree.ts — the barcode gates of a whole tree refined on one file, parent by parent.
//
// The gates of a barcoding scheme under one population (its children are the samples of the
// scheme) are refined on that population's events by the scheme (refineGates.ts). Populations are
// taken from the root down and each is gated under the gates proposed above it, so a gate is
// refined on its parent's events as the proposed gates give them. Nothing here changes a gate.

import type { Gate } from "../engine/models";
import { applyGatingStrategy, populationTreeOrder } from "../engine/populations";
import type { PopulationMap } from "../engine/models";
import type { Sample } from "../engine/sample";
import { barcodeSchemeUnder, pooledSample, refineBarcodeGates, type RefineDiagnostics, type RefineOptions, type RefineSample, type RefinedGate, type RefinedPlane, type RefineScheme, type RefineTree } from "./refineGates";

export interface RefineGroupPlane {
  x: string;
  y: string;
  gateIds: string[];
  /** The plane's gates no sample uses: never refined, and the refined gates are kept off them. */
  unused?: string[];
}

/** The barcode gates the children of one population use, by plane. */
export interface RefineGroup {
  parentId: string;
  scheme: RefineScheme;
  planes: RefineGroupPlane[];
}

/** Every population whose children are the samples of a barcoding scheme, in tree order, with the scheme's gates. */
export function refineGroups(tree: RefineTree, sample: Sample): RefineGroup[] {
  const groups: RefineGroup[] = [];
  for (const { popId } of populationTreeOrder(tree.populations, tree.root_population_id)) {
    const parent = tree.populations[popId];
    if (!parent || parent.children.length < 2) continue;
    const scheme = barcodeSchemeUnder(tree, popId, sample);
    if (!scheme) continue;
    const onFile = (id: string) => sample.index(tree.gates[id]?.x_channel ?? "") !== undefined && sample.index(tree.gates[id]?.y_channel ?? "") !== undefined;
    const planes = scheme.planes
      .map((p) => ({ x: p.x, y: p.y, gateIds: p.gateIds.filter(onFile), unused: p.unused.filter(onFile) }))
      .filter((p) => p.gateIds.length > 0);
    if (planes.length) groups.push({ parentId: popId, scheme, planes });
  }
  return groups;
}

export interface RefinedGroup {
  parentId: string;
  /** Events of the parent population on the file, under the gates proposed above it. */
  parentEvents: number;
  /** Events the scheme gives to a sample. */
  assigned: number;
  gates: RefinedGate[];
  planes: RefinedPlane[];
  /** With `trace`: the separation histogram and each sample's events before and after. */
  diagnostics?: RefineDiagnostics;
}

export interface RefineTreeResult {
  groups: RefinedGroup[];
  /** Every gate that would move, as proposed. */
  proposed: Record<string, Gate>;
}

/**
 * The events of one population on the file under `gates`. Only the population and its ancestors
 * are gated: a population's events depend on nothing else, and the rest of the tree (the samples
 * of the scheme among it) would cost a pass over the file each.
 */
export function parentMask(tree: RefineTree, gates: Record<string, Gate>, sample: Sample, parentId: string): Uint8Array | null {
  const lineage: string[] = [];
  for (let id: string | null | undefined = parentId; id; id = tree.populations[id]?.parent_id) {
    if (!tree.populations[id] || lineage.includes(id)) return null;
    lineage.push(id);
  }
  if (lineage[lineage.length - 1] !== tree.root_population_id) return null;
  const populations: PopulationMap = {};
  for (const id of lineage) {
    const p = tree.populations[id];
    populations[id] = { ...p, gate_refs: p.gate_refs.map((r) => ({ ...r })), children: p.children.filter((c) => lineage.includes(c)) };
  }
  return applyGatingStrategy(gates, populations, tree.root_population_id, sample.gateAssayData()).masks[parentId] ?? null;
}

/**
 * The chosen barcode gates under each population, proposed on one file, or on several pooled:
 * `others` are further files that follow the tree, each with the tree's gates as it has them, and
 * their events are taken with the file's (each file's parent population, file after file; the
 * scheme gives each file's events to samples on that file's own scale). `chosen` maps a parent
 * population to the gates to refine on its events; a gate named under two parents is refined
 * under the first in tree order.
 */
export function refineTree(
  tree: RefineTree,
  sample: Sample,
  chosen: Readonly<Record<string, readonly string[]>>,
  options: RefineOptions = {},
  groups: readonly RefineGroup[] = refineGroups(tree, sample),
  others: readonly { sample: Sample; tree: RefineTree }[] = [],
): RefineTreeResult {
  const pooled: RefineSample = others.length ? pooledSample([sample, ...others.map((o) => o.sample)]) : sample;
  const proposed: Record<string, Gate> = {};
  const out: RefinedGroup[] = [];
  const done = new Set<string>();
  for (const group of groups) {
    const ids = (chosen[group.parentId] ?? []).filter((id) => !done.has(id) && id in group.scheme.states && group.planes.some((p) => p.gateIds.includes(id)));
    if (!ids.length) continue;
    // Gated under the gates proposed so far, so a group below a moved gate is refined on the events it would hold.
    const parts = [parentMask(tree, { ...tree.gates, ...proposed }, sample, group.parentId), ...others.map((o) => parentMask(o.tree, { ...o.tree.gates, ...proposed }, o.sample, group.parentId))];
    if (parts.some((part) => !part)) continue;
    const parent = parts.length === 1 ? parts[0]! : new Uint8Array(pooled.segments![pooled.segments!.length - 1]);
    if (parts.length > 1) parts.forEach((part, f) => parent.set(part!, pooled.segments![f]));
    // The gates above this population as proposed; its own children's gates as they are.
    const now: RefineTree = { ...tree, gates: { ...tree.gates, ...proposed } };
    const result = refineBarcodeGates(now, pooled, parent, group.scheme, ids, options);
    for (const row of result.gates) {
      done.add(row.gateId);
      if (row.status === "moved") proposed[row.gateId] = row.gate;
    }
    out.push({ parentId: group.parentId, parentEvents: result.parentEvents, assigned: result.assigned, gates: result.gates, planes: result.planes.filter((p) => p.image), ...(result.diagnostics ? { diagnostics: result.diagnostics } : {}) });
  }
  return { groups: out, proposed };
}
