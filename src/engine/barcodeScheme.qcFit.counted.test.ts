// @vitest-environment jsdom
//
// The default template's five Gaussian-parameter gates (Amplitude, Center, Offset, Residual and
// Width against Time) take their y thresholds from the imported file's own events (David,
// 2026-12-15: "fit the upper and lower thresh to the data eg 95% of the data"). Each holds the
// central 95% of the file's events on its parameter, all of the file's events counted: as many
// events lie below the gate as above it, k = round(n * 0.05 / 2) each. Until then every file got
// the source run's thresholds (OffsetGate -0.647 to 13.344 whatever the file held).
//
// Synthetic events from a seeded generator, all identifiers synthetic. The expected thresholds
// are worked out here, independently of the code under test, as the (k+1)th smallest and
// (k+1)th largest of the column's finite values (a plain array sort), and every gate is drawn and
// its events counted through the ordinary gating path.
import { describe, expect, it } from "vitest";
import {
  buildBarcodeGating,
  parseBarcodeTable,
  qcCentralRange,
  qcFitRange,
  QC_FIT_MIN_EVENTS,
  resolveBarcodeScheme,
  type BarcodeBuildOptions,
} from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE, DEFAULT_QC_CHAIN, learnBarcodeTemplate } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { newGateRef, newPopulation, newRootPopulation, type Gate, type PolyRectGate, type PopulationMap } from "./models";
import { Sample } from "./sample";

const FITTED = ["AmplitudeGate", "CenterGate", "OffsetGate", "ResidualGate", "WidthGate"] as const;
const PARAMETER: Record<(typeof FITTED)[number], string> = {
  AmplitudeGate: "Amplitude", CenterGate: "Center", OffsetGate: "Offset", ResidualGate: "Residual", WidthGate: "Width",
};
const NAMES = ["Time", "Event_length", "Center", "Offset", "Width", "Residual", "Amplitude", "103Rh_DNA", "140Ce_bead", "198Pt_Live", "194Pt_CD45", "195Pt_CD45"];

/** mulberry32: a seeded generator, so every run draws the same events. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Synthetic CyTOF-like events; the Gaussian parameters independent of one another. */
function events(n: number, seed: number, shift = 0): Record<string, number[]> {
  const u = rng(seed);
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  const col: Record<string, number[]> = Object.fromEntries(NAMES.map((k) => [k, [] as number[]]));
  for (let i = 0; i < n; i++) {
    col.Time.push(i * 0.5);
    col.Event_length.push(15 + 25 * u());
    col.Center.push(450 + shift + 60 * normal());
    col.Offset.push(3 + shift + 4 * normal()); // about a quarter of the events negative
    col.Width.push(100 + shift + 700 * u());
    col.Residual.push(Math.exp(4 + 0.5 * normal()) + shift);
    col.Amplitude.push(Math.exp(5 + normal()) + shift);
    col["103Rh_DNA"].push(5 * Math.sinh(6 + 0.4 * normal()));
    col["140Ce_bead"].push(5 * Math.sinh(0.5 * u()));
    col["198Pt_Live"].push(5 * Math.sinh(0.5 + 0.3 * u()));
    col["194Pt_CD45"].push(5 * Math.sinh(u() < 0.5 ? 0.5 : 4));
    col["195Pt_CD45"].push(5 * Math.sinh(u() < 0.5 ? 0.5 : 4));
  }
  return col;
}

function sampleOf(cols: Record<string, number[]>): Sample {
  const n = cols.Time.length;
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: n,
    instrument: "cytof",
    keywords: {},
    spillover: null,
    channels: NAMES.map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: NAMES.map((name) => Float32Array.from(cols[name])),
  };
  return new Sample(fcs);
}

const TABLE = "name,194Pt,195Pt\nD1,1,0\nD2,0,1\n";

/** The import as App.applyBarcodeImport makes it: Time measured for the full axis, the fit on every event. */
function importOnto(sample: Sample, extra: Partial<BarcodeBuildOptions> = {}, table = TABLE, template = DEFAULT_BARCODE_TEMPLATE) {
  const scheme = resolveBarcodeScheme(parseBarcodeTable(table), sample.channels);
  expect(scheme.problems).toEqual([]);
  const time = sample.fcs.columns[sample.channels.find((c) => c.key === "Time")!.columnIndex];
  return buildBarcodeGating(scheme, template, sample.arcsinhCofactor, {
    qc: true,
    channels: sample.channels,
    ranges: { Time: [Math.min(...time), Math.max(...time)] },
    qcFit: { coverage: 0.95, column: (key) => sample.fcs.columns[sample.channels.find((c) => c.key === key)!.columnIndex] },
    ...extra,
  });
}

