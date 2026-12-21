// refineGates.ts — barcode gates moved onto the events of the samples that use them.
//
// The barcode table import places every gate from a template without reading the file, so the
// gates then have to be moved by hand. Here the table's own statement of which channels each
// sample carries is used to say which events belong to which sample, and each chosen gate is
// moved to where it best separates the events of its samples from the rest:
//
//   1. The scheme is read back from the tree: the barcode planes (as a learned template finds
//      them), the state each gate stands for, and so the code of each sample population.
//   2. Each event of the parent population is given to a sample by its channels alone. Every
//      barcode channel is rescaled so that its negative and positive modes sit at 0 and 1; a
//      sample's margin for an event is the event's lowest positive channel less its highest
//      negative channel; the event goes to the sample of greatest margin, and that margin is its
//      separation. Events below the separation threshold belong to no sample.
//   3. A gate is wanted to hold the events of the samples that use it and no others. Its shape is
//      kept and translated to the position of best F1 against those events; then, optionally,
//      each vertex in turn is moved a short way where that raises the F1 further.
//
// The search reads a count image of the plane (the parent's events binned once, with running
// sums along the rows) and never the events themselves, so its cost does not grow with the file.
// Nothing here changes a gate: the result is a set of proposed gates and what each would hold.

import { findDisplayPlanes, learnBarcodeTemplate, BARCODE_BELOW_ZERO, BARCODE_STATE_KEYS } from "../engine/barcodeTemplate";
import { getGateMask } from "../engine/gates";
import { isUnbounded, type Gate, type PolyRectGate, type PopulationMap, type Vertex } from "../engine/models";
import type { Sample } from "../engine/sample";
import { polygonSlabParts, polygonWithSlab } from "../plots/gatePayload";

/**
 * What the refinement reads of the events: one file (a Sample), or several pooled into one run of
 * events (pooledSample), whose `segments` say where each file's events start.
 */
export type RefineSample = Pick<Sample, "index" | "displayColumn" | "gatingDataFor" | "gateToDisplay" | "displayToGate" | "gateSpace"> & {
  segments?: readonly number[];
};

/**
 * Several files' events as one run, file after file: the display values and gating columns
 * concatenated, a gate's coordinates converted as the first file converts them (files that follow
 * one tree share its channels and transforms). A channel any file lacks reads as absent.
 */
export function pooledSample(samples: readonly Sample[]): RefineSample {
  const first = samples[0];
  const segments = [0];
  for (const s of samples) segments.push(segments[segments.length - 1] + s.fcs.nEvents);
  const total = segments[segments.length - 1];
  const joined = (parts: (ArrayLike<number> | undefined)[]): Float32Array | undefined => {
    if (parts.some((p) => !p)) return undefined;
    const out = new Float32Array(total);
    parts.forEach((p, f) => out.set(p as ArrayLike<number>, segments[f]));
    return out;
  };
  const display = new Map<number, Float32Array>();
  const gating = new Map<string, Float32Array | undefined>();
  return {
    segments,
    index: (channel) => (samples.every((s) => s.index(channel) !== undefined) ? first.index(channel) : undefined),
    displayColumn: (idx) => {
      let column = display.get(idx);
      if (!column) {
        const key = first.channels[idx].key;
        column = joined(samples.map((s) => s.displayColumn(s.index(key)!)))!;
        display.set(idx, column);
      }
      return column;
    },
    gatingDataFor: (gate) => ({
      n: total,
      column: (channel) => {
        // The same channel in the same space reads the same columns, whichever gate asks.
        const key = JSON.stringify([channel, gate.space ?? null, gate.transforms?.[channel] ?? null]);
        if (!gating.has(key)) gating.set(key, joined(samples.map((s) => s.gatingDataFor(gate).column(channel))));
        return gating.get(key);
      },
    }),
    gateToDisplay: (gate, channel, v) => first.gateToDisplay(gate, channel, v),
    displayToGate: (gate, channel, v) => first.displayToGate(gate, channel, v),
    gateSpace: (gate) => first.gateSpace(gate),
  };
}

export interface RefineTree {
  gates: Record<string, Gate>;
  populations: PopulationMap;
  root_population_id: string;
}

export interface RefineSettings {
  /** The least separation at which an event counts for a sample (rescaled units; 1 is the distance between a channel's modes). */
  separation: number;
  /** How far a gate may be translated, as a share of the plane's extent on each axis. */
  reach: number;
  /** Move each vertex after the translation. */
  edges: boolean;
  /** How far a vertex may move, as a share of the plane's extent on each axis. */
  edgeReach: number;
  /** Cells along each axis of the count image. */
  cells: number;
  /** A gate is proposed only when it holds its own events better than it does by at least this (F1). */
  gain: number;
  /**
   * How closely a gate is drawn to its own events along each barcode channel, 0 to 1.
   * At 0 it is left as it is; above that each of its edges is moved inwards, parallel to itself,
   * to a margin beyond the gate's events, and the margin shrinks to one cell of the image at 1.
   */
  hone: number;
  /** The gates of a plane are each cut back to its side of a line between its events and another gate's, with a gap between the two. */
  apart: boolean;
  /**
   * How far below zero (display units) the edge of a gate that lies along an axis is placed: the
   * edge that holds the negative side of a barcode channel, set straight along the axis and this
   * far below it, so the events at exactly zero, piled on the axis, are plainly inside.
   */
  belowZero: number;
  /**
   * The least distance (display units) pulling apart leaves between two gates of a plane: each is
   * cut back at least half of it from the line between them. Without it a gate stops a quarter of
   * the room between the two sets of events short of the line, within REFINE_SHORT_CELLS, and the
   * least where the sets run into each other, so two such gates could all but touch (David,
   * 2026-12-16, on a 116Cd by 112Cd plane).
   */
  gap: number;
}

/**
 * The default distance below zero of an edge along an axis: where the import's default barcode
 * template draws them (BARCODE_BELOW_ZERO, 0.2 since 2026-12-16), so a refined gate's axis edges
 * sit where the import puts them.
 */
export const REFINE_BELOW_ZERO = BARCODE_BELOW_ZERO;

/** The default least distance between two gates of a plane (display units); see RefineSettings.gap. */
export const REFINE_GAP = 0.2;

export const REFINE_DEFAULTS: Readonly<RefineSettings> = { separation: 0.3, reach: 0.35, edges: true, edgeReach: 0.03, cells: 256, gain: 0.002, hone: 0.85, apart: true, belowZero: REFINE_BELOW_ZERO, gap: REFINE_GAP };

/** The settings the dialog offers. */
export const REFINE_RANGES = {
  hone: { min: 0, max: 1, step: 0.05 },
  belowZero: { min: 0.05, max: 1, step: 0.05 },
  gap: { min: 0, max: 1, step: 0.05 },
} as const;

/** Fewer events than this given to a gate's samples, and the gate is left where it is. */
export const REFINE_MIN_EVENTS = 20;
/** In cells of the count image: how far beyond its own events a honed gate reaches as `hone` nears 0 and at 1, and the least and greatest distance a gate stops short of the line between it and another. */
export const REFINE_HONE_CELLS: readonly [number, number] = [16, 1];
export const REFINE_SHORT_CELLS: readonly [number, number] = [0.5, 2];
/** A vertex this far beyond a line or a range (display units) counts as on it: a gate cut once reads back as cut. */
const ON_THE_LINE = 1e-7;

export interface SchemePlane {
  x: string;
  y: string;
  /** The plane's gates among those the samples use. */
  gateIds: string[];
  /**
   * The plane's barcode gates no sample uses (a state no sample has, as the double positive of a
   * plane no sample is positive for both channels of): never refined, and the refined gates of the
   * plane are kept off them as they are kept off each other.
   */
  unused: string[];
}

export interface SchemeSample {
  populationId: string;
  name: string;
  gateIds: string[];
  /** The state of each barcode channel the sample's gates speak for. */
  code: Record<string, boolean>;
}

/** A barcoding scheme as a tree holds it under one parent population. */
export interface RefineScheme {
  parentId: string;
  channels: string[];
  /** Gate id to the state it stands for on each of its barcode channels. */
  states: Record<string, Record<string, boolean>>;
  planes: SchemePlane[];
  samples: SchemeSample[];
}

/**
 * The barcoding scheme among the children of `parentId`: the populations that are the AND of
 * barcode gates only, each with the code its gates give it. Null when fewer than two such
 * populations exist or two of them have the same code.
 */
export function barcodeSchemeUnder(tree: RefineTree, parentId: string, sample: Sample): RefineScheme | null {
  const parent = tree.populations[parentId];
  if (!parent) return null;
  const gates = Object.values(tree.gates);
  const cofactor = sample.arcsinhCofactor;
  const states: Record<string, Record<string, boolean>> = {};
  const planeOf: Record<string, [string, string]> = {};
  const learned = learnBarcodeTemplate(gates, cofactor, "", tree.populations, tree.root_population_id, sample);
  const taken = new Set<string>();
  for (const plane of learned?.planes ?? []) {
    taken.add(plane.x);
    taken.add(plane.y);
    for (const key of BARCODE_STATE_KEYS) {
      const id = plane.gateIds[key];
      states[id] = { [plane.x]: key[0] === "+", [plane.y]: key[1] === "+" };
      planeOf[id] = [plane.x, plane.y];
    }
  }
  for (const pair of findDisplayPlanes(gates, cofactor, taken, sample)) {
    states[pair.negId] = { [pair.channel]: false };
    states[pair.posId] = { [pair.channel]: true };
    planeOf[pair.negId] = planeOf[pair.posId] = [pair.x, pair.y];
  }

  const samples: SchemeSample[] = [];
  for (const id of parent.children) {
    const p = tree.populations[id];
    if (!p || p.gate_logic !== "and" || p.gate_refs.length === 0) continue;
    if (!p.gate_refs.every((r) => r.include && states[r.gate_id])) continue;
    const code: Record<string, boolean> = {};
    let consistent = true;
    for (const r of p.gate_refs) {
      for (const [channel, on] of Object.entries(states[r.gate_id])) {
        if (channel in code && code[channel] !== on) consistent = false;
        code[channel] = on;
      }
    }
    if (consistent) samples.push({ populationId: id, name: p.name, gateIds: p.gate_refs.map((r) => r.gate_id), code });
  }
  if (samples.length < 2) return null;
  const channels = [...new Set(samples.flatMap((s) => Object.keys(s.code)))];
  const codeKey = (s: SchemeSample) => channels.map((c) => (c in s.code ? (s.code[c] ? "1" : "0") : "?")).join("");
  if (new Set(samples.map(codeKey)).size !== samples.length) return null;
  if (channels.some((c) => sample.index(c) === undefined)) return null;

  const used = [...new Set(samples.flatMap((s) => s.gateIds))];
  const planes: SchemePlane[] = [];
  for (const id of used) {
    const [x, y] = planeOf[id];
    const plane = planes.find((q) => q.x === x && q.y === y);
    if (plane) plane.gateIds.push(id);
    else planes.push({ x, y, gateIds: [id], unused: [] });
  }
  const usedSet = new Set(used);
  for (const [id, [x, y]] of Object.entries(planeOf)) {
    const gate = tree.gates[id];
    if (usedSet.has(id) || !gate || (gate.gate_type !== "polygon" && gate.gate_type !== "rectangle")) continue;
    planes.find((q) => q.x === x && q.y === y)?.unused.push(id);
  }
  const usedStates: Record<string, Record<string, boolean>> = {};
  for (const id of used) usedStates[id] = states[id];
  return { parentId, channels, states: usedStates, planes, samples };
}

