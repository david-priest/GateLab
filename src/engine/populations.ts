// populations.ts — apply the gating strategy across the population tree (BFS) and
// compute per-gate counts within a population. Ported from GateLabR gate_engine.R
// (apply_gating_strategy + compute_gate_counts). Masks are Uint8Array (1 = member).

import type { AssayData, GateAssayData } from "./gates";
import { columnsForGate, getGateMask } from "./gates";
import type { Gate, PopulationMap } from "./models";

export type MaskMap = Record<string, Uint8Array>;
export type GateMaskCache = Record<string, Uint8Array>;

export function gateMaskKey(gateId: string, quadrant?: number): string {
  return quadrant === undefined ? gateId : `${gateId}::quadrant:${quadrant}`;
}

interface GateMaskMemoEntry {
  gate: Gate;
  x: ArrayLike<number> | undefined;
  y: ArrayLike<number> | undefined;
  /** One mask for a simple gate; four, in quadrant order, for a quadrant gate. */
  masks: readonly Uint8Array[];
}

/**
 * Per-gate memo for {@link computeGateMasks}, held across recomputes by the caller.
 *
 * Editing one gate used to recompute every gate's mask: one point-in-polygon test per event per
 * gate, over the whole file. In an eight-gate workspace that is eight times the necessary work on
 * every commit, and it is the hitch felt when a drag is released on a multi-million-event sample.
 *
 * Reuse is keyed on precisely the inputs the mask is computed from -- the gate object and the two
 * resolved columns, all compared by reference -- so it cannot serve a stale mask. The store
 * replaces a gate object on every geometry edit, and Sample replaces a column object whenever
 * compensation, the active assay, or a transform invalidates its caches. Anything that would
 * change the answer therefore changes a key, and anything that changes no key computes the same
 * answer, because a mask is a pure function of those inputs.
 */
export interface GateMaskMemo {
  entries: Map<string, GateMaskMemoEntry>;
}

export function createGateMaskMemo(): GateMaskMemo {
  return { entries: new Map() };
}

/**
 * Compute each gate's full-data mask once for a gating-strategy version. Population
 * selection only changes which population mask these are intersected with, so these
 * masks can be reused until a gate, transform, compensation setting, or sample changes.
 */
export function computeGateMasks(
  gates: Record<string, Gate>,
  data: AssayData | GateAssayData,
  memo?: GateMaskMemo,
): GateMaskCache {
  const masks: GateMaskCache = {};
  for (const [gateId, gate] of Object.entries(gates)) {
    const d = columnsForGate(data, gate);
    // Resolving the columns is what the mask is keyed on, and Sample caches them, so this is a
    // lookup rather than a second transform pass.
    const x = d.column(gate.x_channel);
    const y = d.column(gate.y_channel);
    const cached = memo?.entries.get(gateId);
    const reusable = cached && cached.gate === gate && cached.x === x && cached.y === y
      ? cached.masks
      : null;

    const computed = reusable ?? (gate.gate_type === "quadrant"
      ? [1, 2, 3, 4].map((quadrant) => getGateMask(gate, d, quadrant))
      : [getGateMask(gate, d)]);

    if (gate.gate_type === "quadrant") {
      for (let q = 1; q <= 4; q++) masks[gateMaskKey(gateId, q)] = computed[q - 1];
    } else {
      masks[gateMaskKey(gateId)] = computed[0];
    }
    memo?.entries.set(gateId, { gate, x, y, masks: computed });
  }
  // Forget gates that no longer exist, so a long editing session does not retain one mask per
  // deleted gate. Masks for surviving gates are the same objects this call just returned, so the
  // memo adds no retention of its own.
  if (memo) {
    for (const gateId of [...memo.entries.keys()]) {
      if (!(gateId in gates)) memo.entries.delete(gateId);
    }
  }
  return masks;
}

function countMask(m: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < m.length; i++) s += m[i];
  return s;
}

/** round(x, 2) — standard half-up rounding (counts are exact; this is display %). */
function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

export interface GatingResult {
  masks: MaskMap;
  populations: PopulationMap;
  /**
   * Per population, how many of its parent's events have no value (NaN) on an axis of a gate it
   * references. Each such event is outside that gate, as FlowJo, FlowKit, flowCore and Gating-ML
   * readers have it, so it is in a NOT population and not in the gate's own; the count is shown
   * beside both, so the reader sees how many of those events had no value. Populations with none
   * are left out.
   */
  notEvaluated: Record<string, number>;
}

/**
 * An earlier gating of the same tree (same populations, root and file) that a regate may take
 * from: a population none of whose references, nor any ancestor's, is to a gate mask in `changed`
 * has the same members as then, so its mask and count are taken as they were.
 */