const byName = (gates: Record<string, Gate>, name: string) => Object.values(gates).find((g) => g.name === name) as PolyRectGate;
const yRange = (g: PolyRectGate): [number, number] => [Math.min(...g.vertices.map((v) => v[1])), Math.max(...g.vertices.map((v) => v[1]))];
const xRange = (g: PolyRectGate): [number, number] => [Math.min(...g.vertices.map((v) => v[0])), Math.max(...g.vertices.map((v) => v[0]))];

/** Events held by the AND of these gates, drawn as one population under a fresh root. */
function count(sample: Sample, gates: Record<string, Gate>, ids: string[]): number {
  const root = newRootPopulation();
  const pop = newPopulation("held", ids.map((id) => newGateRef(id, true)), root.population_id, "and");
  root.children.push(pop.population_id);
  const pops: PopulationMap = { [root.population_id]: root, [pop.population_id]: pop };
  const { masks } = applyGatingStrategy(gates, pops, root.population_id, sample.gateAssayData());
  return Array.from(masks[pop.population_id]).reduce((s, v) => s + v, 0);
}

/** The expected thresholds, worked out independently: the (k+1)th smallest and largest finite value. */
function expectedCentral(values: ArrayLike<number>, coverage: number): { lo: number; hi: number; k: number; n: number } {
  const finite = Array.from(values).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const n = finite.length;
  const k = Math.round((n * (1 - coverage)) / 2);
  return { lo: finite[k], hi: finite[n - 1 - k], k, n };
}

const columnOf = (sample: Sample, key: string) => sample.fcs.columns[sample.channels.find((c) => c.key === key)!.columnIndex];

describe("the default QC chain's Gaussian gates fitted to the file", () => {
  const N = 4000;
  const sample = sampleOf(events(N, 20261215));
  const result = importOnto(sample);

  it("sets each fitted gate's y edges at the file's 2.5th and 97.5th percentiles and keeps the Time stretch", () => {
    const time = Array.from(columnOf(sample, "Time"));
    const pad = (Math.max(...time) - Math.min(...time)) * 0.02;
    for (const name of FITTED) {
      const gate = byName(result.gates, name);
      const want = expectedCentral(columnOf(sample, PARAMETER[name]), 0.95);
      expect(want.k).toBe(100); // 2.5% of 4,000
      expect(yRange(gate)).toEqual([want.lo, want.hi]);
      expect(gate.space).toBe("raw");
      expect(gate.bounds).toBe("closed");
      const [x0, x1] = xRange(gate);
      expect(x0).toBeCloseTo(Math.min(...time) - pad, 9);
      expect(x1).toBeCloseTo(Math.max(...time) + pad, 9);
    }
    // The Offset gate's lower edge is below zero, as the file's Offset values are.
    expect(yRange(byName(result.gates, "OffsetGate"))[0]).toBeLessThan(0);
    expect(result.qcFit?.coverage).toBe(0.95);
    expect(result.qcFit?.fitted.map((f) => f.name)).toEqual([...FITTED]);
    expect(result.qcFit?.kept).toEqual([]);
  });

  it("each fitted gate holds 95% of the file's events, 100 below and 100 above", () => {
    for (const name of FITTED) {
      expect(count(sample, result.gates, [byName(result.gates, name).gate_id])).toBe(3800);
    }
  });

  it("the five together hold the events inside all five; the other QC gates are the template's", () => {
    const together = count(sample, result.gates, FITTED.map((n) => byName(result.gates, n).gate_id));
    // Independently: the events inside every one of the five expected ranges.
    const ranges = FITTED.map((n) => ({ col: columnOf(sample, PARAMETER[n]), ...expectedCentral(columnOf(sample, PARAMETER[n]), 0.95) }));
    let inside = 0;
    for (let i = 0; i < N; i++) if (ranges.every((r) => r.col[i] >= r.lo && r.col[i] <= r.hi)) inside++;
    expect(together).toBe(inside);
    // Five independent parameters at 95% each: about 0.95^5 = 77.4% of the events; here 3,112 of
    // 4,000 (77.8%), the five together removing 22.2%.
    expect(together).toBe(3112);
    expect(together / N).toBe(0.778);
    for (const name of ["SingletsGate", "DNA+Bead-Gate", "Live"]) {
      const template = DEFAULT_QC_CHAIN.flatMap((p) => p.gates).find((g) => g.name === name)!;
      expect(byName(result.gates, name).vertices).toEqual(template.vertices);
    }
  });

  it("within one event of the share for any number of events, NaN and infinite values left out", () => {
    const cols = events(1001, 7);
    for (let i = 0; i < 12; i++) cols.Offset[i * 80] = i < 7 ? NaN : i < 10 ? Infinity : -Infinity;
    const s = sampleOf(cols);
    const r = importOnto(s);
    const gate = byName(r.gates, "OffsetGate");
    const want = expectedCentral(columnOf(s, "Offset"), 0.95);
    expect(want.n).toBe(989);
    expect(want.k).toBe(25); // round(989 * 0.025) = round(24.725)
    expect(yRange(gate)).toEqual([want.lo, want.hi]);
    const held = count(s, r.gates, [gate.gate_id]);
    expect(held).toBe(939);
    expect(Math.abs(held - 0.95 * 989)).toBeLessThanOrEqual(1);
    expect(r.qcFit?.fitted.find((f) => f.name === "OffsetGate")?.events).toBe(989);
  });

  it("another share of events moves the edges with it", () => {
    const r = importOnto(sample, { qcFit: { coverage: 0.9, column: (key) => columnOf(sample, key) } });
    const gate = byName(r.gates, "CenterGate");
    expect(yRange(gate)).toEqual([expectedCentral(columnOf(sample, "Center"), 0.9).lo, expectedCentral(columnOf(sample, "Center"), 0.9).hi]);
    expect(count(sample, r.gates, [gate.gate_id])).toBe(3600);
  });
});