/**
 * The values in ascending order, as `TypedArray.prototype.sort` orders them (-0 before +0, NaN
 * last), by a radix sort of their bits in 16-bit digits: a pass over the values per digit rather
 * than a comparison sort, which on a million values is several times quicker.
 */
export function sortedValues<T extends Float32Array | Float64Array>(values: T): T {
  const n = values.length;
  const wide = values instanceof Float64Array;
  const words = wide ? 2 : 1;
  // The words of a value are read low first, as every platform the app runs on stores them.
  // Each value's bits made to order as unsigned integers: a negative value's bits all flipped, a
  // positive value's sign bit set; NaN after everything.
  const bits = new Uint32Array(values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength));
  let keys = new Uint32Array(n * words), spare = new Uint32Array(n * words);
  for (let i = 0; i < n; i++) {
    const high = bits[i * words + words - 1];
    if (Number.isNaN(values[i])) { for (let w = 0; w < words; w++) keys[i * words + w] = 0xffffffff; continue; }
    const negative = (high & 0x80000000) !== 0;
    for (let w = 0; w < words; w++) {
      const u = bits[i * words + w];
      keys[i * words + w] = negative ? ~u >>> 0 : w === words - 1 ? (u ^ 0x80000000) >>> 0 : u;
    }
  }
  const count = new Uint32Array(65536);
  for (let digit = 0; digit < 2 * words; digit++) {
    const w = digit >> 1, shift = (digit & 1) * 16;
    count.fill(0);
    for (let i = 0; i < n; i++) count[(keys[i * words + w] >>> shift) & 0xffff]++;
    let total = 0;
    for (let d = 0; d < 65536; d++) { const c = count[d]; count[d] = total; total += c; }
    for (let i = 0; i < n; i++) {
      const to = count[(keys[i * words + w] >>> shift) & 0xffff]++;
      for (let v = 0; v < words; v++) spare[to * words + v] = keys[i * words + v];
    }
    [keys, spare] = [spare, keys];
  }
  // Back from the ordered bits to the values.
  for (let i = 0; i < n; i++) {
    const negative = (keys[i * words + words - 1] & 0x80000000) === 0;
    for (let w = 0; w < words; w++) {
      const k = keys[i * words + w];
      keys[i * words + w] = negative ? ~k >>> 0 : w === words - 1 ? (k ^ 0x80000000) >>> 0 : k;
    }
  }
  return (wide ? new Float64Array(keys.buffer) : new Float32Array(keys.buffer)) as T;
}

/**
 * The centres of the lower and upper halves of the values (two-means from the 5th and 95th
 * centiles). The values are sorted once, with running sums, so each step finds its split by
 * bisection rather than reading every value.
 */
export function twoModes(values: ArrayLike<number>): [number, number] {
  const n = values.length;
  if (n === 0) return [0, 0];
  const sorted = values instanceof Float32Array ? sortedValues(values) : sortedValues(Float64Array.from(values as ArrayLike<number>));
  const below = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) below[i + 1] = below[i] + sorted[i];
  let lo = sorted[Math.floor(n * 0.05)], hi = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
  for (let it = 0; it < 50; it++) {
    const mid = (lo + hi) / 2;
    // The number of values below mid.
    let from = 0, to = n;
    while (from < to) { const m = (from + to) >>> 1; if (sorted[m] < mid) from = m + 1; else to = m; }
    const nl = from, nh = n - from, sl = below[from], sh = below[n] - below[from];
    const a = nl ? sl / nl : lo, b = nh ? sh / nh : hi;
    if (Math.abs(a - lo) + Math.abs(b - hi) < 1e-9) break;
    lo = a;
    hi = b;
  }
  return [lo, hi];
}

export interface SchemeAssignment {
  /** Per event: the index of its sample in the scheme; -1 outside the parent. */
  sample: Int16Array;
  /** Per event: the margin of that sample (0 outside the parent). */
  separation: Float32Array;
  /** The negative and positive modes of each channel within the parent, in display units. */
  modes: Record<string, [number, number]>;
  /** Channels whose two modes coincide, so that they cannot tell samples apart. */
  flat: string[];
}

/** Each event of the parent given to the sample its barcode channels fit best. */
export function assignByScheme(sample: RefineSample, parent: Uint8Array, scheme: RefineScheme): SchemeAssignment {
  const n = parent.length;
  const columns = scheme.channels.map((c) => sample.displayColumn(sample.index(c)!));
  const modes: Record<string, [number, number]> = {};
  const flat = new Set<string>();
  // Pooled files are rescaled file by file: each file's modes of each channel, from its own parent's events.
  const segments = sample.segments ?? [0, n];
  const fileOf = new Uint16Array(n);
  const lows: number[][] = [], spans: number[][] = [];
  for (let f = 0; f + 1 < segments.length; f++) {
    const from = segments[f], to = segments[f + 1];
    fileOf.fill(f, from, to);
    let events = 0;
    for (let i = from; i < to; i++) events += parent[i];
    lows.push([]);
    spans.push([]);
    scheme.channels.forEach((channel, k) => {
      // The display values are single precision, so the parent's values are kept as they are.
      const within = new Float32Array(events);
      for (let i = from, j = 0; i < to; i++) if (parent[i]) within[j++] = columns[k][i];
      const [lo, hi] = twoModes(within);
      // The modes reported are the first file's.
      if (f === 0) modes[channel] = [lo, hi];
      if (events > 0 && !(hi - lo > 1e-6)) flat.add(channel);
      lows[f].push(lo);
      spans[f].push(hi - lo > 1e-6 ? hi - lo : 1);
    });
  }
  const positives = scheme.samples.map((s) => scheme.channels.map((c, k) => (s.code[c] === true ? k : -1)).filter((k) => k >= 0));
  const negatives = scheme.samples.map((s) => scheme.channels.map((c, k) => (s.code[c] === false ? k : -1)).filter((k) => k >= 0));
  const assigned = new Int16Array(n).fill(-1);
  const separation = new Float32Array(n);
  const scaled = new Float64Array(scheme.channels.length);
  for (let i = 0; i < n; i++) {
    if (!parent[i]) continue;
    const low = lows[fileOf[i]], span = spans[fileOf[i]];
    for (let k = 0; k < scaled.length; k++) scaled[k] = (columns[k][i] - low[k]) / span[k];
    let best = -Infinity, at = -1;
    for (let s = 0; s < positives.length; s++) {
      let lowest = Infinity, highest = -Infinity;
      for (const k of positives[s]) if (scaled[k] < lowest) lowest = scaled[k];
      for (const k of negatives[s]) if (scaled[k] > highest) highest = scaled[k];
      const margin = (positives[s].length ? lowest : 1) - (negatives[s].length ? highest : 0);
      if (margin > best) { best = margin; at = s; }
    }
    assigned[i] = at;
    separation[i] = best;
  }
  return { sample: assigned, separation, modes, flat: [...flat] };
}

// ── The count image of a plane ──────────────────────────────────────────────────────────────

export interface CountImage {
  x0: number;
  y0: number;
  cellX: number;
  cellY: number;
  nx: number;
  ny: number;
  /** Row r holds nx + 1 running sums: entry c is the count of cells 0 to c - 1 of that row. */
  all: Float64Array;
  wanted: Float64Array;
  /** Wanted events in the whole image. */
  total: number;
}

/**
 * The plane's extent over the chosen events as `cells` cells a side, the least and greatest values
 * at the centres of the first and last. A mass cytometry file holds many events at exactly its
 * least value (zero counts), and a cell counts as inside a polygon when its centre is: with the
 * least value at a centre, those events are counted as the polygon holds them.
 */
export function planeFrame(x: ArrayLike<number>, y: ArrayLike<number>, within: Uint8Array, cells: number): Pick<CountImage, "x0" | "y0" | "cellX" | "cellY" | "nx" | "ny"> | null {
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < within.length; i++) {
    if (!within[i]) continue;
    const vx = x[i], vy = y[i];
    if (vx < xMin) xMin = vx;
    if (vx > xMax) xMax = vx;
    if (vy < yMin) yMin = vy;
    if (vy > yMax) yMax = vy;
  }
  if (!(xMax > xMin) || !(yMax > yMin)) return null;
  const cellX = (xMax - xMin) / (cells - 1), cellY = (yMax - yMin) / (cells - 1);
  return { x0: xMin - cellX / 2, y0: yMin - cellY / 2, cellX, cellY, nx: cells, ny: cells };
}

/** The events of `within` binned on the frame: all of them, and those of `wanted`. */
export function countImage(x: ArrayLike<number>, y: ArrayLike<number>, within: Uint8Array, wanted: Uint8Array, frame: Pick<CountImage, "x0" | "y0" | "cellX" | "cellY" | "nx" | "ny">): CountImage {
  const { x0, y0, cellX, cellY, nx, ny } = frame;
  const all = new Float64Array(ny * (nx + 1)), want = new Float64Array(ny * (nx + 1));
  let total = 0;
  for (let i = 0; i < within.length; i++) {
    if (!within[i]) continue;
    const c = Math.min(nx - 1, Math.max(0, Math.floor((x[i] - x0) / cellX)));
    const r = Math.min(ny - 1, Math.max(0, Math.floor((y[i] - y0) / cellY)));
    const at = r * (nx + 1) + c + 1;
    all[at]++;
    if (wanted[i]) { want[at]++; total++; }
  }
  for (let r = 0; r < ny; r++) {
    const row = r * (nx + 1);
    for (let c = 1; c <= nx; c++) { all[row + c] += all[row + c - 1]; want[row + c] += want[row + c - 1]; }
  }
  return { x0, y0, cellX, cellY, nx, ny, all, wanted: want, total };
}

/**
 * The events a polygon holds on the image, a cell counting as inside when its centre is, with
 * the polygon shifted by (sx, sy): [all events inside, wanted events inside].
 */
