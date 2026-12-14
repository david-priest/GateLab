// factors.ts — resolve the Proportions tab's grouping variables. GateLabR reads per-event colData
// factors; GateLab synthesises them per Sample from three sources:
//   • per-EVENT population Partition — each event → the DEEPEST selected population it belongs to
//     (events in none → "ungated"). This is the Category axis (user asked to allow populations).
//   • per-SAMPLE metadata field (or the sample name) — the Group / Unit / Facet axes, constant
//     within a sample.
// Population masks come from the shared gating tree via recompute() → Derived.masks, per Sample.

import { populationTreeOrder } from "./populations";
import { divisionLevelCounts } from "./division";
import type { PopulationMap } from "./models";
import type { Sample } from "./sample";

export interface PartitionLevel {
  popId: string;
  name: string;
  depth: number;
}

/** Selected populations as tree-ordered levels (deepest-membership tie-break uses `depth`). */
export function resolvePartitionLevels(
  populations: PopulationMap,
  rootId: string | null,
  selectedPopIds: string[],
): PartitionLevel[] {
  const order = populationTreeOrder(populations, rootId);
  const treeIndex: Record<string, number> = {};
  const depth: Record<string, number> = {};
  order.forEach(({ popId, depth: d }, i) => { treeIndex[popId] = i; depth[popId] = d; });
  return selectedPopIds
    .filter((id) => id in treeIndex && id !== rootId)
    .sort((a, b) => treeIndex[a] - treeIndex[b])
    .map((popId) => ({ popId, name: populations[popId]?.name ?? popId, depth: depth[popId] }));
}

/**
 * Count events per partition level for ONE sample: each event is assigned to the deepest selected
 * population whose mask contains it (ties → earlier tree order), else "ungated". `counts` aligns to
 * `levels`; `ungated` is the leftover.
 */
export function partitionCountsFor(
  masks: Record<string, Uint8Array>,
  levels: PartitionLevel[],
  nEvents: number,
): { counts: number[]; ungated: number } {
  const counts = new Array(levels.length).fill(0);
  let ungated = 0;
  const maskList = levels.map((l) => masks[l.popId] ?? null);
  for (let e = 0; e < nEvents; e++) {
    let best = -1;
    let bestDepth = -1;
    for (let li = 0; li < levels.length; li++) {
      const m = maskList[li];
      if (m && m[e] && levels[li].depth > bestDepth) { best = li; bestDepth = levels[li].depth; }
    }
    if (best >= 0) counts[best]++;
    else ungated++;
  }
  return { counts, ungated };
}

/**
 * Count events per level for ONE sample, within a parent: only the parent's events are placed,
 * each in the deepest selected level containing it; the parent's events in no level are `rest`.
 * A composition is the children of one parent, so this is what the Plotting tab stacks.
 */
export function partitionCountsWithin(
  masks: Record<string, Uint8Array>,
  levels: PartitionLevel[],
  parentId: string | null,
  nEvents: number,
): { counts: number[]; rest: number } {
  const parent = parentId ? masks[parentId] ?? null : null;
  if (parentId && !parent) return { counts: new Array(levels.length).fill(0), rest: 0 };
  const counts = new Array(levels.length).fill(0);
  let rest = 0;
  const maskList = levels.map((l) => masks[l.popId] ?? null);
  for (let e = 0; e < nEvents; e++) {
    if (parent && !parent[e]) continue;
    let best = -1;
    let bestDepth = -1;
    for (let li = 0; li < levels.length; li++) {
      const m = maskList[li];
      if (m && m[e] && levels[li].depth > bestDepth) { best = li; bestDepth = levels[li].depth; }
    }
    if (best >= 0) counts[best]++;
    else rest++;
  }
  return { counts, rest };
}

/**
 * A population's name for a list or legend: its own name, or "Parent › name" where another
 * population in the tree has the same name, so the same quadrant under two parents reads as two.
 * Where the parents share a name too, as many ancestors are named as tell the populations apart
 * ("B1 › CD4_positive › Ki67_positive").
 */
