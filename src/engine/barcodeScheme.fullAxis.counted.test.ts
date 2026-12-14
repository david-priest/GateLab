// @vitest-environment jsdom
//
// A "# gate:" rectangle's axis may be "full": it spans the loaded file's range of that channel.
// "y full" was parsed and then dropped (qcGateFromDeclaration carried xFull only), so the gate was
// built over the placeholder y 0..1; and a full axis whose range the caller had not measured (an
// "x full" line imported with a template that has no QC chain, App.applyBarcodeImport) was
// stretched over the same placeholder. Either held almost no event, with no word. A full axis
// now spans the measured range with a 2% margin, or, unmeasured, every value.
//
// Synthetic events (Time, Amplitude): (10, 50), (20, 500), (30, 5000), (40, 20000).
import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { UNBOUNDED, type PolyRectGate } from "./models";
import { Sample } from "./sample";

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 4,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "Time", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "Amplitude", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10, 20, 30, 40]), Float32Array.from([50, 500, 5000, 20000])],
});

/** The one population's membership and its gate, built with a template that has no QC chain. */
function build(csv: string, ranges?: Record<string, [number, number]>) {
  const sample = new Sample(fcs());
  const scheme = resolveBarcodeScheme(parseBarcodeTable(csv), sample.channels);
  expect(scheme.problems).toEqual([]);
  const rebuilt = buildBarcodeGating(scheme, { ...DEFAULT_BARCODE_TEMPLATE, qc: [] }, sample.arcsinhCofactor, { qc: true, channels: sample.channels, ranges });
  const pops = structuredClone(rebuilt.populations);
  const { masks } = applyGatingStrategy(rebuilt.gates, pops, rebuilt.root_population_id, sample.gateAssayData());
  const pop = Object.values(pops).find((p) => p.population_id !== rebuilt.root_population_id)!;
  const gate = Object.values(rebuilt.gates)[0] as PolyRectGate;
  const ys = gate.vertices.map((v) => v[1]);
  const xs = gate.vertices.map((v) => v[0]);
  return { held: Array.from(masks[pop.population_id]), x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)] };
}

describe("a full axis on a hierarchy CSV rectangle", () => {
  it("\"y full\" spans the measured Amplitude range with the 2% margin", () => {
    const out = build("# gate: Early | rectangle | Time x Amplitude | raw | x 0..35 | y full\n# population: Early_events = Early\n", { Amplitude: [50, 20000] });
    // 50 - 0.02 * 19950 = -349, 20000 + 399 = 20399. Time 0..35 holds the first three events.
    expect(out.y[0]).toBeCloseTo(-349, 9);
    expect(out.y[1]).toBeCloseTo(20399, 9);
    expect(out.x).toEqual([0, 35]);
    expect(out.held).toEqual([1, 1, 1, 0]);
  });

  it("\"y full\" with no measured range spans every value", () => {
    const out = build("# gate: Early | rectangle | Time x Amplitude | raw | x 0..35 | y full\n# population: Early_events = Early\n");
    expect(out.y).toEqual([-UNBOUNDED, UNBOUNDED]);
    // Before the fix: y 0..1, holding none.
    expect(out.held).toEqual([1, 1, 1, 0]);
  });

  it("\"x full\" on the file's own line, the template without a QC chain, spans the measured Time range", () => {
    const csv = "# gate: CenterGate | rectangle | Time x Amplitude | raw | x full | y 100..6000\n# population: Cells = CenterGate\n";
    const measured = build(csv, { Time: [10, 40] });
    // 10 - 0.6 = 9.4, 40 + 0.6 = 40.6; Amplitude 100..6000 holds the second and third events.
    expect(measured.x[0]).toBeCloseTo(9.4, 9);
    expect(measured.x[1]).toBeCloseTo(40.6, 9);
    expect(measured.held).toEqual([0, 1, 1, 0]);
    // Unmeasured, every value; before the fix Time -0.02..1.02, holding none.
    const unmeasured = build(csv);
    expect(unmeasured.x).toEqual([-UNBOUNDED, UNBOUNDED]);
    expect(unmeasured.held).toEqual([0, 1, 1, 0]);
  });

  it("brings the measured range into arcsinh units on an arcsinh axis", () => {
    // Amplitude on asinh(x/5): the range 50..20000 is asinh(10)..asinh(4000) = 2.998..8.987.
    const out = build("# gate: Early | rectangle | Time x Amplitude | linear, asinh(5) | x 0..35 | y full\n# population: Early_events = Early\n", { Amplitude: [50, 20000] });
    const [a, b] = [Math.asinh(10), Math.asinh(4000)];
    expect(out.y[0]).toBeCloseTo(a - 0.02 * (b - a), 9);
    expect(out.y[1]).toBeCloseTo(b + 0.02 * (b - a), 9);
    expect(out.held).toEqual([1, 1, 1, 0]);
  });
});