export function countInPolygon(image: CountImage, vertices: readonly Vertex[], sx = 0, sy = 0, crossings: number[] = []): [number, number] {
  let yLo = Infinity, yHi = -Infinity;
  for (const v of vertices) { if (v[1] < yLo) yLo = v[1]; if (v[1] > yHi) yHi = v[1]; }
  const rLo = Math.max(0, Math.ceil((yLo + sy - image.y0) / image.cellY - 0.5));
  const rHi = Math.min(image.ny - 1, Math.floor((yHi + sy - image.y0) / image.cellY - 0.5));
  let inside = 0, wanted = 0;
  for (let r = rLo; r <= rHi; r++) {
    const yc = image.y0 + (r + 0.5) * image.cellY - sy;
    crossings.length = 0;
    for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
      const yi = vertices[i][1], yj = vertices[j][1];
      if ((yi > yc) !== (yj > yc)) crossings.push(vertices[i][0] + ((yc - yi) * (vertices[j][0] - vertices[i][0])) / (yj - yi) + sx);
    }
    // In order along the row; a row crosses most outlines twice, so an insertion sort.
    for (let k = 1; k < crossings.length; k++) {
      const v = crossings[k];
      let j = k - 1;
      while (j >= 0 && crossings[j] > v) { crossings[j + 1] = crossings[j]; j--; }
      crossings[j + 1] = v;
    }
    const row = r * (image.nx + 1);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const c0 = Math.min(image.nx, Math.max(0, Math.ceil((crossings[k] - image.x0) / image.cellX - 0.5)));
      const c1 = Math.min(image.nx, Math.max(0, Math.ceil((crossings[k + 1] - image.x0) / image.cellX - 0.5)));
      if (c1 > c0) { inside += image.all[row + c1] - image.all[row + c0]; wanted += image.wanted[row + c1] - image.wanted[row + c0]; }
    }
  }
  return [inside, wanted];
}

/** F1 of a polygon against the image's wanted events. */
export function polygonF1(image: CountImage, vertices: readonly Vertex[], sx = 0, sy = 0, scratch: number[] = []): number {
  const [inside, wanted] = countInPolygon(image, vertices, sx, sy, scratch);
  return inside + image.total > 0 ? (2 * wanted) / (inside + image.total) : 0;
}

/**
 * The translation of the shape, in whole cells within `reach` cells on each axis that may move,
 * of best F1: every fourth cell first, then every cell within four of each of the three best.
 * Of equal scores the shorter move wins, so a gate already in place stays.
 */
export function bestTranslation(image: CountImage, vertices: readonly Vertex[], reach: [number, number]): { shift: [number, number]; f1: number; from: number } {
  const scratch: number[] = [];
  const from = polygonF1(image, vertices, 0, 0, scratch);
  let best = from, bx = 0, by = 0;
  const offer = (ix: number, iy: number): number => {
    const score = polygonF1(image, vertices, ix * image.cellX, iy * image.cellY, scratch);
    if (score > best + 1e-9 || (Math.abs(score - best) <= 1e-9 && Math.abs(ix) + Math.abs(iy) < Math.abs(bx) + Math.abs(by))) { best = score; bx = ix; by = iy; }
    return score;
  };
  const steps = (r: number, step: number, centre = 0): number[] => {
    const out: number[] = [];
    for (let k = -Math.floor(r / step); k <= Math.floor(r / step); k++) out.push(centre + k * step);
    return out;
  };
  const coarse: [number, number, number][] = [];
  for (const ix of steps(reach[0], 4)) for (const iy of steps(reach[1], 4)) coarse.push([offer(ix, iy), ix, iy]);
  coarse.sort((a, b) => b[0] - a[0]);
  for (const [, cx, cy] of coarse.slice(0, 3)) {
    for (const ix of reach[0] ? steps(4, 1, cx) : [0]) for (const iy of reach[1] ? steps(4, 1, cy) : [0]) {
      if (Math.abs(ix) <= reach[0] && Math.abs(iy) <= reach[1]) offer(ix, iy);
    }
  }
  return { shift: [bx * image.cellX, by * image.cellY], f1: best, from };
}

function segmentsCross(a: Vertex, b: Vertex, c: Vertex, d: Vertex): boolean {
  const side = (p: Vertex, q: Vertex, r: Vertex) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = side(c, d, a), d2 = side(c, d, b), d3 = side(a, b, c), d4 = side(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** No two edges that do not share a vertex cross. */
export function isSimplePolygon(vertices: readonly Vertex[]): boolean {
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsCross(vertices[i], vertices[(i + 1) % n], vertices[j], vertices[(j + 1) % n])) return false;
    }
  }
  return true;
}

/**
 * Each vertex in turn moved to the cell, within `reach` cells of where it is, of best F1; two
 * passes. A move that makes the outline cross itself is not taken. Returns the vertices and how
 * many moved.
 */
export function refineVertices(image: CountImage, vertices: readonly Vertex[], reach: [number, number], onMove?: (outline: Vertex[], f1: number) => void): { vertices: Vertex[]; moved: number; f1: number } {
  const scratch: number[] = [];
  const out = vertices.map(([x, y]) => [x, y] as Vertex);
  let best = polygonF1(image, out, 0, 0, scratch);
  const movedAt = new Set<number>();
  for (let pass = 0; pass < 2; pass++) {
    for (let v = 0; v < out.length; v++) {
      const [ox, oy] = out[v];
      let at: Vertex = [ox, oy];
      for (let ix = -reach[0]; ix <= reach[0]; ix++) {
        for (let iy = -reach[1]; iy <= reach[1]; iy++) {
          if (ix === 0 && iy === 0) continue;
          out[v] = [ox + ix * image.cellX, oy + iy * image.cellY];
          const score = polygonF1(image, out, 0, 0, scratch);
          if (score > best + 1e-9 && isSimplePolygon(out)) { best = score; at = [out[v][0], out[v][1]]; }
        }
      }
      out[v] = at;
      if (at[0] !== ox || at[1] !== oy) { movedAt.add(v); onMove?.(out.map(([px, py]) => [px, py] as Vertex), best); }
    }
  }
  return { vertices: out, moved: movedAt.size, f1: best };
}

// ── Keeping the gates of a plane apart ──────────────────────────────────────────────────────

