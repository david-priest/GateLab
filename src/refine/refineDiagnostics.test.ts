// What a Refine gates run records for the diagnostics (David, 2026-12-16): the score trace, the
// separation histogram and the before and after tables. Recording changes nothing the run proposes.
// A synthetic pooled file as in refineGates.test.ts: seven samples, each positive for two of five
// barcode channels, unstained events and doublets, half the negative values exactly zero.

import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import type { FcsFile } from "../engine/fcs";
import type { Gate, PopulationMap } from "../engine/models";
import { applyGatingStrategy } from "../engine/populations";
import { Sample } from "../engine/sample";
import { assignByScheme, barcodeSchemeUnder, refineBarcodeGates, SEPARATION_BINS, type RefineTree } from "./refineGates";
import { refineTree } from "./refineTree";
import { gateBeforeAfter, sampleBeforeAfter, searchedNeverFalls, separationCsv, spreadOf, summaryCsv, traceCsv } from "./refineDiagnostics";

function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHANNELS = [["In113Di", "113In_CD45", 3.0], ["In115Di", "115In_CD45", 3.2], ["Pt194Di", "194Pt_CD45", 2.0], ["Pt195Di", "195Pt_CD45", 3.1], ["Y89Di", "89Y_CD45", 1.7], ["Rh103Di", "103Rh_DNA", 6]] as const;
const CODES = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 4], [2, 3], [3, 4]];
const PER_SAMPLE = 700;
const TABLE = ["# plane: 115In x 113In", "# plane: 195Pt x 194Pt", "# plane: 103Rh(display) x 89Y", "name,file_name,113In,115In,194Pt,195Pt,89Y",
  ...CODES.map((code, k) => `S${k + 1},S${k + 1}.fcs,${[0, 1, 2, 3, 4].map((c) => (code.includes(c) ? 1 : 0)).join(",")}`)].join("\n");

const random = seededRandom(23);
const normal = () => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
const N = CODES.length * PER_SAMPLE + 600;
const columns = CHANNELS.map(() => new Float32Array(N));
const write = (i: number, positive: ReadonlySet<number>) => {
  for (let c = 0; c < 5; c++) columns[c][i] = 5 * Math.sinh(positive.has(c) ? CHANNELS[c][2] + 0.3 * normal() : random() < 0.5 ? 0 : 0.1 + 0.35 * Math.abs(normal()));
  columns[5][i] = 5 * Math.sinh(6 + 0.4 * normal());
};
let at = 0;
CODES.forEach((code) => { for (let e = 0; e < PER_SAMPLE; e++) write(at++, new Set(code)); });
for (let e = 0; e < 300; e++) write(at++, new Set());
for (let e = 0; e < 300; e++) { const a = Math.floor(random() * 7), b = (a + 1 + Math.floor(random() * 6)) % 7; write(at++, new Set([...CODES[a], ...CODES[b]])); }
const fcs: FcsFile = { version: "FCS3.1", nEvents: N, instrument: "cytof", keywords: {}, columns, spillover: null,
  channels: CHANNELS.map((c, index) => ({ index, name: c[0], marker: c[1], bits: 32, range: 100_000 })) };
const SAMPLE = new Sample(fcs);
const built = buildBarcodeGating(resolveBarcodeScheme(parseBarcodeTable(TABLE), SAMPLE.channels), DEFAULT_BARCODE_TEMPLATE, SAMPLE.arcsinhCofactor);
const TREE: RefineTree = { gates: built.gates, populations: built.populations, root_population_id: built.root_population_id };
const SCHEME = barcodeSchemeUnder(TREE, TREE.root_population_id, SAMPLE)!;
const ALL = new Uint8Array(N).fill(1);
const IDS = Object.keys(SCHEME.states);
const PLAIN = refineBarcodeGates(TREE, SAMPLE, ALL, SCHEME, IDS);
const TRACED = refineBarcodeGates(TREE, SAMPLE, ALL, SCHEME, IDS, { trace: true });

/** A result without what recording adds. */
const unrecorded = (r: typeof PLAIN) => JSON.stringify({ ...r, diagnostics: undefined, gates: r.gates.map(({ trace: _t, ownBefore: _o, ...row }) => row) }, (_k, v) => (v instanceof Float32Array ? Array.from(v) : v));