export interface GatingReuse {
  masks: MaskMap;
  counts: Record<string, number | null>;
  /** The earlier gating's GatingResult.notEvaluated; a population left out had none. */
  notEvaluated?: Record<string, number>;
  /** gateMaskKey of every gate mask that is not the very one the earlier gating used. */
  changed: ReadonlySet<string>;
}

/**
 * Apply the full gating strategy via BFS from the root population.
 * Mutates and returns `populations` (event_count / percent_of_parent) plus the
 * per-population event masks. `gateMasks` optionally supplies precomputed masks
 * for every gate (including each quadrant).
 *
 * Two things are "not available" rather than a number, so that no count is silently wrong:
 *   - A population referring to a gate on a channel the file lacks, and every population beneath
 *     it, has event_count and percent_of_parent null and an empty mask. Before, the gate's mask was
 *     all-false, so the population counted 0 and its NOT population counted every event.
 *   - percent_of_parent is null when the parent holds no event (and the root's when the file has
 *     none); it was 0.
 * An event whose measured value on an axis of a referenced gate is NaN is outside that gate, and
 * so inside its NOT population, as Gating-ML readers have it; membership is as it was. The number
 * of such events in the parent is counted in notEvaluated.
 */
export function applyGatingStrategy(
  gates: Record<string, Gate>,
  populations: PopulationMap,
  rootPopulationId: string,
  data: AssayData | GateAssayData,
  gateMasks?: GateMaskCache,
  reuse?: GatingReuse,
): GatingResult {
  const n = data.n;
  const result: MaskMap = {};

  const resolveGateMask = (gateId: string, gateDef: Gate, quadrant?: number): Uint8Array => {
    if (gateMasks) {
      const m = gateMasks[gateMaskKey(gateId, quadrant)];
      if (m && m.length === n) return m;
    }
    return getGateMask(gateDef, columnsForGate(data, gateDef), quadrant);
  };

  // Root gets all events
  const rootMask = new Uint8Array(n).fill(1);
  result[rootPopulationId] = rootMask;
  populations[rootPopulationId].event_count = n;
  populations[rootPopulationId].percent_of_parent = n > 0 ? 100.0 : null;
  // null: not available (a referenced channel is missing here or above).
  const populationCounts: Record<string, number | null> = { [rootPopulationId]: n };
  const notEvaluated: Record<string, number> = {};

  // Each channel's measured column, looked up once, and whether it holds any NaN at all: a column
  // without one costs the walk nothing.
  const measuredByChannel = new Map<string, { column: ArrayLike<number> | undefined; hasNaN: boolean }>();
  const measuredColumn = (channel: string, gateDef: Gate) => {
    let entry = measuredByChannel.get(channel);
    if (!entry) {
      const column = "measured" in data && data.measured ? data.measured(channel) : columnsForGate(data, gateDef).column(channel);
      const known = column && "measuredHasNaN" in data && data.measuredHasNaN ? data.measuredHasNaN(channel) : undefined;
      let hasNaN = known ?? false;
      if (column && known === undefined) {
        for (let i = 0; i < column.length; i++) {
          if (Number.isNaN(column[i])) { hasNaN = true; break; }
        }
      }
      entry = { column, hasNaN };
      measuredByChannel.set(channel, entry);
    }
    return entry;
  };

  // Which events each population actually holds, carried down the tree.
  //
  // A population is always a subset of its parent, so a child only has to look at the events the
  // parent kept. Walking all n events per population instead made a deep tree cost far more than
  // it holds: under a QC branch that keeps 7% of a 1.2M-event file, each leaf was testing 1.2M
  // events to decide 80k of them, once per gate reference. Indices also make the count exact
  // without a second full pass to add up a mask.
  const memberIndices: Record<string, Uint32Array> = {};
  // A leaf's events are never walked again: it keeps none.
  const EMPTY_INDICES = new Uint32Array(0);
  /**
   * Populations taken from `reuse`, whose member indices are made from their mask only if a child
   * is regated: the events of the mask in ascending order, as the walk keeps them.
   */
  const reusedMask: Record<string, Uint8Array> = {};
  const indicesOf = (popId: string): Uint32Array => {
    let indices = memberIndices[popId];
    if (indices) return indices;
    const mask = reusedMask[popId];
    if (mask) {
      indices = new Uint32Array(populationCounts[popId] ?? 0);
      let k = 0;
      for (let i = 0; i < n; i++) if (mask[i]) indices[k++] = i;
    } else {
      indices = new Uint32Array(n);
      for (let i = 0; i < n; i++) indices[i] = i;
    }
    memberIndices[popId] = indices;
    return indices;
  };
  /** Whether a population's members may differ from `reuse`'s: its own references or an ancestor's. */
  const regated = new Set<string>();
  const takenAsBefore = (childId: string, parentId: string): boolean => {
    if (!reuse || regated.has(parentId)) return false;
    const child = populations[childId];
    const mask = reuse.masks[childId];
    const count = reuse.counts[childId];
    if (!mask || mask.length !== n || typeof count !== "number") return false;
    return child.gate_refs.every((ref) => gates[ref.gate_id] !== undefined && !reuse.changed.has(gateMaskKey(ref.gate_id, ref.quadrant)));
  };

  const queue: string[] = [rootPopulationId];
  while (queue.length > 0) {
    const popId = queue.shift()!;
    const pop = populations[popId];
    // One scratch list per parent, reused by each of its children: a child keeps an exact-size
    // copy of its events, and only when it has children of its own to walk them. A list the
    // parent's size per child, kept as a view of it, held 96 x 12 MB at once under a debarcoding
    // parent of 3.2M events, and the Illustration tab's second gating of the file failed with
    // "Array buffer allocation failed".
    let scratch: Uint32Array | null = null;

    for (const childId of pop.children) {
      const child = populations[childId];
      if (!child) continue;

      if (takenAsBefore(childId, popId)) {
        const childCount = reuse!.counts[childId] as number;
        result[childId] = reuse!.masks[childId];
        reusedMask[childId] = reuse!.masks[childId];
        const parentCount = populationCounts[popId];
        populationCounts[childId] = childCount;
        child.event_count = childCount;
        child.percent_of_parent = percentOf(childCount, parentCount);
        const unevaluated = reuse!.notEvaluated?.[childId];
        if (unevaluated) notEvaluated[childId] = unevaluated;
        queue.push(childId);
        continue;
      }
      regated.add(childId);

      // Resolve each reference's mask once, dropping references to gates that no longer exist.
      // An "and" over no surviving reference is still the parent, and an "or" over none is still
      // empty, which is what the mask-at-a-time form did. A reference's measured columns are kept
      // only when they hold a NaN, for the walk to count.
      const refs: { mask: Uint8Array; include: boolean; x: ArrayLike<number> | null; y: ArrayLike<number> | null }[] = [];
      let available = populationCounts[popId] !== null;
      for (const ref of child.gate_refs) {
        if (!available) break;
        const gateDef = gates[ref.gate_id];
        if (!gateDef) continue;
        const mx = measuredColumn(gateDef.x_channel, gateDef);
        const my = measuredColumn(gateDef.y_channel, gateDef);
        if (!mx.column || !my.column) { available = false; break; }
        refs.push({
          mask: resolveGateMask(ref.gate_id, gateDef, ref.quadrant),
          include: ref.include,
          x: mx.hasNaN ? mx.column : null,
          y: my.hasNaN ? my.column : null,
        });
      }
      if (!available) {
        result[childId] = new Uint8Array(n);
        memberIndices[childId] = EMPTY_INDICES;
        populationCounts[childId] = null;
        child.event_count = null;
        child.percent_of_parent = null;
        queue.push(childId);
        continue;
      }
      const parentIndices = indicesOf(popId);

      const childMask = new Uint8Array(n);
      const kept = (scratch ??= new Uint32Array(parentIndices.length));
      let keptCount = 0;
      let noValueCount = 0;
      const requireAll = child.gate_refs.length === 0 || child.gate_logic !== "or";
      const anyNaN = refs.some((ref) => ref.x !== null || ref.y !== null);

      for (let k = 0; k < parentIndices.length; k++) {
        const i = parentIndices[k];
        // "and" starts inside and falls out on the first failing reference; "or" starts outside
        // and stops at the first satisfied one. Either way the remaining references are skipped.
        // A gate's mask is 0 for an event with a NaN on its axis, so the event is outside it.
        let inside = requireAll;
        for (let r = 0; r < refs.length; r++) {
          const gm = refs[r].mask;
          const bit = refs[r].include ? gm[i] : gm[i] ? 0 : 1;
          if (requireAll) {
            if (!bit) { inside = false; break; }
          } else if (bit) { inside = true; break; }
        }
        if (anyNaN) {
          for (let r = 0; r < refs.length; r++) {
            const ref = refs[r];
            if ((ref.x !== null && Number.isNaN(ref.x[i])) || (ref.y !== null && Number.isNaN(ref.y[i]))) {
              noValueCount++;
              break;
            }
          }
        }
        if (inside) {
          childMask[i] = 1;
          kept[keptCount++] = i;
        }
      }
      if (noValueCount > 0) notEvaluated[childId] = noValueCount;

      result[childId] = childMask;
      memberIndices[childId] = child.children.length ? kept.slice(0, keptCount) : EMPTY_INDICES;

      const childCount = keptCount;
      const parentCount = populationCounts[popId];
      populationCounts[childId] = childCount;
      child.event_count = childCount;
      child.percent_of_parent = percentOf(childCount, parentCount);

      queue.push(childId);
    }
  }

  return { masks: result, populations, notEvaluated };
}