/** The part of a polygon where a·x + b·y <= c; fewer than three vertices when nothing is left. */
export function cutPolygon(vertices: readonly Vertex[], a: number, b: number, c: number): Vertex[] {
  const out: Vertex[] = [];
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const p = vertices[i], q = vertices[(i + 1) % n];
    const dp = a * p[0] + b * p[1] - c, dq = a * q[0] + b * q[1] - c;
    if (dp <= 0) out.push([p[0], p[1]]);
    if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
      const t = dp / (dp - dq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out.filter((v, i) => { const w = out[(i + out.length - 1) % out.length]; return out.length < 2 || v[0] !== w[0] || v[1] !== w[1]; });
}

/**
 * A polygon without the vertices that add nothing to its outline: those on the line between their
 * neighbours, and corners that stand out from that line by no more than `within`. A corner that
 * points inwards is kept, so the polygon never grows.
 */
export function tidyPolygon(vertices: readonly Vertex[], within: number): Vertex[] {
  const out = vertices.map(([x, y]) => [x, y] as Vertex);
  let area = 0;
  for (let i = 0; i < out.length; i++) { const p = out[i], q = out[(i + 1) % out.length]; area += p[0] * q[1] - q[0] * p[1]; }
  for (let removed = true; removed && out.length > 3; ) {
    removed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const p = out[(i + out.length - 1) % out.length], q = out[i], r = out[(i + 1) % out.length];
      const length = Math.hypot(r[0] - p[0], r[1] - p[1]);
      const turn = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
      const off = length > 0 ? Math.abs((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / length : Math.hypot(q[0] - p[0], q[1] - p[1]);
      // Between its neighbours along the line as well as near it: a spike that doubles back is kept.
      const along = length > 0 ? ((q[0] - p[0]) * (r[0] - p[0]) + (q[1] - p[1]) * (r[1] - p[1])) / (length * length) : 0;
      const outward = turn * area > 0;
      if (along >= 0 && along <= 1 && (off <= 1e-9 || (outward && off <= within))) { out.splice(i, 1); removed = true; i--; }
    }
  }
  return out;
}

function insidePolygon(p: Vertex, vertices: readonly Vertex[]): boolean {
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [xi, yi] = vertices[i], [xj, yj] = vertices[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Two outlines share area: an edge of one crosses an edge of the other, or one lies inside the other. */
export function outlinesOverlap(a: readonly Vertex[], b: readonly Vertex[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  }
  return insidePolygon(a[0], b) || insidePolygon(b[0], a);
}

/**
 * Where to divide two sorted sets of values, the first meant to lie below the second: the value
 * with the fewest of either on its wrong side and, among those, in the widest gap between
 * neighbouring values. Null when no value lies between two different ones.
 */
function bestSplit(low: Float64Array, high: Float64Array): { at: number; wrong: number; gap: number } | null {
  let i = 0, j = 0, last = NaN, best: { at: number; wrong: number; gap: number } | null = null;
  while (i < low.length || j < high.length) {
    const next = j >= high.length || (i < low.length && low[i] <= high[j]) ? low[i] : high[j];
    if (i + j > 0 && next > last) {
      // Dividing between `last` and `next`: the rest of the first set and the second set so far are on the wrong side.
      const wrong = low.length - i + j, gap = next - last;
      if (!best || wrong < best.wrong || (wrong === best.wrong && gap > best.gap)) best = { at: (last + next) / 2, wrong, gap };
    }
    while (i < low.length && low[i] === next) i++;
    while (j < high.length && high[j] === next) j++;
    last = next;
  }
  return best;
}

/**
 * The line that divides the events of one gate from those of another on a plane, as a·x + b·y = c
 * with (a, b) a unit vector from the first set towards the second. Its direction is the one along
 * which the two sets lie furthest apart for their spread (Fisher's discriminant), or an axis of
 * the plane when `straight` (a rectangle's side can only move along an axis) or when the gates
 * differ along one channel only (`along`). Null when either set is empty or nothing divides them.
 */
export function dividingLine(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  first: Uint8Array,
  second: Uint8Array,
  along: [boolean, boolean],
  straight: boolean,
): { a: number; b: number; c: number; wrong: number; gap: number } | null {
  const n = first.length;
  const sum = [[0, 0, 0], [0, 0, 0]], square = [0, 0, 0];
  // The events of either set in file order, and which set each is in: every pass below reads these only.
  let m = 0;
  for (let i = 0; i < n; i++) if (first[i] || second[i]) m++;
  const at = new Uint32Array(m), set = new Uint8Array(m);
  for (let i = 0, j = 0; i < n; i++) {
    if (first[i]) { at[j] = i; set[j++] = 0; } else if (second[i]) { at[j] = i; set[j++] = 1; }
  }
  for (let j = 0; j < m; j++) {
    const i = at[j], k = set[j];
    sum[k][0]++; sum[k][1] += x[i]; sum[k][2] += y[i];
  }
  if (!sum[0][0] || !sum[1][0]) return null;
  const mean = sum.map(([count, sx, sy]) => [sx / count, sy / count]);
  for (let j = 0; j < m; j++) {
    const i = at[j], k = set[j];
    const dx = x[i] - mean[k][0], dy = y[i] - mean[k][1];
    square[0] += dx * dx; square[1] += dx * dy; square[2] += dy * dy;
  }
  const split = (a: number, b: number) => {
    const low = new Float64Array(sum[0][0]), high = new Float64Array(sum[1][0]);
    let li = 0, hi = 0;
    for (let j = 0; j < m; j++) {
      const i = at[j];
      if (set[j] === 0) low[li++] = a * x[i] + b * y[i];
      else high[hi++] = a * x[i] + b * y[i];
    }
    const found = bestSplit(sortedValues(low), sortedValues(high));
    return found ? { a, b, c: found.at, wrong: found.wrong, gap: found.gap } : null;
  };
  const dx = mean[1][0] - mean[0][0], dy = mean[1][1] - mean[0][1];
  const axis = (k: 0 | 1) => (k === 0 ? (dx === 0 ? null : split(Math.sign(dx), 0)) : dy === 0 ? null : split(0, Math.sign(dy)));
  if (!along[0] && !along[1]) return null;
  if (!along[1]) return axis(0);
  if (!along[0]) return axis(1);
  if (straight) {
    const tried = [axis(0), axis(1)].filter((v): v is NonNullable<typeof v> => !!v);
    tried.sort((p, q) => p.wrong - q.wrong || q.gap - p.gap);
    return tried[0] ?? null;
  }
  // Within-set scatter, with a little added so a set piled on one value still gives a direction.
  const total = sum[0][0] + sum[1][0], ridge = 1e-6 * (square[0] + square[2]) / total + 1e-12;
  const sxx = square[0] / total + ridge, sxy = square[1] / total, syy = square[2] / total + ridge;
  const det = sxx * syy - sxy * sxy;
  let a = det > 0 ? (syy * dx - sxy * dy) / det : dx, b = det > 0 ? (sxx * dy - sxy * dx) / det : dy;
  const length = Math.hypot(a, b);
  if (!(length > 0)) return null;
  a /= length; b /= length;
  return split(a, b);
}

// ── Refining the chosen gates ───────────────────────────────────────────────────────────────

export type RefineKeptReason =
  | "not-refinable"   // a quadrant or an ellipse, or a gate on a channel the file lacks
  | "not-in-scheme"
  | "few-events"
  | "one-mode"
  | "no-extent"
  | "in-place"
  | "unused";         // a gate of the plane no sample uses: left as it is, and the others kept off it

export interface RefinedGate {
  gateId: string;
  /** The gate as proposed; the gate as it is when `status` is "kept". */
  gate: Gate;
  status: "moved" | "kept";
  reason?: RefineKeptReason;
  /** The translation, in display units of the plane's two channels. */
  shift: [number, number];
  /** Vertices (a rectangle's sides) moved by the edge step. */
  vertexMoves: number;
  /** Edges of the gate were drawn in to its own events. */
  honed: boolean;
  /** The other gates of its plane the gate was cut back from, so that the two do not overlap. */
  cuts: number;
  /** Events of the parent inside the gate as it is, and as proposed. */
  before: number;
  after: number;
  /** The events the gate should hold (its samples' events), and those of them inside the proposed gate. */
  wanted: number;
  own: number;
  /** Events inside the proposed gate that the scheme gives to no sample. */
  lowSeparation: number;
  /** Events of the parent inside the proposed gate and inside another gate of its plane. */
  overlap: number;
  /** The outline in display units of the plane's channels, as it is and as proposed, for drawing. */
  outline: { before: Vertex[]; after: Vertex[] };
  /** The outline after each step that changed it, in the order the steps ran; the last is the gate as proposed. */
  steps: { step: RefineStep; outline: Vertex[] }[];
  /** With `trace`: the scores after each stage, in the order they ran. */
  trace?: TracePoint[];
  /** With `trace`: of the parent's events inside the gate as written, those of its own. */
  ownBefore?: number;
}

/**
 * A stage of the search, as the score trace records it (David, 2026-12-16): the gate as written,
 * the coarse placement on the count image, the fine placement among its neighbours by the events,
 * each vertex (or side) move, honing, pulling apart, the axis edges and the re-cut.
 */
export type TraceStage = "written" | "coarse" | "fine" | "vertex" | "honed" | "apart" | "axes" | "recut";

/** The gate after one stage, scored on the events: F1, purity ("Its own") and capture of the gate's own events. */
export interface TracePoint {
  stage: TraceStage;
  /** Parent events inside the gate, and of those the gate's own (its samples' events). */
  inside: number;
  own: number;
  f1: number;
  purity: number;
  capture: number;
  /** For a stage that is a search: the score it maximises (F1 on the count image for the coarse placement and the vertex moves, on the events for the fine placement). */
  searched?: number;
  /** False for vertex moves the gate did not keep (the moves left it holding its events no better). */
  taken: boolean;
  /** The outline after the stage, in display units of the plane. */
  outline: Vertex[];
}

/** Options of a run: the settings, and whether the scores are recorded as the search runs (display only; the gates proposed are the same). */
export type RefineOptions = Partial<RefineSettings> & {
  trace?: boolean;
  /** Told where a run is, as it goes: the plane in progress (empty before the first) and the step. Display only. */
  progress?: (at: RefineProgress) => void;
};

/** The steps a run reports: the scheme's assignment of events, then per plane each gate's placement and vertices, honing, pulling apart and the axis edges. */
export type RefineProgressStep = "assignment" | "placement" | "vertices" | "honing" | "apart" | "axes";
export interface RefineProgress { step: RefineProgressStep; plane: { x: string; y: string } | null; planeIndex: number; planes: number }

/** Each event's barcode margin under the parent (assignByScheme's separation) in bins, the threshold and how many lie below it. */
export interface SeparationHistogram {
  /** The first bin's lower edge and the bins' width; values beyond the ends are counted in the end bins. */
  from: number;
  width: number;
  counts: number[];
  threshold: number;
  /** Parent events below the threshold: given to no sample. */
  below: number;
  events: number;
}

/** A sample's events under the parent: inside all of its gates as written, and as proposed. */
export interface SampleCapture {
  populationId: string;
  name: string;
  before: number;
  after: number;
}

/** What a run recorded besides the gates, with `trace`. */
export interface RefineDiagnostics {
  separation: SeparationHistogram;
  samples: SampleCapture[];
}

/** What changed a gate: moved onto its events, its vertices refined, its edges drawn in to its events, cut back from its neighbours, its edges along the axes set below zero. */
export type RefineStep = "moved" | "edges" | "honed" | "apart" | "axes";
export const REFINE_STEPS: readonly RefineStep[] = ["moved", "edges", "honed", "apart", "axes"];

export interface RefinedPlane {
  x: string;
  y: string;
  gateIds: string[];
  /** The plane's gates no sample uses, left as they are (SchemePlane.unused). */
  unused?: string[];
  /** The parent's events on the plane, for drawing: ny rows of nx counts from (x0, y0). */
  image: { x0: number; y0: number; cellX: number; cellY: number; nx: number; ny: number; counts: Float32Array } | null;
}

export interface RefineResult {
  gates: RefinedGate[];
  planes: RefinedPlane[];
  /** Events of the parent, and those the scheme gives to a sample. */
  parentEvents: number;
  assigned: number;
  modes: Record<string, [number, number]>;
  /** With `trace`. */
  diagnostics?: RefineDiagnostics;
}

/** The counts of each cell, from an image's running sums. */
export function cellCounts(image: Pick<CountImage, "nx" | "ny" | "all">): Float32Array {
  const counts = new Float32Array(image.nx * image.ny);
  for (let r = 0; r < image.ny; r++) for (let c = 0; c < image.nx; c++) counts[r * image.nx + c] = image.all[r * (image.nx + 1) + c + 1] - image.all[r * (image.nx + 1) + c];
  return counts;
}

/**
 * A gate as the search moves it, in display units of its plane (x along the plane's first channel):
 * a polygon by its vertices, a rectangle by its four sides, of which a side with no bound stays.
 */
interface Shape {
  outline(): Vertex[];
  shifted(sx: number, sy: number): Shape;
  /** The shape with each vertex (or side) moved within `reach` cells where the image scores it higher, and how many moved. */
  edges(image: CountImage, reach: [number, number], onMove?: (moved: Shape, f1: number) => void): { shape: Shape; moved: number };
  /** The part of the shape where a·x + b·y <= c; null when that is all of it, none of it, or not a shape of this kind. */
  cut(a: number, b: number, c: number): Shape | null;
  /**
   * The shape drawn in to its own events: each edge moved inwards, parallel to itself, to `margin`
   * beyond the furthest of the events in its direction (`support(a, b)` is the greatest a·x + b·y
   * among them). An edge already nearer stays, as do a side with no bound and an edge that faces
   * along an axis that is not `free`. A polygon with a corner that points inwards is cut to the
   * events' range along the free axes instead. An edge for which `kept(a, b)` holds, given its
   * outward normal, stays where it is. Null when nothing moves.
   */
  honed(support: (a: number, b: number) => number, margin: (a: number, b: number) => number, free: readonly [boolean, boolean], kept: (a: number, b: number) => boolean): Shape | null;
  /**
   * The shape with its edge along each axis named set straight along that axis at `at`: for
   * `along[0]` the side that faces the y axis (the edge at the shape's least x), for `along[1]`
   * the side that faces the x axis. Null when that is how it already lies, or no shape results.
   */
  onAxes(along: readonly [boolean, boolean], at: number): Shape | null;
  /** The shape without vertices that add nothing to its outline. */
  tidied(within: number): Shape;
  gate(): PolyRectGate | null;
}

/** An edge faces an axis when its outward normal lies within about 40 degrees of pointing at it. */
const FACING = 0.75;

/** The same outline, from whichever vertex it starts, every vertex within `ON_THE_LINE`. */
function sameOutline(a: readonly Vertex[], b: readonly Vertex[]): boolean {
  if (a.length !== b.length) return false;
  const near = (p: Vertex, q: Vertex) => Math.abs(p[0] - q[0]) <= ON_THE_LINE && Math.abs(p[1] - q[1]) <= ON_THE_LINE;
  for (let shift = 0; shift < b.length; shift++) if (a.every((p, k) => near(p, b[(k + shift) % b.length]))) return true;
  return false;
}

/**
 * A polygon with the side that faces down `axis` (the y axis for 0, the x axis for 1) made one
 * straight edge along the axis at coordinate `at`. That side is the run of edges whose outward
 * normal points down the axis (or, where no edge does, the polygon's furthest vertex that way);
 * it is replaced by an edge at `at` between the lines of the two edges either side of it, carried
 * on to meet it, so those edges keep their direction. Anything beyond `at` is then cut away.
 * Null when no polygon results.
 */
export function alongAxis(points: readonly Vertex[], axis: 0 | 1, at: number): Vertex[] | null {
  const n = points.length;
  if (n < 3) return null;
  let area = 0;
  for (let k = 0; k < n; k++) { const p = points[k], q = points[(k + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; }
  if (!(Math.abs(area) > 0)) return null;
  // Edge k runs from vertex k to vertex k + 1; its outward normal's component along the axis.
  const facing = points.map((p, k) => {
    const q = points[(k + 1) % n], length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!(length > 0)) return false;
    const normal = axis === 0 ? (Math.sign(area) * (q[1] - p[1])) / length : (-Math.sign(area) * (q[0] - p[0])) / length;
    return normal < -FACING;
  });
  // The run of facing edges that reaches furthest down the axis, as the vertices it starts and ends on.
  let first = -1, last = -1, lowest = Infinity;
  for (let k = 0; k < n; k++) {
    if (!facing[k] || facing[(k + n - 1) % n]) continue;
    let end = k;
    while (facing[(end + 1) % n] && (end + 1) % n !== k) end = (end + 1) % n;
    let low = Infinity;
    for (let j = k; ; j = (j + 1) % n) { low = Math.min(low, points[j][axis], points[(j + 1) % n][axis]); if (j === end) break; }
    if (low < lowest) { lowest = low; first = k; last = (end + 1) % n; }
  }
  if (first < 0) {
    if (facing.every(Boolean)) return null;
    // No edge faces the axis: the polygon's furthest vertex that way stands for the side.
    let at0 = 0;
    for (let k = 1; k < n; k++) if (points[k][axis] < points[at0][axis]) at0 = k;
    first = last = at0;
  }
  const span = Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis])) || 1;
  /** Where the line through p and q meets the axis line; straight across from q when they run along it or meet too far off. */
  const meet = (p: Vertex, q: Vertex): Vertex => {
    const other = 1 - axis, d = q[axis] - p[axis];
    const projected: Vertex = axis === 0 ? [at, q[other]] : [q[other], at];
    if (Math.abs(d) <= 1e-12) return projected;
    const t = (at - p[axis]) / d;
    const along = p[other] + t * (q[other] - p[other]);
    if (!Number.isFinite(along) || Math.abs(along - q[other]) > 2 * span + Math.abs(at - q[axis]) * 4) return projected;
    return axis === 0 ? [at, along] : [along, at];
  };
  const before = points[(first + n - 1) % n], start = points[first], end = points[last], after = points[(last + 1) % n];
  const kept: Vertex[] = [];
  for (let k = (last + 1) % n; k !== first; k = (k + 1) % n) kept.push([points[k][0], points[k][1]]);
  if (kept.length < 1) return null;
  const out: Vertex[] = [...kept, meet(before, start), meet(after, end)];
  // Nothing beyond the axis line: the side that faces it lies on it.
  const left = axis === 0 ? cutPolygon(out, -1, 0, -at) : cutPolygon(out, 0, -1, -at);
  const tidy = tidyPolygon(left, 0);
  return tidy.length >= 3 && isSimplePolygon(tidy) ? tidy : null;
}

function polygonShape(gate: PolyRectGate, sample: RefineSample, flip: boolean, points: Vertex[]): Shape {
  return {
    outline: () => points,
    shifted: (sx, sy) => polygonShape(gate, sample, flip, points.map(([x, y]) => [x + sx, y + sy] as Vertex)),
    edges: (image, reach, onMove) => {
      const refined = refineVertices(image, points, reach, onMove && ((at, f1) => onMove(polygonShape(gate, sample, flip, at), f1)));
      return { shape: polygonShape(gate, sample, flip, refined.vertices), moved: refined.moved };
    },
    cut: (a, b, c) => {
      if (points.every(([px, py]) => a * px + b * py <= c + ON_THE_LINE)) return null;
      const left = cutPolygon(points, a, b, c);
      return left.length >= 3 && isSimplePolygon(left) ? polygonShape(gate, sample, flip, left) : null;
    },
    honed: (support, margin, free, kept) => {
      let area = 0;
      for (let k = 0; k < points.length; k++) { const p = points[k], q = points[(k + 1) % points.length]; area += p[0] * q[1] - q[0] * p[1]; }
      const turns = points.map((q, k) => {
        const p = points[(k + points.length - 1) % points.length], r = points[(k + 1) % points.length];
        return ((q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0])) * area;
      });
      const lines: [number, number, number][] = [];
      if (turns.every((turn) => turn >= -1e-12 * Math.abs(area))) {
        for (let k = 0; k < points.length; k++) {
          const p = points[k], q = points[(k + 1) % points.length], length = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (!(length > 0)) continue;
          // The normal that points out of the polygon.
          const a = (Math.sign(area) * (q[1] - p[1])) / length, b = (-Math.sign(area) * (q[0] - p[0])) / length;
          if ((!free[0] && Math.abs(a) > 1e-9) || (!free[1] && Math.abs(b) > 1e-9)) continue;
          if (kept(a, b)) continue;
          const to = support(a, b) + margin(a, b);
          if (to < a * p[0] + b * p[1] - ON_THE_LINE) lines.push([a, b, to]);
        }
      } else {
        for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (!free[a !== 0 ? 0 : 1] || kept(a, b)) continue;
          const to = support(a, b) + margin(a, b);
          if (points.some(([px, py]) => a * px + b * py > to + ON_THE_LINE)) lines.push([a, b, to]);
        }
      }
      if (!lines.length) return null;
      let left: Vertex[] = points;
      for (const [a, b, c] of lines) left = cutPolygon(left, a, b, c);
      return left.length >= 3 && isSimplePolygon(left) ? polygonShape(gate, sample, flip, left) : null;
    },
    onAxes: (along, at) => {
      let now: Vertex[] | null = points;
      for (const axis of [0, 1] as const) if (along[axis] && now) now = alongAxis(now, axis, at);
      if (!now || now.length < 3 || !isSimplePolygon(now) || sameOutline(now, points)) return null;
      return polygonShape(gate, sample, flip, now);
    },
    tidied: (within) => {
      const fewer = tidyPolygon(points, within);
      return fewer.length < points.length && isSimplePolygon(fewer) ? polygonShape(gate, sample, flip, fewer) : polygonShape(gate, sample, flip, points);
    },
    gate: () => {
      const vertices = points.map(([px, py]) => {
        const [dx, dy] = flip ? [py, px] : [px, py];
        return [sample.displayToGate(gate, gate.x_channel, dx), sample.displayToGate(gate, gate.y_channel, dy)] as Vertex;
      });
      // The shape is the gate's outline; a raw polygon's slab is rebuilt under where it now lies.
      return vertices.every((v) => Number.isFinite(v[0]) && Number.isFinite(v[1])) ? { ...gate, vertices: polygonWithSlab(sample, gate, vertices) } : null;
    },
  };
}

