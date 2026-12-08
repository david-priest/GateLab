// The logicle estimate sorts a channel's finite values to read its 5th and 99.9th percentiles.
// It sorts a Float64Array without a comparator; it sorted an array of numbers with one. This
// holds T and W, and the display and gate coordinates built from them, to what the comparator
// sort gives, on columns with negative values, -0 and +0, non-finite values and values past the
// T floor. Synthetic values only.

import { describe, expect, it } from "vitest";
import { estimateLogicleParams, estimateLogicleW, quantileType7, resolveLogicleT } from "./transforms";
import { Sample, transformFromSpec } from "./sample";
import type { FcsFile } from "./fcs";
import { coreReducer, initialCoreState, recompute } from "../store";

// The estimate as it was written with the comparator sort.
function sortedFiniteBefore(vals: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (Number.isFinite(v)) out.push(v);
  }
  out.sort((p, q) => p - q);
  return out;
}
function resolveLogicleTBefore(vals: ArrayLike<number>): number {
  const sorted = sortedFiniteBefore(vals);
  if (sorted.length === 0) return 262144;
  let t = quantileType7(sorted, 0.999);
  if (!Number.isFinite(t) || t <= 0) t = 262144;
  return Math.max(t, 262144);
}
function estimateLogicleWBefore(vals: ArrayLike<number>, tVal: number, mVal = 4.5): number {
  const sorted = sortedFiniteBefore(vals);
  const q5 = quantileType7(sorted, 0.05);
  if (!Number.isFinite(q5) || q5 >= 0 || !Number.isFinite(tVal) || tVal <= 0) return 0.5;
  const absQ = Math.max(Math.abs(q5), 1.0);
  let w = (mVal - Math.log10(tVal / absQ)) / 2;
  if (!Number.isFinite(w)) w = 0.5;
  return Math.max(0.1, Math.min(w, 2.0));
}
function estimateLogicleParamsBefore(vals: ArrayLike<number>, mVal = 4.5): { t: number; w: number } {
  const sorted = sortedFiniteBefore(vals);
  let t = quantileType7(sorted, 0.999);
  if (!Number.isFinite(t) || t <= 0) t = 262144;
  t = Math.max(t, 262144);
  const q5 = quantileType7(sorted, 0.05);
  let w: number;
  if (!Number.isFinite(q5) || q5 >= 0) {
    w = 0.5;
  } else {
    const absQ = Math.max(Math.abs(q5), 1.0);
    w = (mVal - Math.log10(t / absQ)) / 2;
    if (!Number.isFinite(w)) w = 0.5;
    w = Math.max(0.1, Math.min(w, 2.0));
  }
  return { t, w };
}

let seed = 20261124;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };

/** Flow-like values: about half negative, with -0, +0, non-finite values and a few past T's floor. */
function flowLike(n: number, nonFinite: boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = rand();
    if (r < 0.02) out.push(-0);
    else if (r < 0.07) out.push(0);
    else if (nonFinite && r < 0.08) out.push([NaN, Infinity, -Infinity][i % 3]);
    else if (r < 0.082) out.push(300000 + 500000 * rand());
    else out.push(Math.exp(4 + 1.5 * gauss()) - 60);
  }
  return out;
}
/** -0 and +0 at the 5th percentile, the rest positive. */
function zerosAtFifth(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = rand();
    out.push(r < 0.03 ? -0 : r < 0.07 ? 0 : 1 + 1000 * rand());
  }
  return out;
}

const COLUMNS: Array<[string, ArrayLike<number>]> = [
  ["flow-like, Float32Array, 200,000 values", Float32Array.from(flowLike(200_000, true))],
  ["flow-like, number array at double precision, 50,000 values", flowLike(50_000, true)],
  ["flow-like, Float64Array, finite only", Float64Array.from(flowLike(50_000, false))],
  ["-0 and +0 at the 5th percentile", Float32Array.from(zerosAtFifth(20_000))],
  ["all positive", Float32Array.from({ length: 5000 }, () => 1 + 50000 * rand())],
  ["empty", []],
  ["non-finite only", [NaN, Infinity, -Infinity]],
  ["one value", [5]],
  ["-0 and +0", [-0, 0, 0, -0]],
  ["zeros and one negative", [0, -0, -3, 0]],
  ["half at -50, half at 100", [-50, -50, -50, -50, -50, 100, 100, 100, 100, 100]],
  ["extremes", [-1e300, 1e-320, -1e-320, 5e5, -0, 0, 1e300, -7]],
];