describe("gates that keep their own thresholds", () => {
  const sample = sampleOf(events(4000, 20261215));

  it("a gate from the file's own \"# gate:\" line is not fitted", () => {
    const csv = "# gate: OffsetGate | rectangle | Time x Offset | raw | x full | y -1..5\n" +
      "# population: Cells = AmplitudeGate, OffsetGate\n" + TABLE;
    const r = importOnto(sample, {}, csv);
    expect(yRange(byName(r.gates, "OffsetGate"))).toEqual([-1, 5]);
    // AmplitudeGate has no line, so it is the template's gate, and is fitted.
    const amp = expectedCentral(columnOf(sample, "Amplitude"), 0.95);
    expect(yRange(byName(r.gates, "AmplitudeGate"))).toEqual([amp.lo, amp.hi]);
    expect(r.qcFit?.fitted.map((f) => f.name)).toEqual(["AmplitudeGate"]);
    // Counted: the events with -1 <= Offset <= 5.
    const offset = Array.from(columnOf(sample, "Offset"));
    expect(count(sample, r.gates, [byName(r.gates, "OffsetGate").gate_id])).toBe(offset.filter((v) => v >= -1 && v <= 5).length);
  });

  it("a gate reused from the workspace keeps its thresholds", () => {
    const first = importOnto(sample, { qcFit: undefined });
    // The workspace's OffsetGate, moved by hand to 0..2.
    const offset = byName(first.gates, "OffsetGate");
    offset.vertices = offset.vertices.map(([x, y]) => [x, y < 5 ? 0 : 2]);
    const second = importOnto(sample, { existingGates: Object.values(first.gates), reuse: true });
    expect(second.reusedGateIds).toContain(offset.gate_id);
    expect(byName(second.gates, "OffsetGate")).toBeUndefined();
    expect(second.qcFit).toBeUndefined();
    expect(yRange(offset)).toEqual([0, 2]);
  });

  it("a template learned from the workspace keeps the learned thresholds on another file", () => {
    const first = importOnto(sample);
    const learned = learnBarcodeTemplate(Object.values(first.gates), sample.arcsinhCofactor, "learned", first.populations, first.root_population_id, sample);
    expect(learned?.qcNames).toEqual(["Cells", "Live"]);
    const other = sampleOf(events(4000, 99, 40));
    const r = importOnto(other, {}, TABLE, learned!.template);
    for (const name of FITTED) expect(yRange(byName(r.gates, name))).toEqual(yRange(byName(first.gates, name)));
    expect(r.qcFit).toBeUndefined();
  });
});