/** Sides as [x low, x high, y low, y high] in plane order; `open[k]` marks a side with no bound, which keeps `kept[k]`. */
function rectangleShape(gate: PolyRectGate, sample: RefineSample, flip: boolean, sides: number[], open: boolean[], kept: number[], far: [number, number, number, number]): Shape {
  const at = (k: number) => (open[k] ? far[k] : sides[k]);
  const outline = (): Vertex[] => [[at(0), at(2)], [at(1), at(2)], [at(1), at(3)], [at(0), at(3)]];
  const next = (moved: number[]) => rectangleShape(gate, sample, flip, moved, open, kept, far);
  return {
    outline,
    shifted: (sx, sy) => next([sides[0] + sx, sides[1] + sx, sides[2] + sy, sides[3] + sy]),
    edges: (image, reach, onMove) => {
      const scratch: number[] = [];
      const now = sides.slice();
      const shape = () => next(now.slice()).outline();
      let best = polygonF1(image, shape(), 0, 0, scratch);
      const movedAt = new Set<number>();
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < 4; k++) {
          const axis = k < 2 ? 0 : 1, cell = axis === 0 ? image.cellX : image.cellY;
          if (open[k] || !reach[axis]) continue;
          const from = now[k];
          let to = from;
          for (let step = -reach[axis]; step <= reach[axis]; step++) {
            if (step === 0) continue;
            now[k] = from + step * cell;
            if (!(now[axis * 2] < now[axis * 2 + 1])) continue;
            const score = polygonF1(image, shape(), 0, 0, scratch);
            if (score > best + 1e-9) { best = score; to = now[k]; }
          }
          now[k] = to;
          if (to !== from) { movedAt.add(k); onMove?.(next(now.slice()), best); }
        }
      }
      return { shape: next(now), moved: movedAt.size };
    },
    cut: (a, b, c) => {
      // A rectangle is cut by a line along an axis only: the side facing the line moves to it, and a side with no bound gets one.
      if ((a !== 0) === (b !== 0)) return null;
      const axis = a !== 0 ? 0 : 1, normal = axis === 0 ? a : b, bound = c / normal, k = axis * 2 + (normal > 0 ? 1 : 0);
      if (!open[k] && (normal > 0 ? sides[k] <= bound + ON_THE_LINE : sides[k] >= bound - ON_THE_LINE)) return null;
      const moved = sides.slice(), openNow = open.slice();
      moved[k] = bound; openNow[k] = false;
      const lo = openNow[axis * 2] ? -Infinity : moved[axis * 2], hi = openNow[axis * 2 + 1] ? Infinity : moved[axis * 2 + 1];
      return lo < hi ? rectangleShape(gate, sample, flip, moved, openNow, kept, far) : null;
    },
    honed: (support, margin, free, kept) => {
      // Sides in plane order: x low, x high, y low, y high.
      const moved = sides.map((v, k) => {
        const axis = k < 2 ? 0 : 1, sign = k % 2 === 0 ? -1 : 1;
        if (open[k] || !free[axis]) return v;
        const a = axis === 0 ? sign : 0, b = axis === 1 ? sign : 0;
        if (kept(a, b)) return v;
        const to = sign * (support(a, b) + margin(a, b));
        return sign < 0 ? Math.max(v, to) : Math.min(v, to);
      });
      if (moved.every((v, k) => Math.abs(v - sides[k]) <= ON_THE_LINE)) return null;
      for (const axis of [0, 1]) if (!open[axis * 2] && !open[axis * 2 + 1] && !(moved[axis * 2] < moved[axis * 2 + 1])) return null;
      return next(moved);
    },
    onAxes: (along, at) => {
      // The low side on each axis named: x low is side 0, y low side 2. A side with no bound stays open.
      const moved = sides.slice();
      for (const axis of [0, 1] as const) if (along[axis] && !open[axis * 2]) moved[axis * 2] = at;
      if (moved.every((v, k) => Math.abs(v - sides[k]) <= ON_THE_LINE)) return null;
      for (const axis of [0, 1]) if (!open[axis * 2] && !open[axis * 2 + 1] && !(moved[axis * 2] < moved[axis * 2 + 1])) return null;
      return next(moved);
    },
    tidied: () => next(sides),
    gate: () => {
      // Each side back to the gate's own units and axes; a side with no bound keeps the value it had.
      const own = (k: number) => {
        if (open[k]) return kept[k];
        const channel = (k < 2) !== flip ? gate.x_channel : gate.y_channel;
        return sample.displayToGate(gate, channel, sides[k]);
      };
      const [xLo, xHi, yLo, yHi] = flip ? [own(2), own(3), own(0), own(1)] : [own(0), own(1), own(2), own(3)];
      if (![xLo, xHi, yLo, yHi].every((v) => !Number.isNaN(v))) return null;
      return { ...gate, vertices: [[xLo, yLo], [xHi, yHi]] };
    },
  };
}

