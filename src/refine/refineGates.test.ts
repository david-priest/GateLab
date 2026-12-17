// Barcode gates as the table import places them, moved onto a synthetic pooled file whose events
// are drawn sample by sample, so every event's sample is known and every count below is checked
// against it.

import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import type { FcsFile } from "../engine/fcs";
import type { Gate, PolyRectGate, PopulationMap, Vertex } from "../engine/models";
import { getGateMask } from "../engine/gates";
import { applyGatingStrategy } from "../engine/populations";
import { Sample } from "../engine/sample";
import {
  REFINE_DEFAULTS,
  assignByScheme,
  barcodeSchemeUnder,
  bestTranslation,
  countImage,
  countInPolygon,
  cutPolygon,
  dividingLine,
  gateOutline,
  isSimplePolygon,
  outlinesOverlap,
  planeFrame,
  pooledSample,
  polygonF1,
  refineBarcodeGates,
  refineVertices,
  alongAxis,
  REFINE_BELOW_ZERO,
  REFINE_STEPS,
  sortedValues,
  twoModes,
  type RefineTree,
} from "./refineGates";
import { refineGroups, refineTree } from "./refineTree";

/**
 * No least gap between the gates of a plane (RefineSettings.gap, 0.2 by default since 2026-12-16):
 * the tests that check the steps before it keep their own bounds; the gap's are tested on its own.
 */
const NO_GAP = { gap: 0 } as const;

/** A small seeded generator (mulberry32): the same seed draws the same sequence in [0, 1). */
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

const CHANNELS = [
  { name: "In113Di", marker: "113In_CD45", positive: 3.0 },
  { name: "In115Di", marker: "115In_CD45", positive: 3.2 },
  // A weak barcode in a plane of two: its positives straddle the lower edge of the template's positive gates.
  { name: "Pt194Di", marker: "194Pt_CD45", positive: 2.0 },
  { name: "Pt195Di", marker: "195Pt_CD45", positive: 3.1 },
  // The weakest barcode: its positive mode lies close to where the template splits negative from positive (1.5).
  { name: "Y89Di", marker: "89Y_CD45", positive: 1.7 },
  { name: "Rh103Di", marker: "103Rh_DNA", positive: 6 },
] as const;

// Seven samples, each with two of the five barcode channels: 113In, 115In, 194Pt, 195Pt, 89Y.
const CODES: readonly (readonly number[])[] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 4], [2, 3], [3, 4]];
const PER_SAMPLE = 700, UNSTAINED = 300, DOUBLETS = 300;

const TABLE = [
  "# plane: 115In x 113In",
  "# plane: 195Pt x 194Pt",
  "# plane: 103Rh(display) x 89Y",
  "name,file_name,113In,115In,194Pt,195Pt,89Y",
  ...CODES.map((code, k) => `S${k + 1},S${k + 1}.fcs,${[0, 1, 2, 3, 4].map((c) => (code.includes(c) ? 1 : 0)).join(",")}`),
].join("\n");

/**
 * A pooled file: arcsinh values drawn per sample, stored as the counts that give them at cofactor 5.
 * With `zeros`, that share of every negative value is exactly zero, as zero counts are in a mass
 * cytometry file, and the rest of the negatives lie between about 0.1 and 1, as a few counts do.
 */
function pooledFile(seed: number, zeros = 0, lift = 0): { sample: Sample; truth: Int16Array } {
  const random = seededRandom(seed);
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
  const n = CODES.length * PER_SAMPLE + UNSTAINED + DOUBLETS;
  const columns = CHANNELS.map(() => new Float32Array(n));
  const truth = new Int16Array(n).fill(-1);
  const write = (i: number, positive: ReadonlySet<number>) => {
    for (let c = 0; c < 5; c++) {
      const shown = zeros > 0
        ? (positive.has(c) ? CHANNELS[c].positive + lift + 0.3 * normal() : random() < zeros ? 0 : 0.1 + 0.35 * Math.abs(normal()))
        : positive.has(c) ? CHANNELS[c].positive + 0.3 * normal() : 0.25 + 0.2 * Math.abs(normal());
      columns[c][i] = 5 * Math.sinh(shown);
    }
    columns[5][i] = 5 * Math.sinh(6 + 0.4 * normal());
  };
  let i = 0;
  CODES.forEach((code, k) => { for (let e = 0; e < PER_SAMPLE; e++, i++) { write(i, new Set(code)); truth[i] = k; } });
  for (let e = 0; e < UNSTAINED; e++, i++) write(i, new Set());
  for (let e = 0; e < DOUBLETS; e++, i++) {
    const a = Math.floor(random() * CODES.length);
    const b = (a + 1 + Math.floor(random() * (CODES.length - 1))) % CODES.length;
    write(i, new Set([...CODES[a], ...CODES[b]]));
  }
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: n,
    instrument: "cytof",
    keywords: {},
    channels: CHANNELS.map((c, index) => ({ index, name: c.name, marker: c.marker, bits: 32, range: 100_000 })),
    columns,
    spillover: null,
  };
  return { sample: new Sample(fcs), truth };
}

/** The tree the table import builds over the file: the template's gates, one population per sample. */
function importedTree(sample: Sample): RefineTree {
  const scheme = resolveBarcodeScheme(parseBarcodeTable(TABLE), sample.channels);
  expect(scheme.problems).toEqual([]);
  const built = buildBarcodeGating(scheme, DEFAULT_BARCODE_TEMPLATE, sample.arcsinhCofactor);
  return { gates: built.gates, populations: built.populations, root_population_id: built.root_population_id };
}

function memberships(tree: RefineTree, gates: Record<string, Gate>, sample: Sample): Record<string, Uint8Array> {
  const populations: PopulationMap = {};
  for (const [id, p] of Object.entries(tree.populations)) populations[id] = { ...p, gate_refs: p.gate_refs.map((r) => ({ ...r })), children: p.children.slice() };
  return applyGatingStrategy(gates, populations, tree.root_population_id, sample.gateAssayData()).masks;
}

/** F1 of each sample population against the events drawn for that sample, and the events held by more than one. */
function score(tree: RefineTree, gates: Record<string, Gate>, sample: Sample, truth: Int16Array) {
  const masks = memberships(tree, gates, sample);
  const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
  const held = new Uint8Array(truth.length);
  const f1 = scheme.samples.map((s) => {
    const k = Number(s.name.slice(1)) - 1;
    let inPopulation = 0, both = 0;
    const m = masks[s.populationId];
    for (let i = 0; i < truth.length; i++) if (m[i]) { inPopulation++; held[i]++; if (truth[i] === k) both++; }
    return (2 * both) / (inPopulation + PER_SAMPLE);
  });
  let shared = 0;
  for (let i = 0; i < held.length; i++) if (held[i] > 1) shared++;
  return { f1, least: Math.min(...f1), shared };
}

