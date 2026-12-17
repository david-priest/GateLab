// compTransformFixtures.ts — the synthetic data, expected values and engine helpers of the
// compensation and transform invariant harness (David, 2026-12-15: "We need to make sure
// compensation is handled robustly in a manner that never gives unexpected results like
// non-compensated or double-compensated values", and "same goes for the transformation e.g.
// arcsinh 5 of cytof data"). Imported by the src/invariants tests only; nothing in the app imports
// it, and nothing in the engine is changed.
//
// Everything is synthetic and made here. The inputs are the ones the GateLabR robustness session
// tests (its tools/workspace-fixtures.ts), so both harnesses test the same values:
//
// Flow: GateLabR's flow file D1 (mulberry32 seed 101, shift 0, 240 events; FSC-A, SSC-A, FL1-A to
// FL5-A, Time) and its "M1 matrix" over FL1-A to FL4-A, rows as sources. Compensated once is stored
// x inverse(M1); compensated twice and not at all are far from it.
//
// CyTOF: GateLabR's mass cytometry file C1 (seed 11; Time, Event_length, In113Di, Pr141Di,
// Nd142Di, Ir191Di, Ir193Di) and its "N1 NNLS" profile over In113Di, Pr141Di and Nd142Di. The
// expected NNLS solution is found exactly here, by trying every active set of the three metals.
//
// The R host unit matrix (flow, A and B, four events) is the third shared input.
//
// Values are compared within TOLERANCE, relative to max(1, |expected|): the engine computes in
// doubles with its own solver (flow: LU; CyTOF: coordinate descent then QR) and stores float32,
// and the expected values here are computed in doubles and rounded to float32. 1e-6 is about 8
// float32 steps; compensating twice or not at all moves the compensated detectors' values by at
// least 1e-3 relative on these data.

import { writeFcs } from "../engine/fcsExport";
import { Sample } from "../engine/sample";
import { parseFcs } from "../engine/fcs";
import { CompensationManager, type CompensationWorkerLike } from "../engine/compensationManager";
import { validateAndCanonicalizeCompensationMatrix } from "../engine/compensationProfile";
import { createCompensationBaselineProfile, type CompensationProfileRecord } from "../engine/compensationProfileRecord";
import { CYTOF_NNLS_SOLVER_VERSION, DEFAULT_CYTOF_NNLS_SETTINGS } from "../engine/cytofCompensationEngine";
import { getGateMask } from "../engine/gates";
import {
  linkChildToParent,
  newGateRef,
  newPopulation,
  newRootPopulation,
  type Gate,
  type PopulationMap,
  type TransformSpec,
} from "../engine/models";
import type { CompensationWorkerRequest, CompensationWorkerResponse } from "../workers/compensationProtocol";
import { createCompensationWorkerRuntime } from "../workers/compensationWorkerRuntime";
import type { GatingTree } from "../headless/headless";

export const TOLERANCE = 1e-6;

// ── Generator ────────────────────────────────────────────────────────────────────────────────

/** mulberry32, as GateLabR's tools/workspace-fixtures.ts: the events never change between runs. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Row vector times matrix, in doubles: out[c] = sum_r v[r] * m[r][c]. */
function rowTimes(v: readonly number[], m: readonly (readonly number[])[]): number[] {
  return m[0].map((_, c) => v.reduce((sum, x, r) => sum + x * m[r][c], 0));
}

/** Gauss-Jordan inverse with partial pivoting, in doubles. */
export function invert(m: readonly (readonly number[])[]): number[][] {
  const n = m.length;
  const a = m.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const p = a[col][col];
    for (let j = 0; j < 2 * n; j++) a[col][j] /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[col][j];
    }
  }
  return a.map((row) => row.slice(n));
}

