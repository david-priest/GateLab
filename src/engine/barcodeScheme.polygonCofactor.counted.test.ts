// @vitest-environment jsdom
//
// "Save hierarchy CSV" writes a polygon drawn at an arcsinh cofactor other than the file's own as
// "asinh(5)", and the import rescaled each vertex to the sample's cofactor (qcGateFor). A rescaled
// vertex is the same raw value, but the edges between vertices are then straight in asinh(x/10),
// not asinh(x/5), so a slanted edge moved and events beside it changed sides. The polygon now
// keeps the cofactor it was written at.
//
// A CyTOF file displayed at cofactor 10, holding a triangle drawn earlier at cofactor 5:
// (0,0) (6,0) (0,6) in asinh(x/5) units, which holds an event (a, b) with a, b >= 0 exactly when
// asinh(a/5) + asinh(b/5) <= 6. Events: a 30 x 30 grid of raw values, both channels, from 0.5 to
// 199 (asinh(199/5) = 4.38), so the slanted edge crosses the grid.
import { describe, expect, it } from "vitest";
import { buildBarcodeGating, exportHierarchyCsv, parseBarcodeTable, resolveBarcodeScheme } from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { linkChildToParent, newGateRef, newPopulation, newRootPopulation, type Gate, type PolyRectGate, type PopulationMap } from "./models";
import { Sample } from "./sample";

const GRID = Array.from({ length: 30 }, (_, i) => Math.fround(0.5 + (i * (199 - 0.5)) / 29));
const XS = GRID.flatMap((a) => GRID.map(() => a));
const YS = GRID.flatMap(() => GRID);

const fcs = (): FcsFile => ({
  version: "FCS3.0",
  nEvents: XS.length,
  instrument: "cytof",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "Pt194Di", marker: "194Pt_CD45", bits: 32, range: 65536 },
    { index: 1, name: "Pt195Di", marker: "195Pt_CD3", bits: 32, range: 65536 },
  ],
  columns: [Float32Array.from(XS), Float32Array.from(YS)],
});

function membershipByName(gates: Record<string, Gate>, populations: PopulationMap, root: string, sample: Sample): Record<string, number[]> {
  const copy = structuredClone(populations);
  const { masks } = applyGatingStrategy(gates, copy, root, sample.gateAssayData());
  return Object.fromEntries(Object.values(copy).map((p) => [p.name, Array.from(masks[p.population_id])]));
}

describe("hierarchy CSV: a polygon drawn at another arcsinh cofactor", () => {
  it("re-imports on the same file holding the same events, its edges still straight at cofactor 5", () => {
    const sample = new Sample(fcs(), { cytofCofactor: 10 });
    expect(sample.arcsinhCofactor).toBe(10);
    const [x, y] = sample.channels.map((c) => c.key);
    const asinh5 = { kind: "asinh" as const, cofactor: 5 };
    const gates: Record<string, Gate> = {
      tri: { gate_id: "tri", name: "Low", gate_type: "polygon", x_channel: x, y_channel: y, vertices: [[0, 0], [6, 0], [0, 6]], space: "display", transforms: { [x]: asinh5, [y]: asinh5 }, color: "#000000", label_offset: null },
    };
    const root = newRootPopulation(XS.length);
    const low = newPopulation("CD45_low", [newGateRef("tri")], root.population_id, "and");
    const populations = linkChildToParent({ [root.population_id]: root, [low.population_id]: low }, low.population_id, root.population_id);

    // Worked out from the triangle's definition, not the engine; no event lies within 1e-6 of the edge.
    const expected = XS.map((a, i) => (Math.asinh(a / 5) + Math.asinh(YS[i] / 5) <= 6 ? 1 : 0));
    expect(XS.every((a, i) => Math.abs(Math.asinh(a / 5) + Math.asinh(YS[i] / 5) - 6) > 1e-6)).toBe(true);
    const held = expected.reduce<number>((n, v) => n + v, 0);
    expect(held).toBe(228);
    const before = membershipByName(gates, populations, root.population_id, sample);
    expect(before["CD45_low"]).toEqual(expected);

    const out = exportHierarchyCsv(Object.values(gates), populations, root.population_id, "test", { context: sample, cofactor: sample.arcsinhCofactor });
    expect(out.csv).toContain("# gate: Low | polygon | 194Pt x 195Pt | asinh(5) | (0,0) (6,0) (0,6)");
    const scheme = resolveBarcodeScheme(parseBarcodeTable(out.csv), sample.channels);
    expect(scheme.problems).toEqual([]);
    const rebuilt = buildBarcodeGating(scheme, { ...DEFAULT_BARCODE_TEMPLATE, qc: [] }, sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    const tri = Object.values(rebuilt.gates).find((g) => g.name === "Low") as PolyRectGate;
    expect(tri.transforms).toEqual({ [x]: asinh5, [y]: asinh5 });
    expect(tri.vertices).toEqual([[0, 0], [6, 0], [0, 6]]);
    const after = membershipByName(rebuilt.gates, rebuilt.populations, rebuilt.root_population_id, sample);
    // Rescaled vertex by vertex onto cofactor 10, the triangle held other events.
    expect(after["CD45_low"]).toEqual(expected);
  });
});