describe("a count image of a plane", () => {
  // One event at the centre of every cell of a 10 by 10 grid over [0, 10) by [0, 10); the wanted events are those with x below 5.
  const xs: number[] = [], ys: number[] = [];
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) { xs.push(c + 0.5); ys.push(r + 0.5); }
  const within = new Uint8Array(100).fill(1);
  const wanted = Uint8Array.from(xs.map((x) => (x < 5 ? 1 : 0)));
  const frame = { x0: 0, y0: 0, cellX: 1, cellY: 1, nx: 10, ny: 10 };
  const image = countImage(xs, ys, within, wanted, frame);
  const square: Vertex[] = [[2, 2], [6, 2], [6, 5], [2, 5]];

  it("counts the events a polygon holds, and those of them that are wanted", () => {
    // Columns 2 to 5 and rows 2 to 4: 12 events, of which columns 2 to 4 are wanted: 9.
    expect(countInPolygon(image, square)).toEqual([12, 9]);
    expect(image.total).toBe(50);
    // 2 x 9 / (12 + 50).
    expect(polygonF1(image, square)).toBeCloseTo(18 / 62, 12);
  });

  it("counts a shifted polygon as the polygon drawn there", () => {
    const moved: Vertex[] = square.map(([x, y]) => [x - 2, y + 3]);
    expect(countInPolygon(image, square, -2, 3)).toEqual(countInPolygon(image, moved));
    expect(countInPolygon(image, moved)).toEqual([12, 12]);
  });

  it("holds nothing beyond the events", () => {
    expect(countInPolygon(image, square, 40, 0)).toEqual([0, 0]);
    expect(countInPolygon(image, [[-5, -5], [50, -5], [50, 50], [-5, 50]])).toEqual([100, 50]);
  });

  it("moves a shape to where it holds the wanted events and no others", () => {
    // A box the size of the wanted half, drawn over the other half.
    const box: Vertex[] = [[5, 0], [10, 0], [10, 10], [5, 10]];
    const placed = bestTranslation(image, box, [8, 8]);
    expect(placed.from).toBe(0);
    expect(placed.shift).toEqual([-5, 0]);
    expect(placed.f1).toBe(1);
    // In place already: no move, whatever the reach.
    expect(bestTranslation(image, [[0, 0], [5, 0], [5, 10], [0, 10]], [8, 8]).shift).toEqual([0, 0]);
  });

  it("moves no gate along an axis it is told to leave", () => {
    const box: Vertex[] = [[5, 2], [10, 2], [10, 8], [5, 8]];
    expect(bestTranslation(image, box, [8, 0]).shift).toEqual([-5, 0]);
    expect(bestTranslation(image, box, [0, 8]).shift[0]).toBe(0);
  });

  it("moves a vertex to take in wanted events the outline leaves out", () => {
    // The wanted half with its lower-left corner cut off: the corner vertex is one cell in on both axes.
    const cut: Vertex[] = [[1, 1], [5, 0], [5, 10], [0, 10]];
    const before = polygonF1(image, cut);
    const refined = refineVertices(image, cut, [1, 1]);
    expect(refined.f1).toBeGreaterThan(before);
    expect(refined.moved).toBeGreaterThan(0);
    expect(countInPolygon(image, refined.vertices)[1]).toBeGreaterThan(countInPolygon(image, cut)[1]);
  });

  it("frames the chosen events only", () => {
    const some = Uint8Array.from(xs.map((x, i) => (x > 3 && ys[i] > 6 ? 1 : 0)));
    const f = planeFrame(xs, ys, some, 4)!;
    // The least and greatest values lie at the centres of the first and last cells.
    expect(f.x0 + f.cellX / 2).toBeCloseTo(3.5, 9);
    expect(f.y0 + f.cellY / 2).toBeCloseTo(6.5, 9);
    expect(f.x0 + 3.5 * f.cellX).toBeCloseTo(9.5, 9);
    expect(planeFrame(xs, ys, new Uint8Array(100), 4)).toBeNull();
  });
});

describe("an outline", () => {
  it("is simple when no two of its edges cross", () => {
    expect(isSimplePolygon([[0, 0], [2, 0], [2, 2], [0, 2]])).toBe(true);
    expect(isSimplePolygon([[0, 0], [2, 2], [2, 0], [0, 2]])).toBe(false);
  });
});

describe("two gates of a plane kept apart", () => {
  const square: Vertex[] = [[0, 0], [4, 0], [4, 4], [0, 4]];

  it("cuts a polygon to one side of a line", () => {
    // x <= 3 of the square.
    expect(cutPolygon(square, 1, 0, 3)).toEqual([[0, 0], [3, 0], [3, 4], [0, 4]]);
    // A corner cut off along x + y = 6 (unit normal): five vertices.
    const corner = cutPolygon(square, Math.SQRT1_2, Math.SQRT1_2, 6 * Math.SQRT1_2);
    expect(corner).toHaveLength(5);
    for (const [x, y] of corner) expect(x + y).toBeLessThanOrEqual(6 + 1e-9);
    // Wholly on the far side: nothing left. Wholly on the near side: unchanged.
    expect(cutPolygon(square, 1, 0, -1).length).toBeLessThan(3);
    expect(cutPolygon(square, 1, 0, 9)).toEqual(square);
  });

  it("tells outlines that share area from those that do not", () => {
    const moved = (dx: number, dy: number): Vertex[] => square.map(([x, y]) => [x + dx, y + dy]);
    expect(outlinesOverlap(square, moved(3, 3))).toBe(true);
    expect(outlinesOverlap(square, moved(5, 0))).toBe(false);
    // One inside the other, with no edges crossing.
    expect(outlinesOverlap(square, [[1, 1], [2, 1], [2, 2], [1, 2]])).toBe(true);
    // Side by side with a gap of nothing: no area shared.
    expect(outlinesOverlap(square, moved(4, 0))).toBe(false);
  });

  it("divides the events of two gates by a line between them", () => {
    const random = seededRandom(3);
    const normal = () => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
    // Two sets long along y and apart along x: the line stands between them, across x.
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i < 400; i++) { xs.push((i < 200 ? 1 : 3) + 0.2 * normal()); ys.push(2 + 1.5 * normal()); }
    const first = Uint8Array.from(xs.map((_, i) => (i < 200 ? 1 : 0))), second = Uint8Array.from(xs.map((_, i) => (i < 200 ? 0 : 1)));
    const line = dividingLine(xs, ys, first, second, [true, true], false)!;
    expect(line.wrong).toBe(0);
    expect(line.a).toBeGreaterThan(0.95);
    expect(line.c / line.a).toBeGreaterThan(1.4);
    expect(line.c / line.a).toBeLessThan(2.6);
    // The other way round the normal points the other way.
    expect(dividingLine(xs, ys, second, first, [true, true], false)!.a).toBeLessThan(-0.95);
    // A rectangle is divided along an axis, and gates that differ along one channel along that channel.
    expect(dividingLine(xs, ys, first, second, [true, true], true)).toMatchObject({ a: 1, b: 0, wrong: 0 });
    expect(dividingLine(xs, ys, first, second, [true, false], false)).toMatchObject({ a: 1, b: 0 });
    expect(dividingLine(xs, ys, first, new Uint8Array(400), [true, true], false)).toBeNull();
  });
});

