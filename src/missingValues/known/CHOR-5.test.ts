// CHOR-5 (second code review, 2026-12-12), the engine part. An "x full" rectangle on a "# gate:"
// line, built with a template whose QC chain is empty and with no measured range for the channel,
// must not be stretched over its placeholder vertices 0..1 (Time -0.02..1.02, holding almost no
// event). Unmeasured, a full axis spans every value.
//
// Synthetic CyTOF events (Time, Center): (100, 400), (200, 500), (300, 600).

import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE, type BarcodeTemplate } from "../../engine/barcodeTemplate";
import { applyGatingStrategy } from "../../engine/populations";
import type { FcsFile } from "../../engine/fcs";
import type { PolyRectGate } from "../../engine/models";
import { Sample } from "../../engine/sample";

const fcs = (): FcsFile => ({
  version: "FCS3.0",
  nEvents: 3,
  instrument: "cytof",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "Time", marker: null, bits: 32, range: 65536 },
    { index: 1, name: "Center", marker: null, bits: 32, range: 65536 },
  ],
  columns: [Float32Array.from([100, 200, 300]), Float32Array.from([400, 500, 600])],
});

describe("CHOR-5 an 'x full' gate built with a template that has no QC chain", () => {
  it("an 'x full' Time gate with no measured range holds every event instead of spanning the placeholder 0..1 [CHOR-5]", () => {
    const sample = new Sample(fcs());
    const csv = "# gate: CenterGate | rectangle | Time x Center | raw | x full | y 321.283..615.828\n# population: CD4_positive = CenterGate\n";
    const template: BarcodeTemplate = { ...DEFAULT_BARCODE_TEMPLATE, qc: [] };
    const scheme = resolveBarcodeScheme(parseBarcodeTable(csv), sample.channels);
    expect(scheme.problems).toEqual([]);
    // No ranges: what App.applyBarcodeImport measured when it read the template's empty chain.
    const rebuilt = buildBarcodeGating(scheme, template, sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    const pops = structuredClone(rebuilt.populations);
    const { masks } = applyGatingStrategy(rebuilt.gates, pops, rebuilt.root_population_id, sample.gateAssayData());
    const pop = Object.values(pops).find((p) => p.name === "CD4_positive")!;
    const gate = Object.values(rebuilt.gates)[0] as PolyRectGate;
    expect(Array.from(masks[pop.population_id]), `gate vertices ${JSON.stringify(gate.vertices)}`).toEqual([1, 1, 1]);
    const xs = gate.vertices.map((v) => v[0]);
    expect(Math.max(...xs)).toBeGreaterThan(300);
  });
});
