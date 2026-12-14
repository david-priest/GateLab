// @vitest-environment jsdom
//
// "Save hierarchy CSV…" on a debarcoding workspace writes the scheme form: the sample table, the
// barcode gates and the QC chain above the samples. A population drawn beneath a sample, or
// beside the chain, is not in it, and was skipped without a word, so re-importing the file lost
// it silently. It is now named in the notes; the rest of the file is unchanged and re-imports
// with the same events.
//
// Synthetic CyTOF events (194Pt, 195Pt, 145Nd, 149Sm), raw:
//   e0 (1, 1, 1, 1)  e1 (500, 1, 2, 2)  e2 (1, 500, 3, 3)  e3 (500, 500, 4, 4)  e4 (1, 1, 50, 50)
// Cells = raw rectangle 145Nd 0..10, 149Sm 0..10: e0..e3 (e4 is outside).
// Samples under Cells, plane 195Pt x 194Pt: D1 = 194-195- -> e0; D2 = 194+195- -> e1;
// D3 = 194-195+ -> e2; D4 = 194+195+ -> e3.
// Drawn beneath D1: CD4_positive, 145Nd asinh(x/5) >= 0.1 (raw >= 0.5): e0.
// Drawn beside the chain, under the root: Debris = 145Nd raw 20..100: e4.
import { describe, expect, it } from "vitest";
import { buildBarcodeGating, exportBarcodeScheme, parseBarcodeTable, resolveBarcodeScheme } from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE, learnBarcodeTemplate } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { linkChildToParent, newGateRef, newPopulation, type Gate, type PolyRectGate, type PopulationMap } from "./models";
import { Sample } from "./sample";

const fcs = (): FcsFile => ({
  version: "FCS3.0",
  nEvents: 5,
  instrument: "cytof",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "Pt194Di", marker: "194Pt_BC", bits: 32, range: 65536 },
    { index: 1, name: "Pt195Di", marker: "195Pt_BC", bits: 32, range: 65536 },
    { index: 2, name: "Nd145Di", marker: "145Nd_CD4", bits: 32, range: 65536 },
    { index: 3, name: "Sm149Di", marker: "149Sm_CD8", bits: 32, range: 65536 },
  ],
  columns: [
    Float32Array.from([1, 500, 1, 500, 1]),
    Float32Array.from([1, 1, 500, 500, 1]),
    Float32Array.from([1, 2, 3, 4, 50]),
    Float32Array.from([1, 2, 3, 4, 50]),
  ],
});

const SCHEME = [
  "# gate: Cells | rectangle | 145Nd x 149Sm | raw | x 0..10 | y 0..10",
  "# population: Cells = Cells",
  "# samples under: Cells",
  "name,194Pt,195Pt",
  "D1,0,0",
  "D2,1,0",
  "D3,0,1",
  "D4,1,1",
  "",
].join("\n");

function membershipByName(gates: Record<string, Gate>, populations: PopulationMap, root: string, sample: Sample): Record<string, number[]> {
  const copy = structuredClone(populations);
  const { masks } = applyGatingStrategy(gates, copy, root, sample.gateAssayData());
  return Object.fromEntries(Object.values(copy).map((p) => [p.name, Array.from(masks[p.population_id])]));
}

describe("barcode scheme save: populations the scheme cannot carry", () => {
  it("names the population beneath a sample and the one beside the chain, and writes the rest unchanged", () => {
    const sample = new Sample(fcs());
    const [, , nd145, sm149] = sample.channels.map((c) => c.key);
    const scheme = resolveBarcodeScheme(parseBarcodeTable(SCHEME), sample.channels);
    expect(scheme.problems).toEqual([]);
    const template = { ...DEFAULT_BARCODE_TEMPLATE, qc: [] };
    const built = buildBarcodeGating(scheme, template, sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    const cd4: PolyRectGate = {
      gate_id: "cd4", name: "CD4gate", gate_type: "rectangle", x_channel: nd145, y_channel: sm149,
      vertices: [[0.1, -1], [9, -1], [9, 9], [0.1, 9]], space: "display",
      transforms: { [nd145]: { kind: "asinh", cofactor: 5 }, [sm149]: { kind: "asinh", cofactor: 5 } },
      color: "#000000", label_offset: null,
    };
    const debris: PolyRectGate = {
      gate_id: "debris", name: "DebrisGate", gate_type: "rectangle", x_channel: nd145, y_channel: sm149,
      vertices: [[20, 0], [100, 0], [100, 100], [20, 100]], space: "raw", color: "#000000", label_offset: null,
    };
    const gates = { ...built.gates, cd4, debris };
    const d1 = Object.values(built.populations).find((p) => p.name === "D1")!;
    const sub = newPopulation("CD4_positive", [newGateRef("cd4")], d1.population_id, "and");
    const side = newPopulation("Debris", [newGateRef("debris")], built.root_population_id, "and");
    let populations: PopulationMap = { ...built.populations, [sub.population_id]: sub, [side.population_id]: side };
    populations = linkChildToParent(populations, sub.population_id, d1.population_id);
    populations = linkChildToParent(populations, side.population_id, built.root_population_id);

    const before = membershipByName(gates, populations, built.root_population_id, sample);
    expect(before).toMatchObject({ Cells: [1, 1, 1, 1, 0], D1: [1, 0, 0, 0, 0], D2: [0, 1, 0, 0, 0], D3: [0, 0, 1, 0, 0], D4: [0, 0, 0, 1, 0], CD4_positive: [1, 0, 0, 0, 0], Debris: [0, 0, 0, 0, 1] });

    const learned = learnBarcodeTemplate(Object.values(gates), sample.arcsinhCofactor, "test", populations, built.root_population_id, sample)!;
    expect(learned.qcNames).toEqual(["Cells"]);
    const out = exportBarcodeScheme(Object.values(gates), populations, built.root_population_id, learned, {}, "test", sample);
    expect(out.nSamples).toBe(4);
    expect(out.notes).toEqual([
      "Left out 2 population(s) the scheme cannot carry, as it holds only the sample rows and the QC populations above them: CD4_positive, Debris.",
    ]);

    // What the file does carry comes back with the same events.
    const again = resolveBarcodeScheme(parseBarcodeTable(out.csv), sample.channels);
    expect(again.problems).toEqual([]);
    const rebuilt = buildBarcodeGating(again, template, sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    const after = membershipByName(rebuilt.gates, rebuilt.populations, rebuilt.root_population_id, sample);
    expect(after).toEqual({ "All Events": [1, 1, 1, 1, 1], Cells: [1, 1, 1, 1, 0], D1: [1, 0, 0, 0, 0], D2: [0, 1, 0, 0, 0], D3: [0, 0, 1, 0, 0], D4: [0, 0, 0, 1, 0] });
  });

  it("adds no note when the workspace is the samples and their chain alone", () => {
    const sample = new Sample(fcs());
    const scheme = resolveBarcodeScheme(parseBarcodeTable(SCHEME), sample.channels);
    const built = buildBarcodeGating(scheme, { ...DEFAULT_BARCODE_TEMPLATE, qc: [] }, sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    const gates = Object.values(built.gates);
    const learned = learnBarcodeTemplate(gates, sample.arcsinhCofactor, "test", built.populations, built.root_population_id, sample)!;
    const out = exportBarcodeScheme(gates, built.populations, built.root_population_id, learned, {}, "test", sample);
    expect(out.nSamples).toBe(4);
    expect(out.notes).toEqual([]);
  });
});