describe("values sorted by their bits", () => {
  it("orders single and double precision values as the typed arrays' own sort does", () => {
    const random = seededRandom(9);
    const special = [0, -0, Infinity, -Infinity, NaN, 1e-30, -1e-30, 3.5, 3.5, -2, 5e-324, -5e-324, Number.MAX_VALUE, -Number.MAX_VALUE];
    const values = [...special, ...Array.from({ length: 5000 }, () => (random() - 0.5) * 10 ** Math.floor(random() * 12 - 6)), ...Array.from({ length: 500 }, () => Math.round(random() * 4))];
    for (const make of [(v: number[]) => Float64Array.from(v), (v: number[]) => Float32Array.from(v)]) {
      const input = make(values);
      const copy = input.slice();
      const sorted = sortedValues(input);
      expect(sorted.constructor).toBe(input.constructor);
      const expected = input.slice().sort();
      expect(sorted.length).toBe(expected.length);
      for (let i = 0; i < expected.length; i++) expect(Object.is(sorted[i], expected[i]), `at ${i}: ${sorted[i]} and ${expected[i]}`).toBe(true);
      // The input is left as it was.
      expect(input).toEqual(copy);
    }
    expect(sortedValues(new Float64Array(0))).toHaveLength(0);
  });
});

describe("the two modes of a channel", () => {
  it("are the centres of its negative and positive events", () => {
    const random = seededRandom(5);
    const values = Array.from({ length: 4000 }, (_, i) => (i < 3000 ? 0.2 : 3) + 0.2 * (random() - 0.5));
    const [lo, hi] = twoModes(values);
    expect(lo).toBeCloseTo(0.2, 1);
    expect(hi).toBeCloseTo(3, 1);
  });
});

describe("a barcoding scheme read from the tree", () => {
  const { sample, truth } = pooledFile(11);
  const tree = importedTree(sample);
  const all = new Uint8Array(sample.fcs.nEvents).fill(1);
  const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
  const key = (marker: string) => sample.channels.find((c) => c.marker === marker)!.key;

  it("has the table's samples, each with its code", () => {
    expect(scheme.samples.map((s) => s.name)).toEqual(["S1", "S2", "S3", "S4", "S5", "S6", "S7"]);
    expect(scheme.channels.slice().sort()).toEqual(["113In_CD45", "115In_CD45", "194Pt_CD45", "195Pt_CD45", "89Y_CD45"].map(key).sort());
    const order = ["113In_CD45", "115In_CD45", "194Pt_CD45", "195Pt_CD45", "89Y_CD45"].map(key);
    scheme.samples.forEach((s, k) => expect(order.map((c) => s.code[c])).toEqual([0, 1, 2, 3, 4].map((c) => CODES[k].includes(c))));
    // Two planes of four gates and one of two; every gate is used by a sample.
    expect(scheme.planes.map((p) => p.gateIds.length).sort()).toEqual([2, 4, 4]);
    expect(Object.keys(scheme.states)).toHaveLength(10);
  });

  it("is absent where the populations are not built of barcode gates", () => {
    expect(barcodeSchemeUnder(tree, scheme.samples[0].populationId, sample)).toBeNull();
    expect(barcodeSchemeUnder(tree, "no such population", sample)).toBeNull();
  });

  it("gives each event to the sample it was drawn for, and doublets and unstained events to none", () => {
    const assignment = assignByScheme(sample, all, scheme);
    expect(assignment.flat).toEqual([]);
    let right = 0, loose = 0;
    for (let i = 0; i < truth.length; i++) {
      const confident = assignment.separation[i] >= 0.3;
      if (truth[i] >= 0) { if (confident && scheme.samples[assignment.sample[i]].name === `S${truth[i] + 1}`) right++; }
      else if (confident) loose++;
    }
    // 4,900 events were drawn for the seven samples; 600 are unstained or doublets of two samples.
    expect(right).toBeGreaterThan(4900 * 0.97);
    expect(loose).toBeLessThan(600 * 0.05);
    expect(assignment.modes[key("89Y_CD45")][1]).toBeCloseTo(2.1, 0);
  });

  it("leaves the events outside the parent unassigned", () => {
    const half = Uint8Array.from(all, (_, i) => (i % 2 ? 1 : 0));
    const assignment = assignByScheme(sample, half, scheme);
    for (let i = 0; i < 50; i += 2) expect(assignment.sample[i]).toBe(-1);
  });
});