/** count as a percentage of `of`, or null (not available) when `of` is 0 or not available. */
function percentOf(count: number, of: number | null): number | null {
  return of !== null && of > 0 ? round2((count / of) * 100) : null;
}

export interface GateCount {
  event_count: number | null;
  percent_of_parent: number | null;
  quadrants?: { event_count: number; percent_of_parent: number | null }[];
}

/**
 * Per-gate counts within a population mask. Quadrant gates yield four counts,
 * all relative to the parent population. Ported from compute_gate_counts().
 */
export function computeGateCounts(
  gates: Record<string, Gate>,
  popMask: Uint8Array | null,
  data: AssayData | GateAssayData,
  gateMasks?: GateMaskCache,
): Record<string, GateCount> {
  const mask = popMask ?? new Uint8Array(data.n).fill(1);
  const parentCount = countMask(mask);
  const counts: Record<string, GateCount> = {};
  // A gate on a channel the file lacks has no count here (null, not available), rather than 0.
  const lacks = (channel: string, gate: Gate) =>
    !("measured" in data && data.measured ? data.measured(channel) : columnsForGate(data, gate).column(channel));

  for (const gid of Object.keys(gates)) {
    const gate = gates[gid];
    if (lacks(gate.x_channel, gate) || lacks(gate.y_channel, gate)) {
      counts[gid] = { event_count: null, percent_of_parent: null };
      continue;
    }
    if (gate.gate_type === "quadrant") {
      const quads = [1, 2, 3, 4].map((q) => {
        const gm = gateMasks?.[gateMaskKey(gid, q)] ?? getGateMask(gate, columnsForGate(data, gate), q);
        let nIn = 0;
        for (let i = 0; i < mask.length; i++) if (mask[i] && gm[i]) nIn++;
        return {
          event_count: nIn,
          percent_of_parent: percentOf(nIn, parentCount),
        };
      });
      counts[gid] = { event_count: null, percent_of_parent: null, quadrants: quads };
    } else {
      const gm = gateMasks?.[gateMaskKey(gid)] ?? getGateMask(gate, columnsForGate(data, gate));
      let nIn = 0;
      for (let i = 0; i < mask.length; i++) if (mask[i] && gm[i]) nIn++;
      counts[gid] = {
        event_count: nIn,
        percent_of_parent: percentOf(nIn, parentCount),
      };
    }
  }
  return counts;
}