/** The gate as a shape on its plane, or null for a gate the search does not move. */
function shapeOf(gate: Gate, sample: RefineSample, flip: boolean, frame: Pick<CountImage, "x0" | "y0" | "cellX" | "cellY" | "nx" | "ny">): Shape | null {
  if (gate.gate_type === "polygon") {
    // A raw polygon's slab is not part of its shape (gatePayload.ts, polygonWithSlab).
    const outline = polygonSlabParts(gate.vertices).outline;
    if (outline.length < 3) return null;
    const points = outline.map(([x, y]) => {
      const dx = sample.gateToDisplay(gate, gate.x_channel, x), dy = sample.gateToDisplay(gate, gate.y_channel, y);
      return (flip ? [dy, dx] : [dx, dy]) as Vertex;
    });
    return points.every((v) => Number.isFinite(v[0]) && Number.isFinite(v[1])) ? polygonShape(gate, sample, flip, points) : null;
  }
  if (gate.gate_type === "rectangle") {
    if (gate.vertices.length < 2) return null;
    let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
    for (const [x, y] of gate.vertices) { if (x < xLo) xLo = x; if (x > xHi) xHi = x; if (y < yLo) yLo = y; if (y > yHi) yHi = y; }
    const ownSides = [xLo, xHi, yLo, yHi];
    const ownOpen = ownSides.map((v) => isUnbounded(v));
    const shown = ownSides.map((v, k) => (ownOpen[k] ? 0 : sample.gateToDisplay(gate, k < 2 ? gate.x_channel : gate.y_channel, v)));
    if (!shown.every((v) => Number.isFinite(v))) return null;
    const order = flip ? [2, 3, 0, 1] : [0, 1, 2, 3];
    const width = frame.nx * frame.cellX, height = frame.ny * frame.cellY;
    // A side with no bound is drawn well beyond the events, further than any gate is moved.
    const far: [number, number, number, number] = [frame.x0 - 2 * width, frame.x0 + 3 * width, frame.y0 - 2 * height, frame.y0 + 3 * height];
    return rectangleShape(gate, sample, flip, order.map((k) => shown[k]), order.map((k) => ownOpen[k]), order.map((k) => ownSides[k]), far);
  }
  return null;
}

/** The gate's outline on its plane in display units (a rectangle's side with no bound far beyond the events); empty for a gate the search does not move. */
export function gateOutline(gate: Gate, sample: RefineSample, flip: boolean, frame: Pick<CountImage, "x0" | "y0" | "cellX" | "cellY" | "nx" | "ny">): Vertex[] {
  return shapeOf(gate, sample, flip, frame)?.outline() ?? [];
}

/** A stage's scores, counted on the events: the parent's inside `mask`, and of those the wanted. */
function tracePoint(stage: TraceStage, mask: Uint8Array, parent: Uint8Array, wanted: Uint8Array, wantedEvents: number, outline: Vertex[], searched?: number): TracePoint {
  let inside = 0, own = 0;
  for (let i = 0; i < parent.length; i++) if (parent[i] && mask[i]) { inside++; own += wanted[i]; }
  return {
    stage, inside, own,
    f1: inside + wantedEvents > 0 ? (2 * own) / (inside + wantedEvents) : 0,
    purity: inside > 0 ? own / inside : 0,
    capture: wantedEvents > 0 ? own / wantedEvents : 0,
    ...(searched !== undefined ? { searched } : {}),
    taken: true,
    outline: outline.map(([x, y]) => [x, y] as Vertex),
  };
}

export type GateProposal =
  | { status: "moved"; gate: PolyRectGate; shift: [number, number]; vertexMoves: number; outline: { before: Vertex[]; after: Vertex[] }; steps: RefinedGate["steps"] }
  | { status: "kept"; reason: RefineKeptReason; outline: Vertex[] };

/**
 * A gate proposed where it best holds the `wanted` events of the parent, on the plane's image of
 * them. The image is searched; the events decide: a gate made from an outline is scored on the
 * events it holds, and nothing is proposed that holds the wanted events worse than the gate as it
 * is. `flip` says the gate's x channel is the plane's y; `moves` which plane axes it may move along.
 */
export function proposeGate(
  gate: Gate,
  sample: RefineSample,
  parent: Uint8Array,
  wanted: Uint8Array,
  wantedEvents: number,
  image: CountImage,
  flip: boolean,
  moves: [boolean, boolean],
  o: RefineSettings,
  maskOf: (gate: Gate) => Uint8Array = (gate) => getGateMask(gate, sample.gatingDataFor(gate)),
  trace?: TracePoint[],
  onVertices?: () => void,
): GateProposal {
  const start = shapeOf(gate, sample, flip, image);
  if (!start) return { status: "kept", reason: "not-refinable", outline: [] };
  const outline = start.outline();
  const n = parent.length;
  const scoreOf = (candidate: Gate | null): number => {
    if (!candidate) return -1;
    const mask = maskOf(candidate);
    let inside = 0, both = 0;
    for (let i = 0; i < n; i++) if (parent[i] && mask[i]) { inside++; both += wanted[i]; }
    return inside + wantedEvents > 0 ? (2 * both) / (inside + wantedEvents) : 0;
  };
  // The score trace (display only): each stage scored on the events, read beside the search, never in it.
  const point = (stage: TraceStage, candidate: Gate | null, at: Vertex[], searched?: number): void => {
    if (!trace || !candidate) return;
    trace.push(tracePoint(stage, maskOf(candidate), parent, wanted, wantedEvents, at, searched));
  };
  const asItIs = scoreOf(gate);
  point("written", gate, outline);
  const reach: [number, number] = [moves[0] ? Math.round(o.reach * image.nx) : 0, moves[1] ? Math.round(o.reach * image.ny) : 0];
  const placed = bestTranslation(image, outline, reach);
  let shift: [number, number] = [placed.shift[0], placed.shift[1]];
  let shape = start.shifted(shift[0], shift[1]);
  let next = shape.gate();
  let score = scoreOf(next);
  point("coarse", next, shape.outline(), placed.f1);
  // Events piled on one value beside an edge are counted by the image with their cell. Where the
  // events disagree with the image, the place is settled among its neighbours by the events.
  if (placed.f1 - score > 0.005) {
    for (const ix of moves[0] ? [-1, 0, 1] : [0]) for (const iy of moves[1] ? [-1, 0, 1] : [0]) {
      if (ix === 0 && iy === 0) continue;
      const sx = placed.shift[0] + ix * image.cellX, sy = placed.shift[1] + iy * image.cellY;
      const tried = start.shifted(sx, sy), candidate = tried.gate(), its = scoreOf(candidate);
      if (its > score + 1e-9) { score = its; shift = [sx, sy]; shape = tried; next = candidate; }
    }
  }
  const placedAt = shape.outline();
  point("fine", next, placedAt, score);
  let vertexMoves = 0;
  if (o.edges) {
    const edgeReach: [number, number] = [moves[0] ? Math.max(1, Math.round(o.edgeReach * image.nx)) : 0, moves[1] ? Math.max(1, Math.round(o.edgeReach * image.ny)) : 0];
    const from = trace?.length ?? 0;
    onVertices?.();
    const refined = shape.edges(image, edgeReach, trace ? (moved, f1) => point("vertex", moved.gate(), moved.outline(), f1) : undefined);
    const candidate = refined.moved ? refined.shape.gate() : null, its = scoreOf(candidate);
    if (its > score + 1e-9) { score = its; shape = refined.shape; next = candidate; vertexMoves = refined.moved; }
    else if (trace) for (let k = from; k < trace.length; k++) trace[k].taken = false;
  }
  if (!next) return { status: "kept", reason: "no-extent", outline };
  if ((shift[0] === 0 && shift[1] === 0 && vertexMoves === 0) || score < asItIs + o.gain) return { status: "kept", reason: "in-place", outline };
  const steps: RefinedGate["steps"] = [];
  if (shift[0] !== 0 || shift[1] !== 0) steps.push({ step: "moved", outline: placedAt });
  if (vertexMoves) steps.push({ step: "edges", outline: shape.outline() });
  return { status: "moved", gate: next, shift, vertexMoves, outline: { before: outline, after: shape.outline() }, steps };
}

/**
 * The line a gate is cut back to, to keep it off a gate that is not moved (`fixed`, its outline):
 * a·x + b·y = c with (a, b) a unit vector towards the fixed gate and c the fixed gate's nearest
 * extent along it, so the whole of the fixed gate lies on the far side, and `short` the gap left
 * before it. Of the directions tried (the fixed gate's edges' normals, and the axes the gate may
 * move along, only those for a rectangle), the one that leaves the gate the most of its own
 * events (`mine`) beyond the gap, then the widest room. Null when no direction is allowed.
 */