/** Columns compensated once with a spillover matrix (sources as rows), in doubles, as float32. */
export function compensateOnce(columns: readonly ArrayLike<number>[], spillover: readonly (readonly number[])[]): Float32Array[] {
  const inv = invert(spillover);
  const n = columns[0].length;
  const out = columns.map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) {
    const v = rowTimes(columns.map((c) => c[i]), inv);
    v.forEach((x, c) => { out[c][i] = x; });
  }
  return out;
}

const f32 = (values: readonly number[]): Float32Array => Float32Array.from(values);

// ── Flow ─────────────────────────────────────────────────────────────────────────────────────

export const N_EVENTS = 240;
export const FLOW_DETECTORS = ["FL1-A", "FL2-A", "FL3-A", "FL4-A"] as const;
export const FLOW_CHANNELS = [
  { name: "FSC-A", desc: "" },
  { name: "SSC-A", desc: "" },
  { name: "FL1-A", desc: "CD3" },
  { name: "FL2-A", desc: "CD4" },
  { name: "FL3-A", desc: "CD8" },
  { name: "FL4-A", desc: "CD8" },
  { name: "FL5-A", desc: "" },
  { name: "Time", desc: "" },
] as const;
/** GateLabR's "M1 matrix": rows are the dye's own detector (source), columns its receivers. */
export const FLOW_SPILLOVER: number[][] = [
  [1, 0.12, 0.02, 0],
  [0.05, 1, 0.15, 0.01],
  [0, 0.08, 1, 0.2],
  [0, 0, 0.1, 1],
];
/** Another matrix over the same detectors, as a FlowJo workspace or a Gating-ML file brings one. */
export const WORKSPACE_SPILLOVER: number[][] = [
  [1, 0.2, 0.04, 0],
  [0.08, 1, 0.25, 0.02],
  [0, 0.12, 1, 0.3],
  [0.01, 0, 0.15, 1],
];

export const spilloverKeyword = (channels: readonly string[], m: readonly (readonly number[])[]): string =>
  [String(channels.length), ...channels, ...m.flat().map(String)].join(",");