export function populationDisplayNames(populations: PopulationMap): Record<string, string> {
  const byName = new Map<string, string[]>();
  for (const pop of Object.values(populations)) byName.set(pop.name, [...(byName.get(pop.name) ?? []), pop.population_id]);
  /** The names of a population's ancestors, its parent first. */
  const ancestors = (popId: string): string[] => {
    const out: string[] = [];
    const seen = new Set([popId]);
    let at = populations[popId]?.parent_id;
    while (at && populations[at] && !seen.has(at)) {
      seen.add(at);
      out.push(populations[at].name);
      at = populations[at].parent_id;
    }
    return out;
  };
  const out: Record<string, string> = {};
  for (const [name, ids] of byName) {
    const paths = new Map(ids.map((id) => [id, ancestors(id)]));
    const prefix = (path: string[], n: number) => path.slice(0, n).join("\0");
    for (const id of ids) {
      const own = paths.get(id)!;
      if (ids.length < 2 || !own.length) {
        out[id] = name;
        continue;
      }
      let n = 1;
      while (n < own.length && ids.some((other) => other !== id && prefix(paths.get(other)!, n) === prefix(own, n))) n++;
      out[id] = [...own.slice(0, n).reverse(), name].join(" › ");
    }
  }
  return out;
}

// ── Category: per-event division level (from a Division-tab profile) ───────────
export interface DivisionProfileLike {
  channelKey: string;
  boundaries: number[];
  n: number;
  /** Optional only for legacy callers; App filters profiles against the active Sample binding. */
  coordinateBindingKey?: string;
  /**
   * The population the boundaries were fitted in, and its hierarchy: the Division tab fits and
   * counts within the active population, so a chart counts within it too. Absent on a profile
   * saved before it was recorded, which counts every event.
   */
  populationId?: string;
  hierarchyId?: string;
}

/** Div0..DivN level names for the given max N. */
export function divisionLevels(maxN: number): string[] {
  return Array.from({ length: Math.max(0, maxN) + 1 }, (_, i) => `Div${i}`);
}

/**
 * Per-level counts for one sample's events, padded to Div0..DivMaxN (0s if no profile): the
 * events in `within` when given (the population the profile was fitted in), else every event.
 */
export function divisionCountsFor(sample: Sample, profile: DivisionProfileLike | undefined, maxN: number, within: Uint8Array | null = null): number[] {
  const out = new Array(maxN + 1).fill(0);
  if (!profile) return out;
  const idx = sample.index(profile.channelKey);
  if (idx === undefined) return out;
  const column = sample.displayColumn(idx);
  let values: ArrayLike<number> = column;
  if (within) {
    const kept: number[] = [];
    for (let e = 0; e < column.length; e++) if (within[e]) kept.push(column[e]);
    values = kept;
  }
  const c = divisionLevelCounts(values, profile.boundaries);
  for (let i = 0; i < c.length && i <= maxN; i++) out[i] = c[i];
  return out;
}

/**
 * Per-event partition ASSIGNMENT (for the colour overlay): each event → the index of the deepest
 * selected population it belongs to, or -1 (ungated). Same deepest-membership rule as partitionCountsFor.
 */
export function partitionAssign(
  masks: Record<string, Uint8Array>,
  levels: PartitionLevel[],
  nEvents: number,
): Int32Array {
  const out = new Int32Array(nEvents).fill(-1);
  const maskList = levels.map((l) => masks[l.popId] ?? null);
  for (let e = 0; e < nEvents; e++) {
    let best = -1;
    let bestDepth = -1;
    for (let li = 0; li < levels.length; li++) {
      const m = maskList[li];
      if (m && m[e] && levels[li].depth > bestDepth) { best = li; bestDepth = levels[li].depth; }
    }
    out[e] = best;
  }
  return out;
}

export const NA_VALUE = "(NA)";

/** A per-sample grouping value: the sample name itself, or one of its metadata fields. */
export type PerSampleFactor = { kind: "sample" } | { kind: "metadata"; field: string };

export function resolvePerSampleValue(
  spec: PerSampleFactor,
  sampleName: string,
  metadataRow: Record<string, string> | undefined,
): string {
  if (spec.kind === "sample") return sampleName;
  const v = metadataRow?.[spec.field];
  return v && v.length ? v : NA_VALUE;
}

/**
 * A file's replicate unit: the file itself (its id), or its value in the unit's column. A file with
 * no value there is a unit of its own, "(NA)" and its file name, so files without a recorded unit
 * are neither pooled into one unit nor paired with one another across groups. As a group or a
 * facet, a missing value stays the one level "(NA)" (resolvePerSampleValue).
 */
export function resolveReplicateUnit(
  spec: PerSampleFactor,
  entry: { id: string; name: string },
  metadataRow: Record<string, string> | undefined,
): string {
  if (spec.kind === "sample") return entry.id;
  const v = metadataRow?.[spec.field];
  return v && v.length ? v : `${NA_VALUE} ${entry.name}`;
}
