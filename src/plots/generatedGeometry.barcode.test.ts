// Generated gate geometry against the engine's membership (proposal B3): barcode planes.
//
// The table import places the template's barcode gates (engine/barcodeTemplate.ts,
// buildBarcodeGating): four state gates per plane of two barcode channels ("--", "+-", "-+",
// "++"), two per one-barcode plane drawn against a display channel. "Refine barcode gates"
// (refine/refineGates.ts) moves and reshapes them on the file and keeps the gates of a plane apart
// (its "apart" step and the 0.2 gap). Read with the engine's own getGateMask and
// applyGatingStrategy:
//   - disjoint: no event lies in two state gates of one plane, before and after refining; and
//     none of a dense grid of points over the plane either, so a file other than the one refined
//     on (a group member, the next plate) cannot put an event in two either;
//   - exhaustive over the scheme's states: every sample's code has its gate on every plane, and a
//     sample's population holds exactly the parent's events its gates hold together, so the
//     samples are disjoint and none is left out by the tree.
// The template's states leave gaps between them by design (the import's "Below zero" and the
// refine's gap), so exhaustive is over the states, not over the plane.
//
// Synthetic pooled files from a seeded generator, as refineGates.test.ts draws them: seven samples
// with two of five barcode channels each, unstained events and doublets, positives of seeded
// strength (some near the template's split at 1.5), a seeded share of the negatives exactly zero.

import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import type { Gate, PopulationMap } from "../engine/models";
import { applyGatingStrategy } from "../engine/populations";
import { Sample } from "../engine/sample";
import { barcodeSchemeUnder, refineBarcodeGates, type RefineScheme, type RefineTree } from "../refine/refineGates";
import { probeColumns } from "./drawnCounted";
import { rng, seeds } from "./generatedGeometry.testkit";

const CHANNELS = [
  { name: "In113Di", marker: "113In_CD45" },
  { name: "In115Di", marker: "115In_CD45" },
  { name: "Pt194Di", marker: "194Pt_CD45" },
  { name: "Pt195Di", marker: "195Pt_CD45" },
  { name: "Y89Di", marker: "89Y_CD45" },
  { name: "Rh103Di", marker: "103Rh_DNA" },
] as const;
const CODES: readonly (readonly number[])[] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 4], [2, 3], [3, 4]];
const TABLE = [
  "# plane: 115In x 113In",
  "# plane: 195Pt x 194Pt",
  "# plane: 103Rh(display) x 89Y",
  "name,file_name,113In,115In,194Pt,195Pt,89Y",
  ...CODES.map((code, k) => `S${k + 1},S${k + 1}.fcs,${[0, 1, 2, 3, 4].map((c) => (code.includes(c) ? 1 : 0)).join(",")}`),
].join("\n");
const PER_SAMPLE = 500, UNSTAINED = 200, DOUBLETS = 200;

/** A pooled file: arcsinh values drawn per sample at cofactor 5, from the seed. */
function pooledFile(seed: number): Sample {
  const r = rng(seed);
  const positive = CHANNELS.slice(0, 5).map(() => r.range(1.6, 3.6));
  const spread = r.range(0.15, 0.4);
  const zeros = r.pick([0, 0.3, 0.6]);
  const n = CODES.length * PER_SAMPLE + UNSTAINED + DOUBLETS;
  const columns = CHANNELS.map(() => new Float32Array(n));
  const write = (i: number, on: ReadonlySet<number>) => {
    for (let c = 0; c < 5; c++) {
      const shown = on.has(c) ? positive[c] + spread * r.normal() : r.u() < zeros ? 0 : 0.1 + 0.35 * Math.abs(r.normal());
      columns[c][i] = 5 * Math.sinh(shown);
    }
    columns[5][i] = 5 * Math.sinh(6 + 0.4 * r.normal());
  };
  let i = 0;
  for (const code of CODES) for (let e = 0; e < PER_SAMPLE; e++, i++) write(i, new Set(code));
  for (let e = 0; e < UNSTAINED; e++, i++) write(i, new Set());
  for (let e = 0; e < DOUBLETS; e++, i++) {
    const a = r.int(0, CODES.length - 1), b = (a + 1 + r.int(0, CODES.length - 2)) % CODES.length;
    write(i, new Set([...CODES[a], ...CODES[b]]));
  }
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "cytof", keywords: {}, spillover: null,
    channels: CHANNELS.map((c, index) => ({ index, name: c.name, marker: c.marker, bits: 32, range: 100_000 })),
    columns,
  };
  return new Sample(fcs);
}

