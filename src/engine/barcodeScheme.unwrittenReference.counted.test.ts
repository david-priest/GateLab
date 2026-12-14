// @vitest-environment jsdom
//
// "Save hierarchy CSV" cannot write a quadrant gate. A population referring to one was written
// without that reference, and a population beneath one it left out was written naming a parent
// the file does not declare, which the reader puts under the population before it in the file:
// another branch. Both came back holding other events. Such a population is now left out with
// everything beneath it, and named in the notes, as an OR population already was.
//
// Synthetic events (X, Y): e0 (0.5, 0.5), e1 (1.5, 3.5), e2 (2.5, 0.5), e3 (3.5, 3.5).
// Gates, raw: Left = rectangle X 0..2, Y 0..10 -> e0, e1.
//             Quad = quadrant at (3, 2); Q2 (x+, y+) -> e3.
//             Top  = rectangle X 0..10, Y 2..10 -> e1, e3.
import { describe, expect, it } from "vitest";
import { buildBarcodeGating, exportHierarchyCsv, parseBarcodeTable, resolveBarcodeScheme } from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { linkChildToParent, newGateRef, newPopulation, newRootPopulation, type Gate, type PopulationMap } from "./models";
import { Sample } from "./sample";

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 4,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "X", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "Y", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([0.5, 1.5, 2.5, 3.5]), Float32Array.from([0.5, 3.5, 0.5, 3.5])],
});

function membershipByName(gates: Record<string, Gate>, populations: PopulationMap, root: string, sample: Sample): Record<string, number[]> {
  const copy = structuredClone(populations);
  const { masks } = applyGatingStrategy(gates, copy, root, sample.gateAssayData());
  return Object.fromEntries(Object.values(copy).map((p) => [p.name, Array.from(masks[p.population_id])]));
}

function drawnGates(sample: Sample, quadCenter: [number, number]): Record<string, Gate> {
  const [x, y] = sample.channels.map((c) => c.key);
  return {
    left: { gate_id: "left", name: "Left", gate_type: "rectangle", x_channel: x, y_channel: y, vertices: [[0, 0], [2, 0], [2, 10], [0, 10]], space: "raw", color: "#000000", label_offset: null },
    quad: { gate_id: "quad", name: "Quad", gate_type: "quadrant", x_channel: x, y_channel: y, center: quadCenter, space: "raw", color: "#000000", label_offset: null },
    top: { gate_id: "top", name: "Top", gate_type: "rectangle", x_channel: x, y_channel: y, vertices: [[0, 2], [10, 2], [10, 10], [0, 10]], space: "raw", color: "#000000", label_offset: null },
  };
}

function roundTrip(gates: Record<string, Gate>, populations: PopulationMap, root: string, sample: Sample) {
  const out = exportHierarchyCsv(Object.values(gates), populations, root, "test", { context: sample, cofactor: sample.arcsinhCofactor });
  const scheme = resolveBarcodeScheme(parseBarcodeTable(out.csv), sample.channels);
  expect(scheme.problems).toEqual([]);
  const rebuilt = buildBarcodeGating(scheme, { ...DEFAULT_BARCODE_TEMPLATE, qc: [] }, sample.arcsinhCofactor, { qc: true, channels: sample.channels });
  expect(rebuilt.qc.skipped).toEqual([]);
  return { out, after: membershipByName(rebuilt.gates, rebuilt.populations, rebuilt.root_population_id, sample) };
}

describe("hierarchy CSV: a population whose reference cannot be written", () => {
  it("is left out with the population beneath it, which no longer lands under another branch", () => {
    const sample = new Sample(fcs());
    const gates = drawnGates(sample, [3, 2]);
    const root = newRootPopulation(4);
    const left = newPopulation("Left_population", [newGateRef("left")], root.population_id, "and");
    const upper = newPopulation("Right_upper", [newGateRef("quad", true, 2)], root.population_id, "and");
    const cd4 = newPopulation("CD4_positive", [newGateRef("top")], upper.population_id, "and");
    let populations: PopulationMap = Object.fromEntries([root, left, upper, cd4].map((p) => [p.population_id, p]));
    populations = linkChildToParent(populations, left.population_id, root.population_id);
    populations = linkChildToParent(populations, upper.population_id, root.population_id);
    populations = linkChildToParent(populations, cd4.population_id, upper.population_id);

    const before = membershipByName(gates, populations, root.population_id, sample);
    expect(before).toEqual({ "All Events": [1, 1, 1, 1], Left_population: [1, 1, 0, 0], Right_upper: [0, 0, 0, 1], CD4_positive: [0, 0, 0, 1] });

    const { out, after } = roundTrip(gates, populations, root.population_id, sample);
    expect(out.nPopulations).toBe(1);
    expect(out.notes).toEqual([
      'Quad: a quadrant gate cannot be written as a "# gate:" line.',
      "Right_upper: its reference to Quad Q2 cannot be written, and the line without it would hold other events, so the population is left out.",
      "CD4_positive: it is beneath Right_upper, which was left out, so the population is left out.",
    ]);
    expect(out.csv.split("\n").filter((l) => l.startsWith("# population:"))).toEqual(["# population: Left_population < All Events = Left"]);
    // Before the fix CD4_positive came back under Left_population as Left AND Top: e1.
    expect(after).toEqual({ "All Events": [1, 1, 1, 1], Left_population: [1, 1, 0, 0] });
  });

  it("is left out rather than written as the AND of the gates that can be written", () => {
    const sample = new Sample(fcs());
    // Quad at (1, 2): Q1 (x-, y+) holds none of e0..e3 inside Left (x < 1 and y > 2).
    const gates = drawnGates(sample, [1, 2]);
    const root = newRootPopulation(4);
    const both = newPopulation("Left_upper_left", [newGateRef("left"), newGateRef("quad", true, 1)], root.population_id, "and");
    const top = newPopulation("Top_population", [newGateRef("top")], root.population_id, "and");
    let populations: PopulationMap = Object.fromEntries([root, both, top].map((p) => [p.population_id, p]));
    populations = linkChildToParent(populations, both.population_id, root.population_id);
    populations = linkChildToParent(populations, top.population_id, root.population_id);

    const before = membershipByName(gates, populations, root.population_id, sample);
    expect(before).toEqual({ "All Events": [1, 1, 1, 1], Left_upper_left: [0, 0, 0, 0], Top_population: [0, 1, 0, 1] });

    const { out, after } = roundTrip(gates, populations, root.population_id, sample);
    expect(out.notes).toContain("Left_upper_left: its reference to Quad Q1 cannot be written, and the line without it would hold other events, so the population is left out.");
    // Before the fix it was written as "= Left" and came back holding e0 and e1.
    expect(after).toEqual({ "All Events": [1, 1, 1, 1], Top_population: [0, 1, 0, 1] });
  });
});