describe("the diagnostics Refine gates records", () => {
  it("change nothing it proposes: the gates are byte-identical with and without recording", () => {
    expect(unrecorded(TRACED)).toBe(unrecorded(PLAIN));
    expect(PLAIN.gates.every((row) => row.trace === undefined && row.ownBefore === undefined)).toBe(true);
    expect(PLAIN.diagnostics).toBeUndefined();
    expect(TRACED.gates.some((row) => row.status === "moved")).toBe(true);
    // Through refineTree, as the dialogs run it.
    const plain = refineTree(TREE, SAMPLE, { [TREE.root_population_id]: IDS }), traced = refineTree(TREE, SAMPLE, { [TREE.root_population_id]: IDS }, { trace: true });
    expect(JSON.stringify(traced.proposed)).toBe(JSON.stringify(plain.proposed));
    expect(traced.groups[0].diagnostics).toBeDefined();
  });

  it("trace each gate from as written to as proposed, the vertex search never falling and the fine placement no worse than the coarse", () => {
    for (const row of TRACED.gates) {
      const trace = row.trace!;
      expect(trace[0].stage).toBe("written");
      expect(trace[0].outline).toEqual(row.outline.before);
      expect(searchedNeverFalls(trace, "vertex")).toBe(true);
      const coarse = trace.find((p) => p.stage === "coarse"), fine = trace.find((p) => p.stage === "fine");
      if (coarse && fine) expect(fine.f1).toBeGreaterThanOrEqual(coarse.f1 - 1e-12);
      // The last kept point is the gate as proposed, scored as the row counts it.
      const last = [...trace].reverse().find((p) => p.taken)!;
      if (row.status === "moved") {
        expect(last.outline).toEqual(row.outline.after);
        expect(last.inside).toBe(row.after);
      }
      // F1, purity and capture from the same counts.
      for (const p of trace) {
        expect(p.purity).toBeCloseTo(p.inside ? p.own / p.inside : 0, 12);
        expect(p.f1).toBeCloseTo(p.inside + row.wanted ? (2 * p.own) / (p.inside + row.wanted) : 0, 12);
      }
    }
    // The stages the search ran, each in its place.
    const stages = new Set(TRACED.gates.flatMap((row) => row.trace!.map((p) => p.stage)));
    for (const stage of ["written", "coarse", "fine", "vertex", "honed", "apart", "axes"] as const) expect(stages.has(stage), stage).toBe(true);
  });

  it("count below the separation threshold the events the scheme gives to no sample, those 'low separation' counts", () => {
    const h = TRACED.diagnostics!.separation;
    expect(h.counts).toHaveLength(SEPARATION_BINS.count);
    expect(h.counts.reduce((s, c) => s + c, 0)).toBe(TRACED.parentEvents);
    expect(h.below).toBe(TRACED.parentEvents - TRACED.assigned);
    const assignment = assignByScheme(SAMPLE, ALL, SCHEME);
    let below = 0;
    for (let i = 0; i < N; i++) if (assignment.separation[i] < h.threshold) below++;
    expect(h.below).toBe(below);
    // Each gate's low-separation events are among them.
    const lowInGates = TRACED.gates.reduce((s, row) => s + row.lowSeparation, 0);
    expect(lowInGates).toBeLessThanOrEqual(h.below * SCHEME.planes.length);
  });

  it("give each sample's events before and after as the population tree counts them, and their spread", () => {
    const group = refineTree(TREE, SAMPLE, { [TREE.root_population_id]: IDS }, { trace: true }).groups[0];
    const { samples, before, after } = sampleBeforeAfter(group);
    expect(samples.map((s) => s.name)).toEqual(SCHEME.samples.map((s) => s.name));
    const count = (gates: Record<string, Gate>) => {
      const populations: PopulationMap = structuredClone(TREE.populations);
      const masks = applyGatingStrategy(gates, populations, TREE.root_population_id, SAMPLE.gateAssayData()).masks;
      return Object.fromEntries(SCHEME.samples.map((s) => [s.name, masks[s.populationId].reduce((n, v) => n + v, 0)]));
    };
    const proposed = { ...TREE.gates };
    for (const row of group.gates) proposed[row.gateId] = row.gate;
    const was = count(TREE.gates), now = count(proposed);
    for (const s of samples) {
      expect(s.before, s.name).toBe(was[s.name]);
      expect(s.after, s.name).toBe(now[s.name]);
    }
    expect(samples.reduce((n, s) => n + s.after, 0)).toBe(Object.values(now).reduce((n, v) => n + v, 0));
    expect(after!.min).toBe(Math.min(...Object.values(now)));
    expect(after!.max).toBe(Math.max(...Object.values(now)));
    // Refined, the samples come out nearer their 700 events each, and more evenly.
    expect(after!.cv).toBeLessThan(before!.cv);
    expect(spreadOf([1, 2, 3, 10])).toEqual({ median: 2.5, min: 1, max: 10, mean: 4, cv: expect.closeTo(Math.sqrt(((9 + 4 + 1 + 36) / 3)) / 4, 12) });
    // Each gate's before and after from the same counts as its row.
    for (const g of gateBeforeAfter(group)) {
      const row = group.gates.find((r) => r.gateId === g.gateId)!;
      expect(g.after.events).toBe(row.after);
      expect(g.after.purity).toBeCloseTo(row.after ? row.own / row.after : 0, 12);
    }
  });

  it("export each table as CSV", () => {
    const result = refineTree(TREE, SAMPLE, { [TREE.root_population_id]: IDS }, { trace: true });
    const names = { gate: (id: string) => TREE.gates[id]?.name ?? id, population: (id: string) => TREE.populations[id]?.name ?? id };
    const trace = traceCsv(result, names).trim().split("\n");
    expect(trace[0]).toBe("parent,gate,step,stage,kept,events,own,f1,purity,capture,searched_f1");
    expect(trace.length - 1).toBe(result.groups[0].gates.reduce((n, g) => n + (g.trace?.length ?? 0), 0));
    const separation = separationCsv(result, names).trim().split("\n");
    expect(separation).toHaveLength(SEPARATION_BINS.count + 1);
    expect(separation.slice(1).reduce((n, line) => n + Number(line.split(",")[3]), 0)).toBe(result.groups[0].parentEvents);
    const summary = summaryCsv(result, names).trim().split("\n");
    expect(summary[0]).toBe("parent,level,name,measure,before,after");
    expect(summary.filter((l) => l.split(",")[1] === "sample")).toHaveLength(SCHEME.samples.length);
    expect(summary.filter((l) => l.split(",")[1] === "samples").map((l) => l.split(",")[3])).toEqual(["median", "min", "max", "mean", "cv"]);
  });
});