function importedTree(sample: Sample): RefineTree {
  const scheme = resolveBarcodeScheme(parseBarcodeTable(TABLE), sample.channels);
  if (scheme.problems.length) throw new Error(scheme.problems.join("; "));
  const built = buildBarcodeGating(scheme, DEFAULT_BARCODE_TEMPLATE, sample.arcsinhCofactor);
  return { gates: built.gates, populations: built.populations, root_population_id: built.root_population_id };
}

/** A grid of raw points over a plane, -1 to 9 arcsinh units on each axis at cofactor 5. */
function planeGrid(steps = 161): { x: number[]; y: number[] } {
  const x: number[] = [], y: number[] = [];
  for (let a = 0; a < steps; a++) for (let b = 0; b < steps; b++) {
    x.push(5 * Math.sinh(-1 + (10 * a) / (steps - 1)));
    y.push(5 * Math.sinh(-1 + (10 * b) / (steps - 1)));
  }
  return { x, y };
}

/** Pairs of gates of one plane that share events of the sample, or points of the grid. */
function sharing(sample: Sample, scheme: RefineScheme, gates: Record<string, Gate>, seed: number, when: string): string[] {
  const out: string[] = [];
  const grid = planeGrid();
  for (const plane of scheme.planes) {
    const ids = [...plane.gateIds, ...plane.unused];
    const onEvents = ids.map((id) => getGateMask(gates[id], sample.gatingDataFor(gates[id])));
    const onGrid = ids.map((id) => getGateMask(gates[id], probeColumns(sample, gates[id], { [plane.x]: grid.x, [plane.y]: grid.y })));
    // Each gate covers some of the grid: the probe reads the gate in its own space.
    onGrid.forEach((m, k) => { if (!m.some((v) => v)) out.push(`seed=${seed} ${when}: ${gates[ids[k]].name} holds no grid point`); });
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      let events = 0, points = 0;
      for (let i = 0; i < onEvents[a].length; i++) if (onEvents[a][i] && onEvents[b][i]) events++;
      for (let i = 0; i < onGrid[a].length; i++) if (onGrid[a][i] && onGrid[b][i]) points++;
      if (events || points) out.push(`seed=${seed} ${when}: ${gates[ids[a]].name} and ${gates[ids[b]].name} share ${events} events and ${points} of ${grid.x.length} grid points`);
    }
  }
  return out;
}

