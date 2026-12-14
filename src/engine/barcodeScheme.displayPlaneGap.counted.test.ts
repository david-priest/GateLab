// @vitest-environment jsdom
//
// A display-only barcode plane (one barcode isotope drawn against DNA) was built as two bands
// split at the template's boundary, sharing that edge. A polygon holds an event on its edge, so
// an event whose barcode value lay on the boundary was in both bands and went to both samples.
// Each band now spans its state's extent in the template, leaving the gap the two-barcode planes
// leave between states (1.5 to 1.8 arcsinh units in the default template).
//
// Scheme: 89Y alone, drawn against 191Ir (DNA, raw 500: arcsinh(100) = 5.30, inside the display
// range -0.6..8.5); S1 89Y = 0, S2 89Y = 1. Events, raw 89Y:
//   the 401 float32 values around 5 sinh(1.5) = 10.6475, one apart: arcsinh(v/5) within 4e-5 of 1.5;
//   1 (arcsinh 0.199, in S1's band); 100 (arcsinh 3.689, in S2's band); 12.84 (arcsinh 1.650, in the gap).
import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { Sample } from "./sample";

function float32Around(center: number, steps: number): number[] {
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  f[0] = center;
  const base = u[0];
  const out: number[] = [];
  for (let k = -steps; k <= steps; k++) { u[0] = base + k; out.push(f[0]); }
  return out;
}

describe("display-only barcode plane", () => {
  it("assigns no event to both samples, an event on the boundary included", () => {
    const near = float32Around(5 * Math.sinh(1.5), 200);
    const y89 = [...near, 1, 100, 12.84];
    const fcs: FcsFile = {
      version: "FCS3.0",
      nEvents: y89.length,
      instrument: "cytof",
      keywords: {},
      spillover: null,
      channels: [
        { index: 0, name: "Y89Di", marker: "89Y_BC", bits: 32, range: 65536 },
        { index: 1, name: "Ir191Di", marker: "191Ir_DNA", bits: 32, range: 65536 },
      ],
      columns: [Float32Array.from(y89), Float32Array.from(y89.map(() => 500))],
    };
    const sample = new Sample(fcs);
    const scheme = resolveBarcodeScheme(parseBarcodeTable("name,89Y\nS1,0\nS2,1\n"), sample.channels);
    expect(scheme.problems).toEqual([]);
    expect(scheme.planes).toHaveLength(1);
    const built = buildBarcodeGating(scheme, DEFAULT_BARCODE_TEMPLATE, sample.arcsinhCofactor, { qc: false, channels: sample.channels });
    const pops = structuredClone(built.populations);
    const { masks } = applyGatingStrategy(built.gates, pops, built.root_population_id, sample.gateAssayData());
    const mask = (name: string) => masks[Object.values(pops).find((p) => p.name === name)!.population_id];
    const s1 = mask("S1");
    const s2 = mask("S2");

    // Before the fix the events on the boundary (asinh within 1e-9 of 1.5) were in both.
    expect(y89.filter((_, i) => s1[i] && s2[i])).toEqual([]);
    // The three events away from the boundary: S1, S2, and neither (the gap).
    const n = near.length;
    expect([s1[n], s2[n]]).toEqual([1, 0]);
    expect([s1[n + 1], s2[n + 1]]).toEqual([0, 1]);
    expect([s1[n + 2], s2[n + 2]]).toEqual([0, 0]);
    // Around the boundary: S2 holds none; S1 holds those at or below 1.5 and none above it.
    expect(near.filter((_, i) => s2[i])).toEqual([]);
    near.forEach((v, i) => {
      const a = Math.asinh(v / 5);
      if (a < 1.5 - 1e-6) expect(s1[i], `raw ${v}`).toBe(1);
      if (a > 1.5 + 1e-6) expect(s1[i], `raw ${v}`).toBe(0);
    });
    const inS1 = near.filter((_, i) => s1[i]).length;
    expect(inS1).toBeGreaterThanOrEqual(200);
    expect(inS1).toBeLessThanOrEqual(202);
  });
});