describe("logicle T and W from the typed-array sort equal the comparator sort's", () => {
  for (const [name, column] of COLUMNS) {
    it(name, () => {
      const copy = Array.from(column);
      const after = estimateLogicleParams(column);
      const before = estimateLogicleParamsBefore(column);
      expect(after.t).toBe(before.t);
      expect(after.w).toBe(before.w);
      const t = resolveLogicleT(column);
      expect(t).toBe(resolveLogicleTBefore(column));
      expect(estimateLogicleW(column, t)).toBe(estimateLogicleWBefore(column, t));
      expect(estimateLogicleW(column, 262144)).toBe(estimateLogicleWBefore(column, 262144));
      // The column itself is not reordered.
      expect(Array.from(column)).toEqual(copy);
    });
  }

  it("covers a column whose T is its own and whose W comes from a negative 5th percentile", () => {
    const { t, w } = estimateLogicleParamsBefore(COLUMNS[0][1]);
    expect(t).toBeGreaterThan(262144);
    expect(w).not.toBe(0.5);
  });
});

describe("a gate drawn on the estimated logicle axis holds the events it did", () => {
  // PE-A: 1,500 known events at 20,000 to 30,000 with FSC-A 52,000 to 58,000; the rest flow-like
  // with FSC-A below 40,000.
  const KNOWN = 1500;
  const pe: number[] = [];
  const fsc: number[] = [];
  for (let i = 0; i < KNOWN; i++) { pe.push(20000 + 10000 * rand()); fsc.push(52000 + 6000 * rand()); }
  for (const v of flowLike(18_500, false)) { pe.push(v); fsc.push(1000 + 39000 * rand()); }
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: pe.length,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "PE-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(pe), Float32Array.from(fsc)],
  };

  it("has the same parameters, display values and gate vertices, and counts the known events", () => {
    const sample = new Sample(fcs);
    expect(sample.isLogicleChannel(0)).toBe(true);
    const before = estimateLogicleParamsBefore(fcs.columns[0]);
    expect(before.t).toBeGreaterThan(262144);
    expect(before.w).not.toBe(0.5);
    expect(sample.ownAutoLogicleT(0)).toBe(before.t);
    expect(sample.ownAutoLogicleW(0)).toBe(before.w);

    // The display the comparator sort's parameters give, value for value.
    const reference = transformFromSpec({ kind: "logicle", T: before.t, W: before.w, M: 4.5, A: 0 });
    const display = sample.displayColumn(0);
    const expected = Float32Array.from(fcs.columns[0], (v) => reference.forward(v));
    expect(display).toEqual(expected);

    // A rectangle drawn on the plot from 15,000 to 40,000 on PE-A and 50,000 to 60,000 on FSC-A.
    const x0 = reference.forward(15000);
    const x1 = reference.forward(40000);
    const vertices: [number, number][] = [
      [sample.displayToGating("PE-A", x0), sample.displayToGating("FSC-A", 50000)],
      [sample.displayToGating("PE-A", x1), sample.displayToGating("FSC-A", 60000)],
    ];
    expect(vertices[0][0]).toBe(reference.inverse(x0));
    expect(vertices[1][0]).toBe(reference.inverse(x1));
    let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: fcs.nEvents });
    state = coreReducer(state, {
      type: "addGate", gateType: "rectangle", xChannel: "PE-A", yChannel: "FSC-A", gateId: "gate-known",
      vertices, name: "Known", createPop: { name: "Known", parentId: state.root_population_id! },
    });
    const pop = Object.values(state.populations).find((p) => p.name === "Known")!;
    expect(recompute(sample, state).populations[pop.population_id].event_count).toBe(KNOWN);
  });
});