/** GateLabR's flowEvents(seed, shift): stored values per FLOW_CHANNELS, rounded to integers. */
export function flowEventsR(seed = 101, shift = 0): number[][] {
  const r = rng(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const fluor = () => (r() < 0.5 ? 300 * normal() : Math.pow(10, 2.6 + 2 * r()));
  const cols: number[][] = FLOW_CHANNELS.map(() => []);
  for (let i = 0; i < N_EVENTS; i++) {
    const cell = r() < 0.75;
    const values = [
      cell ? 40_000 + shift + 150_000 * r() : 3_000 + 20_000 * r(),
      cell ? 30_000 + 130_000 * r() : 2_000 + 15_000 * r(),
      fluor(), fluor(), fluor(), fluor(), fluor(),
      i,
    ];
    values.forEach((v, j) => cols[j].push(Math.round(v)));
  }
  return cols;
}

/** The stored columns of D1 as float32, per FLOW_CHANNELS. */
export const flowStored = (): Float32Array[] => flowEventsR().map((c) => f32(c));
export const FLOW_DETECTOR_INDEX = FLOW_DETECTORS.map((d) => FLOW_CHANNELS.findIndex((c) => c.name === d));
export const flowDetectorColumns = (stored: readonly Float32Array[]): Float32Array[] => FLOW_DETECTOR_INDEX.map((i) => stored[i]);
/** D1's detectors compensated once with M1. */
export const flowCompensated = (matrix: number[][] = FLOW_SPILLOVER): Float32Array[] => compensateOnce(flowDetectorColumns(flowStored()), matrix);
/** D1's stored columns with the detectors replaced by these. */
export function withDetectors(stored: readonly Float32Array[], detectors: readonly Float32Array[]): Float32Array[] {
  const out = stored.map((c) => Float32Array.from(c));
  FLOW_DETECTOR_INDEX.forEach((i, k) => { out[i] = Float32Array.from(detectors[k]); });
  return out;
}

export interface FlowFileOptions {
  /** The matrix written as $SPILLOVER; null writes none. */
  spillover?: number[][] | null;
  keywords?: [string, string][];
  /** Stored values to write in place of D1's (per FLOW_CHANNELS). */
  stored?: readonly ArrayLike<number>[];
  name?: string;
}

export function flowFcsBytes(opts: FlowFileOptions = {}): Uint8Array {
  const columns = opts.stored ?? flowStored();
  const keywords: [string, string][] = [["$FIL", opts.name ?? "D1.fcs"], ["$DATE", "24-NOV-2026"], ["$BTIM", "10:00:00"], ["$ETIM", "10:05:00"], ...(opts.keywords ?? [])];
  const spill = opts.spillover === undefined ? FLOW_SPILLOVER : opts.spillover;
  if (spill) keywords.push(["$SPILLOVER", spilloverKeyword(FLOW_DETECTORS, spill)]);
  return writeFcs(columns, FLOW_CHANNELS.map((c) => ({ ...c, range: 262144 })), { keywords });
}

// ── CyTOF ────────────────────────────────────────────────────────────────────────────────────

export const CYTOF_METALS = ["In113Di", "Pr141Di", "Nd142Di"] as const;
export const CYTOF_CHANNELS = [
  { name: "Time", desc: "" },
  { name: "Event_length", desc: "" },
  { name: "In113Di", desc: "CD3" },
  { name: "Pr141Di", desc: "CD4" },
  { name: "Nd142Di", desc: "" },
  { name: "Ir191Di", desc: "DNA1" },
  { name: "Ir193Di", desc: "DNA1" },
] as const;
/** GateLabR's "N1 NNLS" profile matrix: metals as sources (rows) and receivers (columns). */
export const CYTOF_SPILLOVER: number[][] = [
  [1, 0.02, 0],
  [0, 1, 0.3],
  [0, 0, 1],
];

/** GateLabR's cytofEvents(seed): stored values per CYTOF_CHANNELS, to two decimals. */
export function cytofEventsR(seed = 11): number[][] {
  const r = rng(seed);
  const cols: number[][] = CYTOF_CHANNELS.map(() => []);
  for (let i = 0; i < N_EVENTS; i++) {
    const bright = () => (r() < 0.5 ? r() * 5 : 20 + r() * 400);
    [i * 10, 20 + Math.floor(r() * 40), bright(), bright(), bright(), 100 + r() * 900, 200 + r() * 1800]
      .forEach((v, j) => cols[j].push(Math.round(v * 100) / 100));
  }
  return cols;
}

export const cytofStored = (seed = 11): Float32Array[] => cytofEventsR(seed).map((c) => f32(c));
export const CYTOF_METAL_INDEX = CYTOF_METALS.map((m) => CYTOF_CHANNELS.findIndex((c) => c.name === m));
export const cytofMetalColumns = (stored: readonly Float32Array[]): Float32Array[] => CYTOF_METAL_INDEX.map((i) => stored[i]);

/**
 * Non-negative least squares for one event, exactly: min ||t M - y|| over t >= 0, by solving the
 * least-squares problem on every subset of free variables and keeping the best feasible one (the
 * problem is convex, so that is the solution).
 */
export function nnlsEvent(y: readonly number[], m: readonly (readonly number[])[]): number[] {
  const n = m.length;
  let best: number[] = new Array(n).fill(0);
  let bestRes = y.reduce((s, v) => s + v * v, 0);
  for (let mask = 1; mask < 1 << n; mask++) {
    const free = [...Array(n).keys()].filter((k) => mask & (1 << k));
    // Normal equations over the free rows of M: (A A^T) t = A y, A = M[free].
    const ata = free.map((i) => free.map((j) => m[i].reduce((s, v, c) => s + v * m[j][c], 0)));
    const aty = free.map((i) => m[i].reduce((s, v, c) => s + v * y[c], 0));
    const inv = invert(ata);
    const t = inv.map((row) => row.reduce((s, v, k) => s + v * aty[k], 0));
    if (t.some((v) => v < 0)) continue;
    const full = new Array(n).fill(0);
    free.forEach((k, i) => { full[k] = t[i]; });
    const res = rowTimes(full, m).reduce((s, v, c) => s + (v - y[c]) ** 2, 0);
    if (res < bestRes - 1e-12) { bestRes = res; best = full; }
  }
  return best;
}

/** C1's metals compensated by the N1 NNLS profile, as float32. */
export function cytofCompensated(stored: readonly Float32Array[] = cytofStored(), matrix: number[][] = CYTOF_SPILLOVER): Float32Array[] {
  const metals = cytofMetalColumns(stored);
  const out = metals.map(() => new Float32Array(N_EVENTS));
  for (let i = 0; i < metals[0].length; i++) nnlsEvent(metals.map((c) => c[i]), matrix).forEach((v, c) => { out[c][i] = v; });
  return out;
}

export function withMetals(stored: readonly Float32Array[], metals: readonly Float32Array[]): Float32Array[] {
  const out = stored.map((c) => Float32Array.from(c));
  CYTOF_METAL_INDEX.forEach((i, k) => { out[i] = Float32Array.from(metals[k]); });
  return out;
}

export function cytofFcsBytes(opts: { stored?: readonly ArrayLike<number>[]; keywords?: [string, string][]; channels?: readonly { name: string; desc: string }[]; name?: string } = {}): Uint8Array {
  const columns = opts.stored ?? cytofStored();
  const channels = opts.channels ?? CYTOF_CHANNELS;
  return writeFcs(columns, channels.map((c) => ({ ...c, range: 1024 })), { keywords: [["$FIL", opts.name ?? "C1.fcs"], ...(opts.keywords ?? [])] });
}

// ── The R host unit matrix ───────────────────────────────────────────────────────────────────

export const R_UNIT = {
  channels: ["A", "B"],
  matrix: [[1, 0.1], [0.2, 1]],
  counts: { A: [10, 4, 8, 20], B: [3, 7, 2, 12] },
} as const;

// ── Opening ──────────────────────────────────────────────────────────────────────────────────

export function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

/** A sample opened from FCS bytes, as the app's createEntry makes one. */
export function openBytes(bytes: Uint8Array, opts: ConstructorParameters<typeof Sample>[1] = {}): Sample {
  return new Sample(parseFcs(bufferOf(bytes)), opts);
}

/** The sample's channel key for a $PnN. */
export function keyOf(sample: Sample, pnn: string): string {
  const ch = sample.channels.find((c) => c.pnn === pnn);
  if (!ch) throw new Error(`no channel ${pnn}`);
  return ch.key;
}

/** The values a gate is evaluated on, for each $PnN. */
export function gateColumns(sample: Sample, gate: Gate, pnns: readonly string[]): ArrayLike<number>[] {
  const data = sample.gateAssayData().forGate(gate);
  return pnns.map((pnn) => {
    const col = data.column(keyOf(sample, pnn));
    if (!col) throw new Error(`gate reads no column for ${pnn}`);
    return col;
  });
}

/** The active linear values (Original or the compensated layer) for each $PnN. */
export function linearColumns(sample: Sample, pnns: readonly string[]): ArrayLike<number>[] {
  return pnns.map((pnn) => sample.rawColumnData(sample.index(keyOf(sample, pnn))!));
}

/** Largest difference relative to max(1, |expected|) over every value of every column. */
export function worstRelative(got: readonly ArrayLike<number>[], want: readonly ArrayLike<number>[]): number {
  let worst = 0;
  got.forEach((col, c) => {
    for (let i = 0; i < col.length; i++) {
      const w = want[c][i];
      const d = Math.abs(col[i] - w) / Math.max(1, Math.abs(w));
      worst = Number.isNaN(d) ? Infinity : Math.max(worst, d);
    }
    if (col.length !== want[c].length) worst = Infinity;
  });
  return worst;
}

export const asinhColumn = (values: ArrayLike<number>, cofactor: number): Float32Array => {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = Math.asinh(values[i] / cofactor);
  return out;
};

/** The recorded state of a sample: what it says it is gating on. */
export interface RecordedState {
  activeLayer: "original" | "compensated";
  compensationEnabled: boolean;
  /** "legacy-embedded-fcs" (the file's own or an installed matrix), "profile", or null on Original. */
  layer: string | null;
  /** The matrix's origin ("fcs", "external"), where the sample has a matrix; else null. */
  spilloverOrigin: string | null;
  profileId: string | null;
  /** A CyTOF profile layer's bound cofactor; null otherwise. */
  boundCofactor: number | null;
  instrument: "flow" | "cytof";
  cofactor: number | null;
  hostedAssayId: string | null;
  /** What states the stored values already compensated (Sample.storedCompensation): the keyword, or
   *  "role compensated" for a hosted assay; else null. */
  storedCompensated: string | null;
}

export function stateOf(sample: Sample): RecordedState {
  const meta = sample.activeCompensatedLayerMetadata;
  return {
    activeLayer: sample.activeLayer,
    compensationEnabled: sample.compensationEnabled,
    layer: meta?.runtimeIdentity ?? null,
    spilloverOrigin: sample.spillover ? sample.spilloverOrigin.kind : null,
    profileId: meta?.runtimeIdentity === "profile" ? meta.profileId : null,
    boundCofactor: meta?.transformBinding.kind === "cytof-asinh" ? meta.transformBinding.cofactor : null,
    instrument: sample.instrument,
    cofactor: sample.instrument === "cytof" ? sample.arcsinhCofactor : null,
    hostedAssayId: sample.hostedAssayId,
    storedCompensated: sample.storedCompensation === null
      ? null
      : sample.storedCompensation.kind === "fcs-keyword" ? sample.storedCompensation.keyword : `role ${sample.storedCompensation.role}`,
  };
}

// ── Profiles (the Compensation tab's layers) ─────────────────────────────────────────────────

class RuntimeWorker implements CompensationWorkerLike {
  onmessage: ((event: MessageEvent<CompensationWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private readonly runtime = createCompensationWorkerRuntime({
    emit: (response) => this.onmessage?.({ data: response } as MessageEvent<CompensationWorkerResponse>),
    yieldToEventLoop: () => Promise.resolve(),
    microbatchEvents: 64,
  });
  postMessage(message: CompensationWorkerRequest): void { this.runtime.dispatch(message); }
  terminate(): void {}
}

const ORIGIN = { type: "uploaded", fileName: "matrix.csv", format: "csv", sourceColumnHeader: "channel" } as const;

export async function flowProfile(matrix: number[][] = FLOW_SPILLOVER, profileId = "profile-m1"): Promise<CompensationProfileRecord> {
  const canonical = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: [...FLOW_DETECTORS], receiverChannels: [...FLOW_DETECTORS], matrix,
  }, "flow-spillover");
  if (!canonical.ok) throw new Error("invalid flow matrix");
  return createCompensationBaselineProfile({
    kind: "flow-spillover", method: "matrix-inverse", solverVersion: "flow-lu-v1",
    solverSettings: { singularTolerance: 1e-12, conditionWarningThreshold: 1e8 }, matrix: canonical.value,
  }, { profileId, name: "M1 matrix", createdAt: "2026-12-15T00:00:00.000Z", origin: ORIGIN });
}

export async function cytofProfile(matrix: number[][] = CYTOF_SPILLOVER, profileId = "profile-nnls-1"): Promise<CompensationProfileRecord> {
  const canonical = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: [...CYTOF_METALS], receiverChannels: [...CYTOF_METALS], matrix,
  }, "cytof-spillover");
  if (!canonical.ok) throw new Error("invalid CyTOF matrix");
  return createCompensationBaselineProfile({
    kind: "cytof-spillover", method: "nnls", solverVersion: CYTOF_NNLS_SOLVER_VERSION,
    solverSettings: { ...DEFAULT_CYTOF_NNLS_SETTINGS }, matrix: canonical.value, includedChannels: [...CYTOF_METALS],
  }, { profileId, name: "N1 NNLS", createdAt: "2026-12-15T00:00:00.000Z", origin: ORIGIN });
}