/**
 * Populations in display order: root first, then each node's children in their
 * persisted order. Depth is 0 at the root. Used by the tree view and tables so
 * every consumer stays in lockstep with user-controlled ordering.
 */
export function populationTreeOrder(
  populations: PopulationMap,
  rootId: string | null,
): { popId: string; depth: number; isLastPath: boolean[] }[] {
  const out: { popId: string; depth: number; isLastPath: boolean[] }[] = [];
  if (!rootId || !populations[rootId]) return out;
  const visited = new Set<string>();
  // isLastPath[i] = "the ancestor at depth i+1 is its parent's last child" — feeds the tree
  // connector glyphs (└ vs ├, │ carried down). Matches PopulationTree's own recursion exactly.
  const walk = (popId: string, depth: number, isLastPath: boolean[]) => {
    if (visited.has(popId)) return;
    visited.add(popId);
    const pop = populations[popId];
    if (!pop) return;
    out.push({ popId, depth, isLastPath });
    const childIds = [...new Set(pop.children)].filter((c) => c in populations);
    childIds.forEach((cid, i) => walk(cid, depth + 1, [...isLastPath, i === childIds.length - 1]));
  };
  walk(rootId, 0, []);
  return out;
}

/** Lowest colour slot not used by any population — a new population takes this, so it reuses a freed
 * slot rather than drifting and avoids colliding with an existing population's colour where possible. */
export function pickPopColorSlot(populations: PopulationMap): number {
  const used = new Set<number>();
  for (const p of Object.values(populations)) if (typeof p.colorSlot === "number") used.add(p.colorSlot);
  let s = 0;
  while (used.has(s)) s++;
  return s;
}

/** Backfill colorSlot on any population missing it (loaded from a pre-colorSlot workspace / GatingML),
 * assigning in tree order so the result is deterministic and matches the population tree. In place. */
export function ensurePopColorSlots(populations: PopulationMap, rootId: string | null): void {
  for (const { popId } of populationTreeOrder(populations, rootId)) {
    const p = populations[popId];
    if (p && popId !== rootId && typeof p.colorSlot !== "number") p.colorSlot = pickPopColorSlot(populations);
  }
}