describe("the import's gates refined on a pooled file", () => {
  const { sample, truth } = pooledFile(11);
  const tree = importedTree(sample);
  const all = new Uint8Array(sample.fcs.nEvents).fill(1);
  const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
  const everyGate = Object.keys(scheme.states);
  const withProposed = (result: ReturnType<typeof refineBarcodeGates>): Record<string, Gate> => {
    const gates = { ...tree.gates };
    for (const g of result.gates) gates[g.gateId] = g.gate;
    return gates;
  };

  it("hold each sample's events where the template's gates did not", () => {
    const before = score(tree, tree.gates, sample, truth);
    // The template splits negative from positive at 1.5 and starts its positive gates at 1.8;
    // the 194Pt positives are centred at 2.0 and the 89Y positives at 1.7, so the four samples
    // carrying either lose events (F1 0.64 to 0.87), and the other three do not (0.99).
    expect(before.least).toBeLessThan(0.7);

    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, NO_GAP);
    const after = score(tree, withProposed(result), sample, truth);
    expect(after.least).toBeGreaterThan(0.99);
    for (let k = 0; k < after.f1.length; k++) expect(after.f1[k]).toBeGreaterThanOrEqual(before.f1[k] - 0.01);
    expect(after.shared).toBeLessThan(5);
    expect(result.parentEvents).toBe(5500);
    expect(result.assigned).toBeGreaterThan(4900 * 0.97);
  });

  it("hold the events at exactly zero that the image counts with their cell", () => {
    // Six negative values in ten are exactly zero and the others reach 2, above the template's
    // negative gates, so those gates move up and their lower edges come to the zero line. An
    // image whose first cell starts at zero counts those events inside a gate whose edge has
    // passed them (sample F1 0.40 to 0.57 when that was so).
    const piled = pooledFile(17, 0.6);
    const piledTree = importedTree(piled.sample);
    const piledScheme = barcodeSchemeUnder(piledTree, piledTree.root_population_id, piled.sample)!;
    const before = score(piledTree, piledTree.gates, piled.sample, piled.truth);
    expect(before.least).toBeLessThan(0.8);
    for (const edges of [false, true]) {
      const result = refineBarcodeGates(piledTree, piled.sample, all, piledScheme, Object.keys(piledScheme.states), { ...NO_GAP, edges });
      const gates = { ...piledTree.gates };
      for (const g of result.gates) gates[g.gateId] = g.gate;
      const after = score(piledTree, gates, piled.sample, piled.truth);
      expect(after.least).toBeGreaterThan(edges ? 0.99 : 0.95);
      for (const row of result.gates) expect(row.overlap).toBe(0);
      for (let k = 0; k < after.f1.length; k++) expect(after.f1[k]).toBeGreaterThan(before.f1[k]);
    }
  });

  it("report what each proposed gate holds, counted from the events", () => {
    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate);
    expect(result.gates).toHaveLength(10);
    for (const row of result.gates) {
      const gate = row.gate as PolyRectGate;
      const data = sample.gatingDataFor(gate);
      const x = data.column(gate.x_channel)!, y = data.column(gate.y_channel)!;
      expect(row.after).toBeGreaterThan(0);
      expect(row.own + row.lowSeparation).toBeLessThanOrEqual(row.after);
      // Unstained events and doublets lie in the negative gates and count as low separation; under
      // one event in a hundred belongs to a sample that does not use the gate.
      expect((row.own + row.lowSeparation) / row.after).toBeGreaterThan(0.99);
      expect(row.outline.after).toHaveLength(gate.vertices.length);
      expect(x.length).toBe(5500);
      expect(y.length).toBe(5500);
    }
    // The gates of a plane share next to no event (two lie in both 194-195+ and 194+195+).
    expect(result.gates.reduce((s, row) => s + row.overlap, 0)).toBeLessThan(10);
    expect(result.planes).toHaveLength(3);
    const image = result.planes[0].image!;
    expect(Array.from(image.counts).reduce((a, b) => a + b, 0)).toBe(5500);
  });

  it("move a gate drawn against a display channel along its barcode channel only", () => {
    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, { edges: false });
    const dna = sample.channels.find((c) => c.marker === "103Rh_DNA")!.key;
    const onDna = result.gates.filter((row) => row.gate.x_channel === dna || row.gate.y_channel === dna);
    expect(onDna).toHaveLength(2);
    for (const row of onDna) {
      const along = row.gate.x_channel === dna ? 0 : 1;
      expect(row.shift[along]).toBe(0);
      // Its reach along the display channel is as it was (vertices on a straight side are dropped).
      const reach = (outline: Vertex[]) => [Math.min(...outline.map((v) => v[along])), Math.max(...outline.map((v) => v[along]))];
      expect(reach(row.outline.after)).toEqual(reach(row.outline.before));
    }
    // The positive band moved down to the 89Y positives.
    expect(Math.min(...onDna.map((row) => row.shift[0] + row.shift[1]))).toBeLessThan(-0.2);
  });

  it("leave a gate that is in place where it is", () => {
    const first = refineBarcodeGates(tree, sample, all, scheme, everyGate, { ...NO_GAP, edges: false });
    const placed: RefineTree = { ...tree, gates: withProposed(first) };
    const again = refineBarcodeGates(placed, sample, all, barcodeSchemeUnder(placed, placed.root_population_id, sample)!, everyGate, { ...NO_GAP, edges: false });
    for (const row of again.gates) {
      expect(row.status).toBe("kept");
      expect(row.reason).toBe("in-place");
      expect(row.gate).toBe(placed.gates[row.gateId]);
    }
  });

  it("change the chosen gates only", () => {
    const chosen = scheme.planes.find((p) => p.gateIds.length === 4)!.gateIds.slice(0, 2);
    const result = refineBarcodeGates(tree, sample, all, scheme, chosen);
    expect(result.gates.map((g) => g.gateId).sort()).toEqual(chosen.slice().sort());
    for (const id of everyGate) if (!chosen.includes(id)) expect(tree.gates[id]).toBe(importedTreeGate(tree, id));
  });

  it("share no area and no events with another gate of their plane", () => {
    const pairs = (result: ReturnType<typeof refineBarcodeGates>) => {
      const overlapping: string[] = [];
      for (const plane of scheme.planes) {
        const rows = plane.gateIds.map((id) => result.gates.find((g) => g.gateId === id)!);
        for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
          if (outlinesOverlap(rows[i].outline.after, rows[j].outline.after)) overlapping.push(`${tree.gates[rows[i].gateId].name} ${tree.gates[rows[j].gateId].name}`);
        }
      }
      return overlapping;
    };
    // Each gate placed by itself and left in the template's shape: gates of a plane come to overlap.
    const alone = refineBarcodeGates(tree, sample, all, scheme, everyGate, { ...NO_GAP, apart: false, hone: 0 });
    expect(pairs(alone).length).toBeGreaterThan(0);
    expect(alone.gates.every((row) => row.cuts === 0)).toBe(true);

    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, NO_GAP);
    expect(pairs(result)).toEqual([]);
    for (const row of result.gates) {
      expect(row.overlap).toBe(0);
      expect(isSimplePolygon(row.outline.after)).toBe(true);
    }
    expect(result.gates.some((row) => row.cuts > 0)).toBe(true);
    // A gap is left between every two gates of a plane: at least a cell of the image between their outlines.
    const toSegment = (p: Vertex, a: Vertex, b: Vertex) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
    };
    const between = (a: Vertex[], b: Vertex[]) => Math.min(...a.flatMap((p) => b.map((q, k) => toSegment(p, q, b[(k + 1) % b.length]))), ...b.flatMap((p) => a.map((q, k) => toSegment(p, q, a[(k + 1) % a.length]))));
    for (const plane of result.planes) {
      const cell = Math.min(plane.image!.cellX, plane.image!.cellY);
      const rows = plane.gateIds.map((id) => result.gates.find((g) => g.gateId === id)!);
      for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) expect(between(rows[i].outline.after, rows[j].outline.after)).toBeGreaterThan(0.99 * cell);
    }
    // The cut is between the events of the two gates: the samples keep their events.
    const cut = score(tree, withProposed(result), sample, truth), uncut = score(tree, withProposed(alone), sample, truth);
    expect(cut.least).toBeGreaterThan(0.99);
    for (let k = 0; k < cut.f1.length; k++) expect(cut.f1[k]).toBeGreaterThanOrEqual(uncut.f1[k] - 0.005);
    expect(cut.shared).toBe(0);
  });

  it("leave at least the gap between any two gates of a plane, at the cost of few events", () => {
    // The least distance between two outlines: from each vertex of one to each edge of the other.
    const toEdge = (p: [number, number], a: [number, number], b: [number, number]) => {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
    };
    const apart = (one: [number, number][], two: [number, number][]) => {
      let d = Infinity;
      for (const [from, to] of [[one, two], [two, one]]) for (const p of from) for (let k = 0; k < to.length; k++) d = Math.min(d, toEdge(p, to[k], to[(k + 1) % to.length]));
      return d;
    };
    const without = score(tree, withProposed(refineBarcodeGates(tree, sample, all, scheme, everyGate, NO_GAP)), sample, truth);
    for (const gap of [REFINE_DEFAULTS.gap, 0.4]) {
      const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, { gap });
      for (const plane of scheme.planes) {
        const rows = plane.gateIds.map((id) => result.gates.find((g) => g.gateId === id)!);
        for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
          if (rows[i].status !== "moved" && rows[j].status !== "moved") continue;
          expect(apart(rows[i].outline.after, rows[j].outline.after), `${rows[i].gateId} ${rows[j].gateId} at ${gap}`).toBeGreaterThanOrEqual(gap - 1e-9);
        }
      }
      // Two of this file's channels are weak (positives near 2.0 and 1.7), so the events between
      // the two sets that the gap leaves out are a sample's: at the default, under 1.5% of F1.
      if (gap === REFINE_DEFAULTS.gap) {
        const after = score(tree, withProposed(result), sample, truth);
        expect(after.least).toBeGreaterThan(without.least - 0.015);
        expect(after.shared).toBeLessThanOrEqual(without.shared);
      }
    }
  });

  it("cut a rectangle back by moving the side that faces its neighbour", () => {
    // The two gates of the plane of one barcode as rectangles around the template's polygons, left
    // where they are (no reach), the positive gate's lower side first set one display unit lower
    // so that it lies over the negative gate.
    const plane = scheme.planes.find((p) => p.gateIds.length === 2)!;
    const bounds = (id: string): PolyRectGate => {
      const g = tree.gates[id] as PolyRectGate, xs = g.vertices.map((v) => v[0]), ys = g.vertices.map((v) => v[1]);
      return { ...g, gate_type: "rectangle", vertices: [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]] };
    };
    const [first, second] = plane.gateIds.map(bounds);
    const positive = first.name.endsWith("+") ? first : second, negative = positive === first ? second : first;
    const channel = Object.keys(scheme.states[positive.gate_id])[0];
    const axis = positive.x_channel === channel ? 0 : 1;
    const lowered = sample.displayToGate(positive, channel, sample.gateToDisplay(positive, channel, positive.vertices[0][axis]) - 1);
    const wide: PolyRectGate = { ...positive, vertices: [positive.vertices[0].map((c, k) => (k === axis ? lowered : c)) as Vertex, positive.vertices[1]] };
    const overlapping: RefineTree = { ...tree, gates: { ...tree.gates, [negative.gate_id]: negative, [positive.gate_id]: wide } };
    const still = { reach: 0, edges: false, hone: 0 };
    const alone = refineBarcodeGates(overlapping, sample, all, scheme, plane.gateIds, { ...still, apart: false });
    expect(alone.gates.every((row) => row.status === "kept" && row.overlap > 0)).toBe(true);

    const result = refineBarcodeGates(overlapping, sample, all, scheme, plane.gateIds, still);
    for (const row of result.gates) {
      expect(row.overlap).toBe(0);
      expect(row.gate.gate_type).toBe("rectangle");
      expect((row.gate as PolyRectGate).vertices).toHaveLength(2);
    }
    const cut = result.gates.find((row) => row.gateId === positive.gate_id)!;
    expect(cut.cuts).toBe(1);
    // Only the side that faced the neighbour has moved, and it has moved up.
    const moved = cut.gate as PolyRectGate;
    for (const v of [0, 1]) for (const k of [0, 1]) {
      if (v === 0 && k === axis) expect(moved.vertices[v][k]).toBeGreaterThan(lowered);
      else expect(moved.vertices[v][k]).toBe(wide.vertices[v][k]);
    }
    expect(outlinesOverlap(result.gates[0].outline.after, result.gates[1].outline.after)).toBe(false);
  });

  it("reach no further than a few cells beyond their own events along a barcode channel, but on an axis they lie along", () => {
    // The template's gates start at -0.6 and end at 8.5; the events lie between 0 and about 4.
    const loose = refineBarcodeGates(tree, sample, all, scheme, everyGate, { ...NO_GAP, hone: 0, apart: false });
    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, NO_GAP);
    let below = 0, above = 0;
    for (const plane of scheme.planes) {
      const image = result.planes.find((p) => p.x === plane.x && p.y === plane.y)!.image!;
      for (const id of plane.gateIds) {
        const row = result.gates.find((g) => g.gateId === id)!, was = loose.gates.find((g) => g.gateId === id)!;
        const state = scheme.states[id];
        ([[plane.x, 0, image.x0, image.cellX, image.nx], [plane.y, 1, image.y0, image.cellY, image.ny]] as const).forEach(([channel, k, from, cell, cells]) => {
          if (!(channel in state)) return;
          const least = Math.min(...row.outline.after.map((v) => v[k])), most = Math.max(...row.outline.after.map((v) => v[k]));
          // The image starts half a cell below the least event of the parent and ends half a cell above the greatest;
          // a gate that holds the negative side of the channel starts the default distance below zero.
          if (state[channel] === false) expect(least).toBeCloseTo(-REFINE_BELOW_ZERO, 9);
          else expect(least).toBeGreaterThanOrEqual(from - 3 * cell);
          expect(most).toBeLessThanOrEqual(from + (cells + 3) * cell);
          if (Math.min(...was.outline.after.map((v) => v[k])) < from - 3 * cell) below++;
          if (Math.max(...was.outline.after.map((v) => v[k])) > from + (cells + 3) * cell) above++;
        });
        // Drawn in, unless its only edges that could move were already near its events (the band of one barcode, whose low edge lies on the axis).
        expect(row.honed || row.steps.some((s) => s.step === "axes")).toBe(true);
      }
    }
    // Left in the template's shape, gates reach below the least event and above the greatest.
    expect(below).toBeGreaterThan(3);
    expect(above).toBeGreaterThan(3);
    // Nothing the samples hold is lost by it.
    const trimmed = score(tree, withProposed(result), sample, truth), untrimmed = score(tree, withProposed(loose), sample, truth);
    for (let k = 0; k < trimmed.f1.length; k++) expect(trimmed.f1[k]).toBeGreaterThanOrEqual(untrimmed.f1[k] - 0.005);
  });

  it("keep the template's edges as they are drawn in: the double negative gate keeps its cut corner", () => {
    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate);
    const area = (outline: Vertex[]) => Math.abs(outline.reduce((sum, p, k) => { const q = outline[(k + 1) % outline.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    for (const plane of scheme.planes.filter((p) => p.gateIds.length === 4)) {
      const row = result.gates.find((g) => plane.gateIds.includes(g.gateId) && Object.values(scheme.states[g.gateId]).every((positive) => !positive))!;
      expect(row.honed).toBe(true);
      const outline = row.outline.after;
      expect(outline.length).toBeGreaterThanOrEqual(5);
      // An edge that faces up and to the right, away from both axes.
      const signed = outline.reduce((sum, p, k) => { const q = outline[(k + 1) % outline.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0);
      const facing = outline.map((p, k) => {
        const q = outline[(k + 1) % outline.length], length = Math.hypot(q[0] - p[0], q[1] - p[1]);
        return [(Math.sign(signed) * (q[1] - p[1])) / length, (-Math.sign(signed) * (q[0] - p[0])) / length];
      });
      expect(facing.some(([a, b]) => a > 0.3 && b > 0.3)).toBe(true);
      expect(area(outline)).toBeLessThan(0.6 * area(row.outline.before));
    }
  });

  it("draw the gates in further the higher the honing, and not at all at none", () => {
    const area = (outline: Vertex[]) => Math.abs(outline.reduce((sum, p, k) => { const q = outline[(k + 1) % outline.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    const plane = scheme.planes.find((p) => p.gateIds.length === 4)!;
    const total = (hone: number) => {
      const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, { hone, apart: false, edges: false });
      if (hone === 0) expect(result.gates.some((row) => row.honed)).toBe(false);
      return plane.gateIds.reduce((sum, id) => sum + area(result.gates.find((g) => g.gateId === id)!.outline.after), 0);
    };
    const [none, some, most] = [0, 0.3, 1].map(total);
    expect(some).toBeLessThan(none);
    expect(most).toBeLessThan(some);
  });

  it("set the edge along each axis a gate lies along straight, below zero, and holding the events at exactly zero", () => {
    // Zero counts: half of every negative value is exactly zero, piled on the axes.
    const piled = pooledFile(29, 0.5);
    const piledTree = importedTree(piled.sample);
    const piledScheme = barcodeSchemeUnder(piledTree, piledTree.root_population_id, piled.sample)!;
    const ids = Object.keys(piledScheme.states);
    const below = 0.3;
    for (const settings of [{ ...NO_GAP, belowZero: below }, { ...NO_GAP, belowZero: below, hone: 1 }, { ...NO_GAP, belowZero: below, hone: 0, apart: false }]) {
      const result = refineBarcodeGates(piledTree, piled.sample, all, piledScheme, ids, settings);
      let axisEdges = 0;
      for (const plane of piledScheme.planes) for (const id of plane.gateIds) {
        const row = result.gates.find((g) => g.gateId === id)!, state = piledScheme.states[id], outline = row.outline.after;
        ([[plane.x, 0], [plane.y, 1]] as const).forEach(([channel, k]) => {
          const least = Math.min(...outline.map((v) => v[k]));
          if (state[channel] !== false) {
            // A gate that holds the positive side keeps clear of the axis.
            if (channel in state) expect(least).toBeGreaterThan(0);
            return;
          }
          // An edge exactly along the axis, at the distance below zero: two vertices on it, every other vertex above it.
          expect(least).toBeCloseTo(-below, 12);
          const on = outline.filter((v) => Math.abs(v[k] + below) < 1e-9);
          expect(on.length).toBeGreaterThanOrEqual(2);
          const ends = on.map((v) => v[1 - k]);
          expect(Math.max(...ends) - Math.min(...ends)).toBeGreaterThan(0.5);
          axisEdges++;
        });
      }
      // Each four-gate plane: "--" on both axes, "-+" and "+-" on one; the plane of one barcode: its "-" gate.
      expect(axisEdges).toBe(2 * 4 + 1);
      // The events at exactly zero on a channel that a sample is negative for are inside that sample's gates.
      const gates = { ...piledTree.gates };
      for (const g of result.gates) gates[g.gateId] = g.gate;
      const masks = memberships(piledTree, gates, piled.sample);
      const columns = [0, 1, 2, 3, 4].map((c) => piled.sample.fcs.columns[c]);
      piledScheme.samples.forEach((s) => {
        const k = Number(s.name.slice(1)) - 1;
        let zeros = 0, held = 0;
        for (let i = 0; i < piled.truth.length; i++) {
          if (piled.truth[i] !== k || !columns.some((col, c) => !CODES[k].includes(c) && col[i] === 0)) continue;
          zeros++;
          held += masks[s.populationId][i];
        }
        expect(zeros).toBeGreaterThan(500);
        expect(held / zeros).toBeGreaterThan(0.98);
      });
      // Kept apart, no event lies in two gates of a plane.
      if (!("apart" in settings) || settings.apart !== false) for (const row of result.gates) expect(row.overlap).toBe(0);
    }
    // At the default distance, the edges lie where the import's default template draws its wedges' axis edges.
    expect(REFINE_BELOW_ZERO).toBe(-Math.min(...DEFAULT_BARCODE_TEMPLATE.states["+-"].map((v) => v[1])));
    expect(REFINE_BELOW_ZERO).toBe(-Math.min(...DEFAULT_BARCODE_TEMPLATE.states["-+"].map((v) => v[0])));
  });

  it("set an edge along an axis by carrying the edges beside it on to the axis", () => {
    // A slanted left side, from (0.3, 0) up to (0.1, 2): replaced by x = -0.4, the top and bottom edges carried on.
    const shape: Vertex[] = [[0.3, 0], [3, 0], [3, 2], [0.1, 2]];
    expect(alongAxis(shape, 0, -0.4)).toEqual([[3, 0], [3, 2], [-0.4, 2], [-0.4, 0]]);
    // A corner cut off at the bottom right stays; the bottom moves down to the axis.
    const cornered: Vertex[] = [[0, 0.5], [2, 0.5], [3, 1.5], [3, 3], [0, 3]];
    const down = alongAxis(cornered, 1, -0.4)!;
    expect(down.filter((v) => v[1] === -0.4)).toHaveLength(2);
    expect(down.some(([x, y]) => x === 3 && y === 1.5)).toBe(true);
    // Already on the axis: the same outline.
    expect(alongAxis([[-0.4, 0], [2, 0], [2, 2], [-0.4, 2]], 0, -0.4)).toEqual([[2, 0], [2, 2], [-0.4, 2], [-0.4, 0]]);
  });

  it("record the outline after each step that changed a gate, in the order the steps ran", () => {
    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate);
    const seen = new Set<string>();
    for (const row of result.gates) {
      const order = row.steps.map((s) => REFINE_STEPS.indexOf(s.step));
      expect(order).toEqual(order.slice().sort((a, b) => a - b));
      if (row.status === "moved") expect(row.steps[row.steps.length - 1].outline).toEqual(row.outline.after);
      else expect(row.steps).toEqual([]);
      for (const s of row.steps) seen.add(s.step);
    }
    expect([...seen].sort()).toEqual(["apart", "axes", "edges", "honed", "moved"]);
  });

  it("keep the number of vertices of every gate that is neither honed, cut back nor set on an axis, and no outline crosses itself", () => {
    const result = refineBarcodeGates(tree, sample, all, scheme, everyGate, { apart: false, hone: 0 });
    for (const row of result.gates) {
      if (!row.steps.some((s) => s.step === "axes")) expect((row.gate as PolyRectGate).vertices).toHaveLength((tree.gates[row.gateId] as PolyRectGate).vertices.length);
      expect(isSimplePolygon(row.outline.after)).toBe(true);
    }
  });

  it("leave a gate alone when too few events are given to its samples", () => {
    const few = new Uint8Array(sample.fcs.nEvents);
    for (let i = 0; i < 10; i++) few[i * PER_SAMPLE] = 1;
    const result = refineBarcodeGates(tree, sample, few, scheme, everyGate);
    for (const row of result.gates) expect(row.status).toBe("kept");
    expect(result.gates.some((row) => row.reason === "few-events")).toBe(true);
  });
});

describe("the barcode gates of a tree refined on one file", () => {
  // Six negative values in ten exactly zero, as zero counts are in a mass cytometry file.
  const { sample, truth } = pooledFile(23, 0.6);
  const imported = importedTree(sample);
  const dna = sample.channels.find((c) => c.marker === "103Rh_DNA")!.key;
  const x = sample.channels.find((c) => c.marker === "113In_CD45")!.key;
  // An ordinary gate beside the scheme's samples: one more child of the root, not of the scheme.
  const other: PolyRectGate = { gate_id: "g-other", name: "CD45_positive", gate_type: "polygon", x_channel: x, y_channel: dna, vertices: [[50, 10], [5000, 10], [5000, 5e5], [50, 5e5]], color: "#3366cc", label_offset: [0, 0] };
  const root = imported.populations[imported.root_population_id];
  const tree: RefineTree = {
    ...imported,
    gates: { ...imported.gates, [other.gate_id]: other },
    populations: {
      ...imported.populations,
      [root.population_id]: { ...root, children: [...root.children, "p-other"] },
      "p-other": { population_id: "p-other", name: "CD45_positive", gate_refs: [{ gate_id: other.gate_id, include: true }], gate_logic: "and", parent_id: root.population_id, children: [], event_count: null, percent_of_parent: null },
    },
  };
  const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;

  it("offers the scheme's gates by plane, and no other gate", () => {
    const groups = refineGroups(tree, sample);
    expect(groups).toHaveLength(1);
    expect(groups[0].parentId).toBe(tree.root_population_id);
    const offered = groups[0].planes.flatMap((p) => p.gateIds);
    expect(offered.slice().sort()).toEqual(Object.keys(scheme.states).sort());
    expect(offered).not.toContain(other.gate_id);
    expect(groups[0].planes.map((p) => p.gateIds.length).sort()).toEqual([2, 4, 4]);
  });

  it("proposes the scheme's gates as refineBarcodeGates does, and leaves an ordinary gate named with them as it is", () => {
    const ids = Object.keys(scheme.states);
    const result = refineTree(tree, sample, { [tree.root_population_id]: [...ids, other.gate_id] }, NO_GAP);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].parentEvents).toBe(5500);
    expect(result.proposed[other.gate_id]).toBeUndefined();
    const direct = refineBarcodeGates(tree, sample, new Uint8Array(5500).fill(1), scheme, ids, NO_GAP);
    for (const row of direct.gates) {
      if (row.status === "moved") expect(result.proposed[row.gateId]).toEqual(row.gate);
      else expect(result.proposed[row.gateId]).toBeUndefined();
    }
    // Every sample, counted from the events, holds close to the 700 events drawn for it.
    const after = score(tree, { ...tree.gates, ...result.proposed }, sample, truth);
    const before = score(tree, tree.gates, sample, truth);
    expect(before.least).toBeLessThan(0.8);
    expect(after.least).toBeGreaterThan(0.98);
    expect(after.shared).toBe(0);
    const masks = memberships(tree, { ...tree.gates, ...result.proposed }, sample);
    for (const s of scheme.samples) {
      let held = 0;
      for (let i = 0; i < 5500; i++) held += masks[s.populationId][i];
      expect(held).toBeGreaterThan(680);
      expect(held).toBeLessThan(720);
    }
  });

  it("proposes nothing when no gate is chosen", () => {
    expect(refineTree(tree, sample, {})).toEqual({ groups: [], proposed: {} });
  });
});

describe("the barcode gates refined on several files pooled", () => {
  // Three files that follow one tree, their positives 0, 0.2 and 0.4 higher from file to file
  // (the browser check's case): fitted on the first alone, a sample of the third lost events.
  const files = [0, 0.2, 0.4].map((lift, f) => pooledFile(41 + f, 0.5, lift + 0.4));
  const tree = importedTree(files[0].sample);
  const ids = Object.keys(barcodeSchemeUnder(tree, tree.root_population_id, files[0].sample)!.states);
  const chosen = { [tree.root_population_id]: ids };
  /** Each file's sample populations' events under the gates. */
  const held = (gates: Record<string, Gate>) => files.map(({ sample }) => {
    const masks = memberships(tree, gates, sample);
    const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
    return scheme.samples.map((s) => masks[s.populationId].reduce((a, b) => a + b, 0));
  });

  it("concatenates the files' events, file after file", () => {
    const pooled = pooledSample(files.map((f) => f.sample));
    expect(pooled.segments).toEqual([0, 5500, 11000, 16500]);
    const key = files[0].sample.channels.find((c) => c.marker === "113In_CD45")!.key;
    const column = pooled.displayColumn(pooled.index(key)!);
    expect(column).toHaveLength(16500);
    expect(column[5500 + 7]).toBe(files[1].sample.displayColumn(files[1].sample.index(key)!)[7]);
  });

  it("keeps every sample of every file near its 700 events, where fitting on the first file alone did not", () => {
    const imported = held(tree.gates);
    const alone = held({ ...tree.gates, ...refineTree(tree, files[0].sample, chosen).proposed });
    const others = files.slice(1).map((f) => ({ sample: f.sample, tree }));
    const result = refineTree(tree, files[0].sample, chosen, {}, undefined, others);
    expect(result.groups[0].parentEvents).toBe(16500);
    const pooled = held({ ...tree.gates, ...result.proposed });
    // Imported: 429 to 703 per sample over the three files. Fitted on the first file alone: the
    // first file 697 to 700, the third 628 to 681. Pooled: 697 to 700 in every file.
    expect(Math.min(...imported.flat())).toBeLessThan(600);
    expect(Math.min(...alone[2])).toBeLessThan(660);
    for (const file of pooled) for (const count of file) {
      expect(count).toBeGreaterThanOrEqual(680);
      expect(count).toBeLessThanOrEqual(720);
    }
    for (let k = 0; k < 7; k++) expect(pooled[2][k]).toBeGreaterThanOrEqual(alone[2][k] - 2);
  });
});

function importedTreeGate(tree: RefineTree, id: string): Gate {
  return tree.gates[id];
}

describe("the gates of a plane beside a state no sample uses", () => {
  // A plane drawn with all four gates, as a template's quadrants draw them, where no sample is
  // positive for both channels: three populations (low and low, high on the first, high on the
  // second) and an empty double positive corner with its gate. The negatives spread well above zero,
  // so the gates beside the corner have room to grow over its gate (David's 116 by 112 plane,
  // 2026-12-16: the refined gates were stretched over the double positive gate).
  const channels = [["Cd112Di", "112Cd_CD45", 3.4], ["Cd116Di", "116Cd_CD45", 3.6], ["In113Di", "113In_CD45", 3.0], ["In115Di", "115In_CD45", 3.2]] as const;
  // Five samples, each with two of the four channels, none with both 112Cd and 116Cd; a sixth, 112Cd and 116Cd, only to draw the corner's gate.
  const codes = [[0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [0, 1]];
  const perSample = 1500, samples = 5, n = samples * perSample;
  const table = ["# plane: 116Cd x 112Cd", "# plane: 115In x 113In", "name,file_name,112Cd,116Cd,113In,115In",
    ...codes.map((code, k) => `S${k + 1},S${k + 1}.fcs,${[0, 1, 2, 3].map((c) => (code.includes(c) ? 1 : 0)).join(",")}`)].join("\n");
  const random = seededRandom(1);
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
  const columns = channels.map(() => new Float32Array(n));
  const truth = new Int16Array(n);
  for (let k = 0, i = 0; k < samples; k++) for (let e = 0; e < perSample; e++, i++) {
    truth[i] = k;
    for (let c = 0; c < 4; c++) {
      const shown = codes[k].includes(c) ? channels[c][2] + 0.35 * normal() : random() < 0.5 ? 0 : 0.1 + 0.8 * Math.abs(normal());
      columns[c][i] = 5 * Math.sinh(shown);
    }
  }
  const fcs: FcsFile = { version: "FCS3.1", nEvents: n, instrument: "cytof", keywords: {}, channels: channels.map((c, index) => ({ index, name: c[0], marker: c[1], bits: 32, range: 100_000 })), columns, spillover: null };
  const sample = new Sample(fcs);
  const built = buildBarcodeGating(resolveBarcodeScheme(parseBarcodeTable(table), sample.channels), DEFAULT_BARCODE_TEMPLATE, sample.arcsinhCofactor);
  // The sixth sample's population taken away: its gate stays, used by no sample.
  const populations: PopulationMap = structuredClone(built.populations);
  const sixth = Object.values(populations).find((p) => p.name === "S6")!;
  populations[sixth.parent_id!].children = populations[sixth.parent_id!].children.filter((id) => id !== sixth.population_id);
  delete populations[sixth.population_id];
  const tree: RefineTree = { gates: built.gates, populations, root_population_id: built.root_population_id };
  const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
  const corner = Object.values(tree.gates).find((g) => g.name === "112+116+")!;
  const plane = scheme.planes.find((p) => p.unused.length > 0)!;
  const all = new Uint8Array(n).fill(1);
  const result = refineBarcodeGates(tree, sample, all, scheme, Object.keys(scheme.states));
  const frame = result.planes.find((p) => p.x === plane.x && p.y === plane.y)!.image!;
  const cornerOutline = gateOutline(corner, sample, corner.x_channel !== plane.x, frame);
  const rowOf = (id: string) => result.gates.find((g) => g.gateId === id)!;

  it("keeps the double positive gate in the scheme's plane as a gate no sample uses", () => {
    expect(plane.unused).toEqual([corner.gate_id]);
    expect(plane.gateIds.map((id) => tree.gates[id].name).sort()).toEqual(["112+116-", "112-116+", "112-116-"]);
    expect(scheme.states[corner.gate_id]).toBeUndefined();
    const group = refineGroups(tree, sample)[0];
    expect(group.planes.find((p) => p.x === plane.x && p.y === plane.y)!.unused).toEqual([corner.gate_id]);
  });

  it("leaves the double positive gate as it is, and says why", () => {
    const row = rowOf(corner.gate_id);
    expect(row.status).toBe("kept");
    expect(row.reason).toBe("unused");
    expect(row.gate).toBe(corner);
    expect(row.outline.before.length).toBeGreaterThanOrEqual(3);
    expect(result.planes.find((p) => p.x === plane.x)!.unused).toEqual([corner.gate_id]);
  });

  it("keeps every refined gate off the double positive gate and off one another", () => {
    // As before the fix: the scheme blind to the corner's gate, and the gates beside it are moved over it.
    const blind = refineBarcodeGates(tree, sample, all, { ...scheme, planes: scheme.planes.map((p) => ({ ...p, unused: [] })) }, Object.keys(scheme.states));
    const over = plane.gateIds.filter((id) => outlinesOverlap(blind.gates.find((g) => g.gateId === id)!.outline.after, cornerOutline));
    expect(over.map((id) => tree.gates[id].name).sort()).toEqual(["112+116-", "112-116+"]);
    for (const id of plane.gateIds) {
      expect(rowOf(id).status).toBe("moved");
      expect(outlinesOverlap(rowOf(id).outline.after, cornerOutline), tree.gates[id].name).toBe(false);
      expect(rowOf(id).overlap).toBe(0);
    }
    for (let i = 0; i < plane.gateIds.length; i++) for (let j = i + 1; j < plane.gateIds.length; j++) {
      expect(outlinesOverlap(rowOf(plane.gateIds[i]).outline.after, rowOf(plane.gateIds[j]).outline.after)).toBe(false);
    }
  });

  it("holds each population in its gate, the events drawn inside each outline being those counted", () => {
    const gates = { ...tree.gates };
    for (const row of result.gates) gates[row.gateId] = row.gate;
    const masks = memberships(tree, gates, sample);
    for (const s of scheme.samples) {
      const k = Number(s.name.slice(1)) - 1;
      let held = 0, own = 0;
      for (let i = 0; i < n; i++) if (masks[s.populationId][i]) { held++; if (truth[i] === k) own++; }
      // 0.98 with the template's axis edges at -0.4 (-0.5 for the double negative's left side); with
      // them at -0.2 (BARCODE_BELOW_ZERO, 2026-12-16) the double negative starts elsewhere and S5,
      // the double negative here, whose negatives spread to about 2.5, keeps 97.6%.
      expect(own / perSample, s.name).toBeGreaterThan(0.97);
      expect(own / held, s.name).toBeGreaterThan(0.99);
    }
    // Drawn and counted: the events inside each outline as drawn, in display units, against the
    // gate's own mask as the engine counts it. None of the corner's gate's events are counted in another.
    const x = sample.displayColumn(sample.index(plane.x)!), y = sample.displayColumn(sample.index(plane.y)!);
    const inside = (px: number, py: number, outline: readonly Vertex[]) => {
      let within = false;
      for (let a = 0, b = outline.length - 1; a < outline.length; b = a++) {
        const [ax, ay] = outline[a], [bx, by] = outline[b];
        if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) within = !within;
      }
      return within;
    };
    const cornerMask = getGateMask(corner, sample.gatingDataFor(corner));
    for (const id of plane.gateIds) {
      const row = rowOf(id), mask = getGateMask(row.gate, sample.gatingDataFor(row.gate));
      let drawn = 0, counted = 0, shared = 0;
      for (let i = 0; i < n; i++) {
        if (inside(x[i], y[i], row.outline.after)) drawn++;
        if (mask[i]) { counted++; if (cornerMask[i]) shared++; }
      }
      expect(counted, tree.gates[id].name).toBe(row.after);
      expect(Math.abs(drawn - counted), tree.gates[id].name).toBeLessThanOrEqual(Math.ceil(0.001 * counted));
      expect(shared).toBe(0);
    }
  });
});