/** A profile applied to samples as the Compensation tab's Apply does, on the worker runtime. */
export async function applyProfile(profile: CompensationProfileRecord, samples: readonly Sample[]) {
  const manager = new CompensationManager({
    workspaceKey: "invariant-harness",
    workerFactory: () => new RuntimeWorker(),
    yieldToEventLoop: () => Promise.resolve(),
  });
  try {
    return await manager.apply({ profile, targets: samples.map((sample) => ({ sample, activeLayer: "compensated" as const })) });
  } finally {
    manager.dispose();
  }
}

// ── Gates and trees ──────────────────────────────────────────────────────────────────────────

export type Rect = { x: [number, number]; y: [number, number] };
export type Bounds = "half-open" | "closed";

/** A rectangle gate: half-open (lo <= v < hi) or closed (lo <= v <= hi) on each axis. */
export function rectGate(id: string, x: string, y: string, r: Rect, space: Pick<Gate, "space" | "transforms"> = { space: "raw" }, bounds: Bounds = "half-open"): Gate {
  const fields = { space: space.space, ...(space.transforms ? { transforms: space.transforms } : {}) };
  return {
    gate_id: id, name: id, gate_type: "rectangle", x_channel: x, y_channel: y,
    vertices: [[r.x[0], r.y[0]], [r.x[1], r.y[0]], [r.x[1], r.y[1]], [r.x[0], r.y[1]]],
    bounds, color: "#377eb8", label_offset: null, ...fields,
  } as Gate;
}