function lineOffGate(
  x: ArrayLike<number>, y: ArrayLike<number>, mine: Uint32Array, fixed: readonly Vertex[],
  along: [boolean, boolean], straight: boolean, frame: Pick<CountImage, "cellX" | "cellY">,
): { a: number; b: number; c: number; short: number } | null {
  if (fixed.length < 3 || mine.length === 0) return null;
  let mx = 0, my = 0;
  for (let j = 0; j < mine.length; j++) { mx += x[mine[j]]; my += y[mine[j]]; }
  mx /= mine.length; my /= mine.length;
  const candidates: [number, number][] = [];
  if (along[0]) candidates.push([1, 0], [-1, 0]);
  if (along[1]) candidates.push([0, 1], [0, -1]);
  if (!straight && along[0] && along[1]) for (let k = 0; k < fixed.length; k++) {
    const [ax, ay] = fixed[k], [bx, by] = fixed[(k + 1) % fixed.length];
    const length = Math.hypot(bx - ax, by - ay);
    if (length > 0) candidates.push([(by - ay) / length, -(bx - ax) / length], [-(by - ay) / length, (bx - ax) / length]);
  }
  let best: { a: number; b: number; c: number; short: number; lost: number; room: number } | null = null;
  for (const [a, b] of candidates) {
    let c = Infinity;
    for (const [vx, vy] of fixed) c = Math.min(c, a * vx + b * vy);
    // Towards the fixed gate: the gate's events lie, on the whole, before it.
    if (!(a * mx + b * my < c)) continue;
    const cell = Math.abs(a) * frame.cellX + Math.abs(b) * frame.cellY;
    let most = -Infinity;
    for (let j = 0; j < mine.length; j++) { const v = a * x[mine[j]] + b * y[mine[j]]; if (v < c && v > most) most = v; }
    const room = Number.isFinite(most) ? c - most : 0;
    const short = Math.min(REFINE_SHORT_CELLS[1] * cell, Math.max(REFINE_SHORT_CELLS[0] * cell, room / 4));
    let lost = 0;
    for (let j = 0; j < mine.length; j++) if (a * x[mine[j]] + b * y[mine[j]] > c - short) lost++;
    if (!best || lost < best.lost || (lost === best.lost && room > best.room)) best = { a, b, c, short, lost, room };
  }
  return best && { a: best.a, b: best.b, c: best.c, short: best.short };
}

/** A row for a gate left as it is. */
export function keptRow(gateId: string, gate: Gate, reason: RefineKeptReason, outline: Vertex[] = []): RefinedGate {
  return { gateId, gate, status: "kept", reason, shift: [0, 0], vertexMoves: 0, honed: false, cuts: 0, before: 0, after: 0, wanted: 0, own: 0, lowSeparation: 0, overlap: 0, outline: { before: outline, after: outline }, steps: [] };
}

/**
 * The chosen gates of a barcoding scheme, each proposed where it best holds the events of the
 * samples that use it. `parent` is the mask of the scheme's parent population on `sample`.
 * Gates not chosen are left as they are and are read only to report overlap.
 */