describe("falling back to the template's thresholds", () => {
  it("keeps them, and says why, on a file with too few finite events on the parameter", () => {
    const cols = events(400, 3);
    // 350 of the 400 Offset values unreadable: 50 finite, fewer than QC_FIT_MIN_EVENTS.
    for (let i = 0; i < 350; i++) cols.Offset[i] = NaN;
    const s = sampleOf(cols);
    const r = importOnto(s);
    expect(yRange(byName(r.gates, "OffsetGate"))).toEqual([-0.647, 13.344]);
    expect(r.qcFit?.kept).toEqual([{ name: "OffsetGate", channel: "Offset", lo: -0.647, hi: 13.344, reason: `50 events with a finite value, fewer than the ${QC_FIT_MIN_EVENTS} a fit needs` }]);
    expect(r.qcFit?.fitted.map((f) => f.name)).toEqual(["AmplitudeGate", "CenterGate", "ResidualGate", "WidthGate"]);
    // Counted against the template's edges, Time still stretched.
    const offset = Array.from(columnOf(s, "Offset"));
    expect(count(s, r.gates, [byName(r.gates, "OffsetGate").gate_id])).toBe(offset.filter((v) => v >= -0.647 && v <= 13.344).length);
  });

  it("keeps them on a parameter whose central events all have one value", () => {
    const cols = events(400, 4);
    cols.Width = cols.Width.map(() => 0);
    const r = importOnto(sampleOf(cols));
    expect(yRange(byName(r.gates, "WidthGate"))).toEqual([110.794, 797.945]);
    expect(r.qcFit?.kept.map((k) => `${k.name}: ${k.reason}`)).toEqual(["WidthGate: the central 95% of its events all have the value 0"]);
  });

  it("without a fit asked for, every gate is the template's, as the dialog's dry build counts them", () => {
    const r = importOnto(sampleOf(events(400, 5)), { qcFit: undefined });
    expect(yRange(byName(r.gates, "CenterGate"))).toEqual([321.283, 615.828]);
    expect(r.qcFit).toBeUndefined();
  });
});

describe("qcCentralRange", () => {
  it("holds every value at a share of 1, and refuses a share outside (0, 1]", () => {
    const values = Array.from({ length: 200 }, (_, i) => i - 50);
    expect(qcCentralRange(values, 1)).toEqual({ lo: -50, hi: 149, events: 200 });
    expect(() => qcCentralRange(values, 0)).toThrow(/above 0/);
    expect(() => qcCentralRange(values, 1.5)).toThrow(/at most 100%/);
  });
});