/** Each sample's population holds exactly the events all its gates hold; the samples are disjoint. */
function exhaustive(sample: Sample, tree: RefineTree, scheme: RefineScheme, gates: Record<string, Gate>, seed: number, when: string): string[] {
  const out: string[] = [];
  const populations: PopulationMap = {};
  for (const [id, p] of Object.entries(tree.populations)) populations[id] = { ...p, gate_refs: p.gate_refs.map((r) => ({ ...r })), children: p.children.slice() };
  const masks = applyGatingStrategy(gates, populations, tree.root_population_id, sample.gateAssayData()).masks;
  const parent = masks[scheme.parentId];
  const owner = new Int16Array(sample.fcs.nEvents).fill(-1);
  for (const [k, s] of scheme.samples.entries()) {
    // Every state a sample's code names has its gate on the plane of that channel.
    for (const plane of scheme.planes) {
      const coded = [plane.x, plane.y].filter((c) => c in s.code);
      if (!coded.length) continue;
      const mine = s.gateIds.filter((id) => plane.gateIds.includes(id));
      if (mine.length !== 1) out.push(`seed=${seed} ${when}: ${s.name} has ${mine.length} gates on the plane ${plane.x} x ${plane.y}`);
    }
    const gm = s.gateIds.map((id) => getGateMask(gates[id], sample.gatingDataFor(gates[id])));
    const pm = masks[s.populationId];
    let differ = 0, twice = 0;
    for (let i = 0; i < pm.length; i++) {
      const want = (parent ? parent[i] : 1) && gm.every((m) => m[i]) ? 1 : 0;
      if ((pm[i] ? 1 : 0) !== want) differ++;
      if (pm[i]) { if (owner[i] >= 0) twice++; owner[i] = k; }
    }
    if (differ) out.push(`seed=${seed} ${when}: ${s.name} holds ${differ} events otherwise than its gates together`);
    if (twice) out.push(`seed=${seed} ${when}: ${s.name} shares ${twice} events with another sample`);
  }
  return out;
}

describe("barcode planes: state gates disjoint, samples exhaustive over the scheme's states", () => {
  const SEEDS = seeds(6, 700);

  it("the imported template's gates are disjoint on every plane, on the events and on a grid over the plane", () => {
    const bad: string[] = [];
    for (const seed of SEEDS) {
      const sample = pooledFile(seed);
      const tree = importedTree(sample);
      const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample);
      if (!scheme) { bad.push(`seed=${seed}: no scheme under the root`); continue; }
      expect(scheme.planes).toHaveLength(3);
      bad.push(...sharing(sample, scheme, tree.gates, seed, "as imported"));
    }
    expect(bad).toEqual([]);
  });

  it("each sample of the imported scheme has its gate on every plane and holds exactly what its gates hold together", () => {
    const bad: string[] = [];
    for (const seed of SEEDS) {
      const sample = pooledFile(seed);
      const tree = importedTree(sample);
      const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
      expect(scheme.samples).toHaveLength(CODES.length);
      bad.push(...exhaustive(sample, tree, scheme, tree.gates, seed, "as imported"));
    }
    expect(bad).toEqual([]);
  });

  it("after Refine barcode gates at its defaults, the samples still hold exactly what their gates hold and share no event", () => {
    const bad: string[] = [];
    for (const seed of SEEDS) {
      const sample = pooledFile(seed);
      const tree = importedTree(sample);
      const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
      const all = new Uint8Array(sample.fcs.nEvents).fill(1);
      const result = refineBarcodeGates(tree, sample, all, scheme, Object.keys(scheme.states));
      const gates = { ...tree.gates };
      for (const row of result.gates) gates[row.gateId] = row.gate;
      bad.push(...exhaustive(sample, tree, scheme, gates, seed, "refined"));
    }
    expect(bad).toEqual([]);
  }, 120_000);

  it("after Refine barcode gates at its defaults and at Gap 0, the gates of a plane share no event and no grid point", () => {
    const bad: string[] = [];
    let moved = 0;
    for (const seed of SEEDS) {
      const sample = pooledFile(seed);
      const tree = importedTree(sample);
      const scheme = barcodeSchemeUnder(tree, tree.root_population_id, sample)!;
      const all = new Uint8Array(sample.fcs.nEvents).fill(1);
      for (const options of [{}, { gap: 0 }]) {
        const result = refineBarcodeGates(tree, sample, all, scheme, Object.keys(scheme.states), options);
        const gates = { ...tree.gates };
        for (const row of result.gates) gates[row.gateId] = row.gate;
        bad.push(...sharing(sample, scheme, gates, seed, `refined ${JSON.stringify(options)}`));
        moved += result.gates.filter((row) => row.status === "moved").length;
      }
    }
    expect(bad).toEqual([]);
    expect(moved, "gates the refine moved").toBeGreaterThan(SEEDS.length * 8);
  }, 120_000);
});