export function refineBarcodeGates(
  tree: RefineTree,
  sample: RefineSample,
  parent: Uint8Array,
  scheme: RefineScheme,
  gateIds: readonly string[],
  options: RefineOptions = {},
): RefineResult {
  const o = { ...REFINE_DEFAULTS, ...options };
  const n = parent.length;
  let parentEvents = 0;
  for (let i = 0; i < n; i++) parentEvents += parent[i];
  const tell = (step: RefineProgressStep, planeIndex: number) => o.progress?.({ step, plane: planeIndex < 0 ? null : { x: scheme.planes[planeIndex].x, y: scheme.planes[planeIndex].y }, planeIndex, planes: scheme.planes.length });
  tell("assignment", -1);
  const assignment = assignByScheme(sample, parent, scheme);
  let assigned = 0;
  for (let i = 0; i < n; i++) if (parent[i] && assignment.separation[i] >= o.separation) assigned++;
  const chosen = new Set(gateIds);
  /** Per sample of the scheme: 1 where it uses the gate. */
  const users = (gateId: string): Uint8Array => Uint8Array.from(scheme.samples, (s) => (s.gateIds.includes(gateId) ? 1 : 0));

  // Each gate's events read once: a gate as it is is scored when proposed and counted at the end.
  const maskCache = new WeakMap<Gate, Uint8Array>();
  const maskOf = (gate: Gate): Uint8Array => {
    let mask = maskCache.get(gate);
    if (!mask) { mask = getGateMask(gate, sample.gatingDataFor(gate)); maskCache.set(gate, mask); }
    return mask;
  };
  const proposed: Record<string, Gate> = {};
  const gates: RefinedGate[] = [];
  const planes: RefinedPlane[] = [];
  const wantedOf = new Map<string, number>();
  /** The events of the samples that use a gate, and how many. */
  const wantedEventsOf = (gateId: string): { mask: Uint8Array; events: number } => {
    const mine = users(gateId);
    const mask = new Uint8Array(n);
    let events = 0;
    for (let i = 0; i < n; i++) if (parent[i] && assignment.separation[i] >= o.separation && mine[assignment.sample[i]] === 1) { mask[i] = 1; events++; }
    return { mask, events };
  };

  for (const [planeIndex, plane] of scheme.planes.entries()) {
    tell("placement", planeIndex);
    const xi = sample.index(plane.x), yi = sample.index(plane.y);
    const x = xi === undefined ? null : sample.displayColumn(xi), y = yi === undefined ? null : sample.displayColumn(yi);
    const frame = x && y ? planeFrame(x, y, parent, o.cells) : null;
    let counts: Float32Array | null = null;
    const own = new Map<string, Uint8Array>();

    for (const gateId of plane.gateIds) {
      if (!chosen.has(gateId)) continue;
      const gate = tree.gates[gateId];
      const kept = (reason: RefineKeptReason, outline: Vertex[] = []): void => {
        proposed[gateId] = gate;
        gates.push(keptRow(gateId, gate, reason, outline));
      };
      if (!gate || (gate.gate_type !== "polygon" && gate.gate_type !== "rectangle")) { kept("not-refinable"); continue; }
      const state = scheme.states[gateId];
      if (!state) { kept("not-in-scheme"); continue; }
      if (!x || !y || !frame) { kept("no-extent"); continue; }
      const flip = gate.x_channel !== plane.x;
      const outline = shapeOf(gate, sample, flip, frame)?.outline() ?? [];
      if (Object.keys(state).some((c) => assignment.flat.includes(c))) { kept("one-mode", outline); continue; }

      const { mask: wanted, events: wantedEvents } = wantedEventsOf(gateId);
      own.set(gateId, wanted);
      wantedOf.set(gateId, wantedEvents);
      if (wantedEvents < REFINE_MIN_EVENTS) { kept("few-events", outline); continue; }

      const image = countImage(x, y, parent, wanted, frame);
      if (!counts) counts = cellCounts(image);
      // A channel the gate has no state for is only drawn against: the gate does not move along it.
      const trace: TracePoint[] | undefined = o.trace ? [] : undefined;
      const proposal = proposeGate(gate, sample, parent, wanted, wantedEvents, image, flip, [plane.x in state, plane.y in state], o, maskOf, trace, o.progress ? () => tell("vertices", planeIndex) : undefined);
      if (proposal.status === "kept") {
        kept(proposal.reason, proposal.outline);
        if (trace) gates[gates.length - 1].trace = trace;
        continue;
      }
      proposed[gateId] = proposal.gate;
      gates.push({ gateId, gate: proposal.gate, status: "moved", shift: proposal.shift, vertexMoves: proposal.vertexMoves, honed: false, cuts: 0, before: 0, after: 0, wanted: wantedEvents, own: 0, lowSeparation: 0, overlap: 0, outline: proposal.outline, steps: proposal.steps, ...(trace ? { trace } : {}) });
    }

    // Each gate is placed by itself and keeps the template's reach, which goes well beyond the
    // events (below zero among them) and can come to lie over another gate of the plane. So each
    // edge of a chosen gate is moved inwards to a margin beyond the gate's own events (the margin
    // is set by `hone`), which keeps the template's edges, a cut corner among them, and every
    // event the gate should hold; then, for every two gates of the plane, a line is set between the events
    // of the two and each chosen gate is cut back to its side of it, short of the line by a share
    // of the room between the two sets, so a gap is left. Last, the edge of a gate that holds the
    // negative side of a barcode channel, the edge along that channel's axis, is set straight along
    // the axis `belowZero` below zero (David, 2026-12-15); honing never moves that edge, and a cut
    // only shortens it. A gate not chosen is left as it is.
    if (x && y && frame) {
      const usable = (gateId: string): boolean => {
        const gate = tree.gates[gateId], state = scheme.states[gateId];
        return !!gate && !!state && (gate.gate_type === "polygon" || gate.gate_type === "rectangle") && !Object.keys(state).some((c) => assignment.flat.includes(c));
      };
      const rowOf = (gateId: string) => gates.find((g) => g.gateId === gateId);
      const free = (gateId: string): boolean => {
        const row = rowOf(gateId);
        return !!row && (row.status === "moved" || row.reason === "in-place");
      };
      const shapes = new Map<string, Shape | null>();
      const shapeNow = (gateId: string): Shape | null => {
        if (!shapes.has(gateId)) {
          const gate = proposed[gateId] ?? tree.gates[gateId];
          shapes.set(gateId, shapeOf(gate, sample, gate.x_channel !== plane.x, frame));
        }
        return shapes.get(gateId) ?? null;
      };
      const eventsOf = (gateId: string): Uint8Array => {
        let mask = own.get(gateId);
        if (!mask) { mask = wantedEventsOf(gateId).mask; own.set(gateId, mask); }
        return mask;
      };
      /** The indices of a gate's own events, in file order. */
      const indices = new Map<string, Uint32Array>();
      const ownIndices = (gateId: string): Uint32Array => {
        let list = indices.get(gateId);
        if (!list) {
          const mask = eventsOf(gateId);
          let count = 0;
          for (let i = 0; i < n; i++) count += mask[i];
          list = new Uint32Array(count);
          for (let i = 0, j = 0; i < n; i++) if (mask[i]) list[j++] = i;
          indices.set(gateId, list);
        }
        return list;
      };
      /** The stage the steps below are at, for the score trace. */
      let stage: TraceStage = "honed";
      /** Take a smaller shape for a gate; false when there is none to take. */
      const take = (gateId: string, left: Shape | null | undefined): boolean => {
        const tidy = left?.tidied(0.25 * Math.min(frame.cellX, frame.cellY)), gate = tidy?.gate();
        if (!tidy || !gate) return false;
        const row = rowOf(gateId)!;
        shapes.set(gateId, tidy);
        proposed[gateId] = gate;
        row.gate = gate;
        row.status = "moved";
        delete row.reason;
        row.outline = { before: row.outline.before, after: tidy.outline() };
        if (o.trace) (row.trace ??= []).push(tracePoint(stage, maskOf(gate), parent, eventsOf(gateId), wantedOf.get(gateId) ?? 0, row.outline.after));
        return true;
      };
      const ids = plane.gateIds.filter(usable);
      /** The axes a gate lies along: those of the barcode channels it holds the negative side of. */
      const axesOf = (gateId: string): [boolean, boolean] => {
        const state = scheme.states[gateId];
        return [state[plane.x] === false, state[plane.y] === false];
      };
      /** An edge along an axis the gate lies along, by its outward normal. */
      const onItsAxis = (gateId: string) => {
        const [onX, onY] = axesOf(gateId);
        return (a: number, b: number) => (onX && a < -FACING) || (onY && b < -FACING);
      };
      /** The line and gap each two gates of the plane were cut back to. */
      const cutsMade: { first: string; second: string; a: number; b: number; c: number; short: number }[] = [];
      const cells = REFINE_HONE_CELLS[0] + Math.min(1, o.hone) * (REFINE_HONE_CELLS[1] - REFINE_HONE_CELLS[0]);
      const margin = (a: number, b: number) => cells * (Math.abs(a) * frame.cellX + Math.abs(b) * frame.cellY);
      const hone = (): void => {
        for (const gateId of ids) {
          if (!free(gateId)) continue;
          const mine = ownIndices(gateId), state = scheme.states[gateId];
          const support = (a: number, b: number): number => {
            let most = -Infinity;
            for (let j = 0; j < mine.length; j++) { const i = mine[j]; const v = a * x[i] + b * y[i]; if (v > most) most = v; }
            return most;
          };
          if (!take(gateId, shapeNow(gateId)?.honed(support, margin, [plane.x in state, plane.y in state], onItsAxis(gateId)))) continue;
          const row = rowOf(gateId)!;
          if (!row.honed) row.steps.push({ step: "honed", outline: row.outline.after });
          row.honed = true;
        }
      };
      tell("honing", planeIndex);
      if (o.hone > 0) hone();
      tell("apart", planeIndex);
      stage = "apart";
      if (o.apart) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const first = ids[i], second = ids[j];
        if (!free(first) && !free(second)) continue;
        if (!shapeNow(first) || !shapeNow(second)) continue;
        const states = [scheme.states[first], scheme.states[second]];
        const along: [boolean, boolean] = [states.every((st) => plane.x in st), states.every((st) => plane.y in st)];
        const straight = tree.gates[first].gate_type === "rectangle" || tree.gates[second].gate_type === "rectangle";
        const line = dividingLine(x, y, eventsOf(first), eventsOf(second), along, straight);
        if (!line) continue;
        // Short of the line by a quarter of the room between the two sets, within limits; the least where the sets run into each other.
        const cell = Math.abs(line.a) * frame.cellX + Math.abs(line.b) * frame.cellY;
        const short = Math.max(o.gap / 2, line.wrong > 0 ? REFINE_SHORT_CELLS[0] * cell : Math.min(REFINE_SHORT_CELLS[1] * cell, Math.max(REFINE_SHORT_CELLS[0] * cell, line.gap / 4)));
        cutsMade.push({ first, second, a: line.a, b: line.b, c: line.c, short });
        if (free(first) && take(first, shapeNow(first)!.cut(line.a, line.b, line.c - short))) rowOf(first)!.cuts++;
        if (free(second) && take(second, shapeNow(second)!.cut(-line.a, -line.b, -(line.c + short)))) rowOf(second)!.cuts++;
      }
      // A gate of the plane no sample uses has no events of its own to divide from and is never
      // moved, but it is a gate like the others: each refined gate is cut back from it as from a
      // neighbour, to its side of the line that divides its events from the unused gate's outline
      // (David, 2026-12-16: with no sample using the double positive state, the gates beside it were
      // stretched over it). The line is kept, so a gate carried on to an axis below is cut again.
      if (o.apart) for (const fixedId of plane.unused) {
        const fixedShape = shapeNow(fixedId);
        if (!fixedShape) continue;
        const fixed = fixedShape.outline();
        for (const gateId of ids) {
          if (!free(gateId)) continue;
          const shape = shapeNow(gateId);
          if (!shape) continue;
          const state = scheme.states[gateId];
          const line = lineOffGate(x, y, ownIndices(gateId), fixed, [plane.x in state, plane.y in state], tree.gates[gateId].gate_type === "rectangle", frame);
          if (!line) continue;
          // The unused gate is not cut: the whole of the gap is on the refined gate's side.
          const short = Math.max(line.short, o.gap);
          cutsMade.push({ first: gateId, second: fixedId, ...line, short });
          if (take(gateId, shape.cut(line.a, line.b, line.c - short))) rowOf(gateId)!.cuts++;
        }
      }
      // An edge a cut has made is drawn in to the gate's events like any other, so a second run changes nothing.
      stage = "honed";
      if (o.hone > 0 && o.apart) hone();
      stage = "axes";
      tell("axes", planeIndex);
      for (const gateId of ids) {
        const row = rowOf(gateId);
        if (row?.cuts) row.steps.push({ step: "apart", outline: row.outline.after });
      }
      for (const gateId of ids) {
        const along = axesOf(gateId);
        if (!free(gateId) || (!along[0] && !along[1])) continue;
        if (take(gateId, shapeNow(gateId)?.onAxes(along, -o.belowZero))) rowOf(gateId)!.steps.push({ step: "axes", outline: rowOf(gateId)!.outline.after });
      }
      // An edge carried on to the axis can reach over a neighbour: the two are cut back to the line between them again.
      stage = "recut";
      for (const cut of cutsMade) {
        const one = shapeNow(cut.first), other = shapeNow(cut.second);
        if (!one || !other || !outlinesOverlap(one.outline(), other.outline())) continue;
        for (const [gateId, cutAgain] of [[cut.first, one.cut(cut.a, cut.b, cut.c - cut.short)], [cut.second, other.cut(-cut.a, -cut.b, -(cut.c + cut.short))]] as const) {
          if (!free(gateId) || !take(gateId, cutAgain)) continue;
          const row = rowOf(gateId)!;
          if (row.steps.length) row.steps[row.steps.length - 1] = { step: row.steps[row.steps.length - 1].step, outline: row.outline.after };
        }
      }
      // Last, whatever the steps above left: no gate the fit moves overlaps another gate of its
      // plane. A pair no line divides (a gate with no events of its own) was never cut above; a
      // gate still over another is cut back off its outline as off a gate that is not moved.
      if (o.apart) {
        const others = [...plane.gateIds, ...plane.unused];
        for (const gateId of ids) {
          if (!free(gateId)) continue;
          for (const otherId of others) {
            const mine = shapeNow(gateId), other = otherId === gateId ? null : shapeNow(otherId);
            if (!mine || !other || !outlinesOverlap(mine.outline(), other.outline())) continue;
            const state = scheme.states[gateId];
            const line = lineOffGate(x, y, ownIndices(gateId), other.outline(), [plane.x in state, plane.y in state], tree.gates[gateId].gate_type === "rectangle", frame);
            if (!line || !take(gateId, mine.cut(line.a, line.b, line.c - line.short))) continue;
            const row = rowOf(gateId)!;
            row.cuts++;
            const last = row.steps[row.steps.length - 1];
            if (last?.step === "apart") last.outline = row.outline.after;
            else row.steps.push({ step: "apart", outline: row.outline.after });
          }
        }
      }
    }

    for (const gateId of plane.unused) {
      const gate = tree.gates[gateId];
      const outline = gate && frame ? shapeOf(gate, sample, gate.x_channel !== plane.x, frame)?.outline() ?? [] : [];
      if (gate) gates.push(keptRow(gateId, gate, "unused", outline));
    }

    planes.push({
      x: plane.x,
      y: plane.y,
      gateIds: plane.gateIds.slice(),
      unused: plane.unused.slice(),
      image: frame && counts ? { x0: frame.x0, y0: frame.y0, cellX: frame.cellX, cellY: frame.cellY, nx: frame.nx, ny: frame.ny, counts } : null,
    });
  }

  // What each proposed gate holds, read from the events themselves.
  const masks = new Map<string, Uint8Array>();
  const holding = (gateId: string): Uint8Array => {
    let m = masks.get(gateId);
    if (!m) { m = maskOf(proposed[gateId] ?? tree.gates[gateId]); masks.set(gateId, m); }
    return m;
  };
  for (const row of gates) {
    if (row.reason === "not-refinable" || row.reason === "not-in-scheme" || row.reason === "unused") continue;
    const mine = users(row.gateId);
    row.wanted = wantedOf.get(row.gateId) ?? 0;
    if (o.trace) {
      const was = maskOf(tree.gates[row.gateId]);
      let ownBefore = 0;
      for (let i = 0; i < n; i++) if (parent[i] && was[i] && assignment.separation[i] >= o.separation && mine[assignment.sample[i]] === 1) ownBefore++;
      row.ownBefore = ownBefore;
    }
    const was = maskOf(tree.gates[row.gateId]), now = holding(row.gateId);
    const plane = scheme.planes.find((p) => p.gateIds.includes(row.gateId))!;
    const others = [...plane.gateIds, ...plane.unused].filter((id) => id !== row.gateId).map(holding);
    for (let i = 0; i < n; i++) {
      if (!parent[i]) continue;
      if (was[i]) row.before++;
      if (!now[i]) continue;
      row.after++;
      if (assignment.separation[i] < o.separation) row.lowSeparation++;
      else if (mine[assignment.sample[i]] === 1) row.own++;
      for (const other of others) if (other[i]) { row.overlap++; break; }
    }
  }
  if (!o.trace) return { gates, planes, parentEvents, assigned, modes: assignment.modes };

  // Display only: each event's margin under the parent, and each sample's events as written and as proposed.
  const counts = new Array<number>(SEPARATION_BINS.count).fill(0);
  let below = 0;
  for (let i = 0; i < n; i++) {
    if (!parent[i]) continue;
    const v = assignment.separation[i];
    if (v < o.separation) below++;
    const bin = Math.floor((v - SEPARATION_BINS.from) / SEPARATION_BINS.width);
    counts[Math.min(SEPARATION_BINS.count - 1, Math.max(0, Number.isFinite(bin) ? bin : 0))]++;
  }
  const samples: SampleCapture[] = scheme.samples.map((s) => {
    const was = s.gateIds.map((id) => maskOf(tree.gates[id])), now = s.gateIds.map(holding);
    let before = 0, after = 0;
    for (let i = 0; i < n; i++) {
      if (!parent[i]) continue;
      if (was.every((m) => m[i])) before++;
      if (now.every((m) => m[i])) after++;
    }
    return { populationId: s.populationId, name: s.name, before, after };
  });
  return {
    gates, planes, parentEvents, assigned, modes: assignment.modes,
    diagnostics: { separation: { from: SEPARATION_BINS.from, width: SEPARATION_BINS.width, counts, threshold: o.separation, below, events: parentEvents }, samples },
  };
}

/** The separation histogram's bins: margins from -1 to 2 in rescaled units (1 is a channel's distance between its modes). */
export const SEPARATION_BINS = { from: -1, width: 0.05, count: 60 } as const;