// Per-gate share and tails (David, 2026-12-15, the import dialog's QC builder). A gate's own
// yFitCoverage overrides the import's share for it alone; yFitTails "low" cuts the low tail only,
// k = round(n * (1 - share)) events below the gate and its upper edge spanning the file (the
// largest value plus 2% of the values' range, as a full axis is stretched); "high" mirrors it.
// Expected edges worked out here from a plain array sort of the column's finite values.
describe("per-gate share and tails", () => {
  const N = 4000;
  const sample = sampleOf(events(N, 20261215));
  const sortedOf = (key: string) => Array.from(columnOf(sample, key)).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const withGates = (patch: Record<string, Partial<(typeof DEFAULT_QC_CHAIN)[number]["gates"][number]>>) => ({
    ...DEFAULT_BARCODE_TEMPLATE,
    qc: DEFAULT_QC_CHAIN.map((p) => ({ ...p, gates: p.gates.map((g) => (patch[g.name] ? { ...g, ...patch[g.name] } : g)) })),
  });
  const template = withGates({
    OffsetGate: { yFitTails: "low", yFitCoverage: 0.9 },
    CenterGate: { yFitTails: "high" },
    WidthGate: { yFitCoverage: 0.8 },
    ResidualGate: { yFit: false },
  });
  const result = importOnto(sample, {}, TABLE, template);

  it("low tail only: 400 of 4,000 events below the gate at 90%, the upper edge past the largest value", () => {
    const s = sortedOf("Offset");
    const k = Math.round(N * (1 - 0.9));
    expect(k).toBe(400);
    const gate = byName(result.gates, "OffsetGate");
    expect(yRange(gate)).toEqual([s[k], s[N - 1] + (s[N - 1] - s[0]) * 0.02]);
    const held = count(sample, result.gates, [gate.gate_id]);
    expect(held).toBe(Array.from(columnOf(sample, "Offset")).filter((v) => v >= s[k]).length);
    expect(held).toBe(3600);
  });

  it("high tail only: 200 of 4,000 events above the gate at the import's 95%, the lower edge below the smallest value", () => {
    const s = sortedOf("Center");
    const gate = byName(result.gates, "CenterGate");
    expect(yRange(gate)).toEqual([s[0] - (s[N - 1] - s[0]) * 0.02, s[N - 1 - 200]]);
    expect(count(sample, result.gates, [gate.gate_id])).toBe(3800);
  });

  it("both tails at the gate's own 80%: 400 below and 400 above", () => {
    const gate = byName(result.gates, "WidthGate");
    const want = expectedCentral(columnOf(sample, "Width"), 0.8);
    expect(want.k).toBe(400);
    expect(yRange(gate)).toEqual([want.lo, want.hi]);
    expect(count(sample, result.gates, [gate.gate_id])).toBe(3200);
  });

  it("a gate whose fit is turned off keeps the template's thresholds; the others the import's share", () => {
    expect(yRange(byName(result.gates, "ResidualGate"))).toEqual([23.116, 178.316]);
    const amp = expectedCentral(columnOf(sample, "Amplitude"), 0.95);
    expect(yRange(byName(result.gates, "AmplitudeGate"))).toEqual([amp.lo, amp.hi]);
    expect(result.qcFit?.fitted.map((f) => `${f.name} ${f.coverage} ${f.tails}`)).toEqual([
      "AmplitudeGate 0.95 both", "CenterGate 0.95 high", "OffsetGate 0.9 low", "WidthGate 0.8 both",
    ]);
    // Counted together: the events inside all four fitted gates and the template's Residual range.
    const ids = ["AmplitudeGate", "CenterGate", "OffsetGate", "ResidualGate", "WidthGate"].map((n) => byName(result.gates, n).gate_id);
    const cols = Object.fromEntries(["Amplitude", "Center", "Offset", "Residual", "Width"].map((k) => [k, columnOf(sample, k)]));
    const edges = Object.fromEntries(["Amplitude", "Center", "Offset", "Residual", "Width"].map((k) => [k, yRange(byName(result.gates, `${k}Gate`))]));
    let inside = 0;
    for (let i = 0; i < N; i++) if (Object.keys(cols).every((k) => cols[k][i] >= edges[k][0] && cols[k][i] <= edges[k][1])) inside++;
    expect(count(sample, result.gates, ids)).toBe(inside);
  });

  it("takes the caller's sorted values instead of sorting the column", () => {
    const sorted = (key: string) => Float64Array.from(sortedOf(key));
    const r = importOnto(sample, {
      qcFit: { coverage: 0.95, column: () => { throw new Error("column read"); }, sorted },
    }, TABLE, template);
    expect(yRange(byName(r.gates, "OffsetGate"))).toEqual(yRange(byName(result.gates, "OffsetGate")));
    expect(yRange(byName(r.gates, "WidthGate"))).toEqual(yRange(byName(result.gates, "WidthGate")));
  });

  it("qcFitRange: a share of 1 with one tail holds every value; one value throughout is refused", () => {
    const values = Float64Array.from({ length: 200 }, (_, i) => i - 50);
    expect(qcFitRange(values, 1, "low")).toEqual({ lo: -50, hi: 149 + 199 * 0.02, events: 200 });
    expect(qcFitRange(values, 0.9, "high")).toEqual({ lo: -50 - 199 * 0.02, hi: 129, events: 200 });
    expect(qcFitRange(new Float64Array(200).fill(3), 0.9, "low")).toEqual({ reason: "all of its events have the value 3", events: 200 });
  });
});