/** Event indices inside a rectangle, from the given axis values. */
export function insideRect(xs: ArrayLike<number>, ys: ArrayLike<number>, r: Rect, bounds: Bounds = "half-open"): number[] {
  const out: number[] = [];
  const below = (v: number, hi: number) => (bounds === "closed" ? v <= hi : v < hi);
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] >= r.x[0] && below(xs[i], r.x[1]) && ys[i] >= r.y[0] && below(ys[i], r.y[1])) out.push(i);
  }
  return out;
}

export function maskIndices(mask: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) out.push(i);
  return out;
}

/** The events the engine counts in a gate on a sample. */
export function counted(sample: Sample, gate: Gate): number[] {
  return maskIndices(getGateMask(gate, sample.gateAssayData().forGate(gate)));
}

/** A tree of one population per gate, each beneath the root. */
export function treeOf(gates: readonly Gate[]): GatingTree {
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  for (const g of gates) {
    const p = newPopulation(`P_${g.name}`, [newGateRef(g.gate_id, true)], root.population_id, "and");
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, root.population_id);
  }
  return {
    gates: Object.fromEntries(gates.map((g) => [g.gate_id, g])),
    gate_order: gates.map((g) => g.gate_id),
    populations,
    root_population_id: root.population_id,
  };
}

/** The flow gate on FL2-A x FL3-A, in raw values. */
export const FLOW_GATE_RECT: Rect = { x: [1000, 20000], y: [-500, 3000] };
/** GateLabR's "Nd142_low" gate on CD4 x Nd142Di, in arcsinh 5 units (closed bounds). */
export const CYTOF_GATE_RECT: Rect = { x: [Math.asinh(20 / 5), Math.asinh(1000 / 5)], y: [Math.asinh(-1), Math.asinh(15 / 5)] };
export const ASINH5: TransformSpec = { kind: "asinh", cofactor: 5 };
