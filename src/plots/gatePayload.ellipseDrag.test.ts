// An ellipse's body dragged on the plot under a non-affine map from the gate to the display (a
// raw-space ellipse on logicle axes): the mean moves by the drag's step from where the plot draws
// it, and an unmoved click leaves it (second code review, REND-1). The mean was set to the
// centroid of the moved boundary, which under a non-affine map is not where the mean is drawn.
// Synthetic flow file D1: CD3 (FITC-A) and CD4 (PE-A), both on logicle.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import type { EllipseGate } from "../engine/models";
import { buildPlotGates, ellipseMeanFromPlot } from "./gatePayload";

// The test ellipse: a circle of raw radius 2,000 about (200, 200), straddling logicle's linear
// region, where the display map bends most.
const R = 2000;
const A: [number, number] = [200, 200];
// Where the drag should take its mean: (20,000, 20,000).
const B: [number, number] = [20000, 20000];
// Eight events at 0.9 of the radius around B, in eight directions: all inside a circle about B.
const ring = Array.from({ length: 8 }, (_, k) => [B[0] + 0.9 * R * Math.cos((k * Math.PI) / 4), B[1] + 0.9 * R * Math.sin((k * Math.PI) / 4)]);

function d1(): Sample {
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD3", bits: 32, range: 262144 },
    { index: 1, name: "PE-A", marker: "CD4", bits: 32, range: 262144 },
  ];
  // The ring, then a spread of other events so the axes have a range.
  const xs = [...ring.map((p) => p[0]), ...Array.from({ length: 200 }, (_, i) => -500 + 400 * i)];
  const ys = [...ring.map((p) => p[1]), ...Array.from({ length: 200 }, (_, i) => -500 + 400 * ((i * 7) % 200))];
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: xs.length, instrument: "flow", keywords: {}, spillover: null, channels,
    columns: [Float32Array.from(xs), Float32Array.from(ys)],
  };
  const s = new Sample(fcs);
  s.setFluorScale(s.index("CD3")!, "logicle");
  s.setFluorScale(s.index("CD4")!, "logicle");
  return s;
}

const circle = (mean: [number, number]): EllipseGate => ({
  gate_id: "e", name: "CD4_positive", gate_type: "ellipse", x_channel: "CD3", y_channel: "CD4",
  mean, covariance: [[R * R, 0], [0, R * R]], distance_square: 1, space: "raw", color: "#000", label_offset: null,
});

/** The boundary the plot draws, as buildPlotGates hands it to the renderer. */
function drawn(s: Sample, gate: EllipseGate): [number, number][] {
  const [plotGate] = buildPlotGates(s, { e: gate }, ["e"], {}, "CD3", "CD4");
  expect(plotGate.ellipse, "the map is not affine: no handles are offered").toBeUndefined();
  return plotGate.vertices!.map((v) => [v[0], v[1]] as [number, number]);
}

const ringCount = (s: Sample, gate: EllipseGate) =>
  Array.from(getGateMask(gate, s.gatingDataFor(gate))).slice(0, ring.length).reduce((a, b) => a + b, 0);

describe("an ellipse dragged under a non-affine display map (REND-1)", () => {
  it("a click without movement leaves the mean where it is", () => {
    const s = d1();
    const gate = circle(A);
    expect(ellipseMeanFromPlot(s, gate, drawn(s, gate))).toEqual(A);
  });

  it("a drag moves the mean by the drag's step on the plot, and the gate holds the events there", () => {
    const s = d1();
    const gate = circle(A);
    const shown = drawn(s, gate);
    // The drag that takes the drawn mean from A to B, applied to every boundary point.
    const dx = s.rawToDisplay("CD3", B[0]) - s.rawToDisplay("CD3", A[0]);
    const dy = s.rawToDisplay("CD4", B[1]) - s.rawToDisplay("CD4", A[1]);
    const moved = shown.map(([x, y]) => [x + dx, y + dy] as [number, number]);

    const mean = ellipseMeanFromPlot(s, gate, moved);
    expect(mean[0]).toBeCloseTo(B[0], 3);
    expect(mean[1]).toBeCloseTo(B[1], 3);
    expect(ringCount(s, circle(mean))).toBe(8);

    // The centroid of the moved boundary, as the mean was taken before, lies elsewhere: the
    // gate then leaves some of the ring out.
    const cx = moved.reduce((a, v) => a + v[0], 0) / moved.length;
    const cy = moved.reduce((a, v) => a + v[1], 0) / moved.length;
    const old: [number, number] = [s.displayToGate(gate, "CD3", cx), s.displayToGate(gate, "CD4", cy)];
    expect(ringCount(s, circle(old))).toBeLessThan(8);
  });

  it("a drag along one axis keeps the other coordinate as stored", () => {
    const s = d1();
    const gate = circle(A);
    const moved = drawn(s, gate).map(([x, y]) => [x + 0.05, y] as [number, number]);
    const mean = ellipseMeanFromPlot(s, gate, moved);
    expect(mean[1]).toBe(A[1]);
    expect(mean[0]).toBeCloseTo(s.displayToRaw("CD3", s.rawToDisplay("CD3", A[0]) + 0.05), 6);
  });
});
