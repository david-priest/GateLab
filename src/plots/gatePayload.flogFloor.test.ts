// @vitest-environment jsdom
//
// A gate held on Gating-ML 2.0's standard flog is drawn as it is counted (pattern 5, FLOG-0): flog
// has no value at or below raw 0, so an event below it is in no flog gate, and the payload gives
// the display place of raw 0 on each flog axis (flog_floor), where the drawing stops. Synthetic
// events on channels FITC-A and PE-A (no markers, so the channel keys are their names), logicle display.
//
// jsdom: drawnCounted.ts reads a range as the histogram draws it (HistogramPlot.plotGateInterval).

import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { UNBOUNDED, type Gate, type TransformSpec } from "../engine/models";
import { buildPlotGates, plotGatesInPlotOrientation } from "./gatePayload";
import { compareDrawnCounted, drawnMembership, type Frames } from "./drawnCounted";

const FLOG: TransformSpec = { kind: "flog", T: 262144, M: 4.5, standard: true };
const X = "FITC-A", Y = "PE-A";

function sample(xs: number[], ys: number[]): Sample {
  const fcs = {
    version: "FCS3.1", nEvents: xs.length, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: X, marker: null, bits: 32, range: 262144 },
      { index: 1, name: Y, marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(xs), Float32Array.from(ys)],
  } as unknown as FcsFile;
  const s = new Sample(fcs);
  if (s.index(X) === undefined || s.index(Y) === undefined) throw new Error("channel keys are not the names");
  s.setFluorScale(s.index(X)!, "logicle");
  s.setFluorScale(s.index(Y)!, "logicle");
  return s;
}

/** Flog of a raw value, the space these gates are held in. */
const flog = (v: number) => Math.log10(v / FLOG.T) / FLOG.M + 1;
const base = { color: "#000", label_offset: null, space: "display" as const, transforms: { [X]: FLOG, [Y]: FLOG } };
const openLeft: Gate = {
  ...base, gate_id: "r", name: "r", gate_type: "rectangle", x_channel: X, y_channel: Y,
  vertices: [[-UNBOUNDED, flog(100)], [flog(5000), flog(100)], [flog(5000), flog(50000)], [-UNBOUNDED, flog(50000)]],
};
const quadrant: Gate = { ...base, gate_id: "q", name: "q", gate_type: "quadrant", x_channel: X, y_channel: Y, center: [flog(1000), flog(1000)] };
// A polygon with a vertex at flog −Infinity (raw 0), as a vertex dragged below zero is stored
// (Sample.rawToGate, a separate engine defect): only its drawn outline is checked here, since the
// engine's count of a polygon with an infinite vertex is that defect's to settle.
const polygon: Gate = {
  ...base, gate_id: "p", name: "p", gate_type: "polygon", x_channel: X, y_channel: Y,
  vertices: [[flog(100), flog(100)], [flog(20000), -Infinity], [flog(20000), flog(20000)], [flog(100), flog(20000)]],
};

const xs = [-500, -50, 0, 50, 500, 3000, 20000, -500, 500, 3000];
const ys = [3000, 3000, 3000, 3000, 3000, 3000, 3000, -500, -50, 500];
const s = sample(xs, ys);
const frames: Frames = [[s.rawToDisplay(X, -2000), s.rawToDisplay(X, 200000)], [s.rawToDisplay(Y, -2000), s.rawToDisplay(Y, 200000)]];
const payload = (g: Gate, xCh = X, yCh = Y) => buildPlotGates(s, { [g.gate_id]: g }, [g.gate_id], {}, xCh, yCh, null, frames).find((p) => p.gate_id === g.gate_id)!;

describe("a gate on Gating-ML 2.0's standard flog is drawn from raw 0", () => {
  it("gives the display place of raw 0 on each flog axis, and none for a raw or clamped-flog gate", () => {
    const pg = payload(openLeft);
    expect(pg.flog_floor).toEqual([s.rawToDisplay(X, 0), s.rawToDisplay(Y, 0)]);
    expect(payload({ ...openLeft, space: "raw", transforms: undefined, vertices: [[-UNBOUNDED, 100], [5000, 100], [5000, 50000], [-UNBOUNDED, 50000]] }).flog_floor).toBeUndefined();
    const clamped = { ...FLOG, standard: undefined } as TransformSpec;
    expect(payload({ ...openLeft, transforms: { [X]: clamped, [Y]: clamped } }).flog_floor).toBeUndefined();
    // On one axis only: the other has no floor.
    expect(payload({ ...openLeft, transforms: { [X]: FLOG, [Y]: clamped } }).flog_floor).toEqual([s.rawToDisplay(X, 0), null]);
  });

  it("keeps a rectangle's open side open and drawn past the plot, and places its label from the floor", () => {
    const pg = payload(openLeft);
    expect(pg.unbounded).toEqual({ x: [true, false], y: [false, false] });
    const left = Math.min(...pg.vertices!.map((v) => v[0]));
    expect(left).toBeLessThan(frames[0][0]);
    // The label sits on the rectangle as drawn, between raw 0 and its right side.
    const meanX = pg.vertices!.reduce((a, v) => a + v[0], 0) / 4;
    const labelX = meanX + pg.label_offset![0];
    expect(labelX).toBeGreaterThan(s.rawToDisplay(X, 0));
    expect(labelX).toBeLessThan(s.rawToDisplay(X, 5000));
  });

  it("swaps the floor with the axes for a gate drawn the other way round", () => {
    const g = { ...openLeft, transforms: { [X]: FLOG, [Y]: { ...FLOG, standard: undefined } as TransformSpec } };
    const flipped = buildPlotGates(s, { r: g }, ["r"], {}, Y, X, null, [frames[1], frames[0]]).find((p) => p.gate_id === "r")!;
    expect(flipped.flipped).toBe(true);
    expect(flipped.flog_floor).toEqual([s.rawToDisplay(X, 0), null]);
    expect(plotGatesInPlotOrientation([flipped])[0].flog_floor).toEqual([null, s.rawToDisplay(X, 0)]);
  });

  it("cuts a polygon's outline at the floor and leaves its vertices editable", () => {
    const pg = payload(polygon);
    const d0y = s.rawToDisplay(Y, 0);
    expect(Math.min(...pg.vertices!.map((v) => v[1]))).toBeLessThan(d0y);
    expect(pg.outline).toBeDefined();
    expect(Math.min(...pg.outline!.map((v) => v[1]))).toBeGreaterThanOrEqual(d0y);
    expect(pg.outline!.some((v) => v[1] === d0y)).toBe(true);
    expect(pg.outline!.every((v) => Number.isFinite(v[0]) && Number.isFinite(v[1]))).toBe(true);
  });

  it("draws no event below raw 0 inside, as the count holds none", () => {
    const r = compareDrawnCounted(s, openLeft, frames);
    expect(r.differing).toEqual([]);
    // Events 0 and 1 (raw x below zero) are drawn and counted outside the open-left rectangle.
    expect([r.drawn[0], r.drawn[1], r.counted[0], r.counted[1]]).toEqual([0, 0, 0, 0]);
    expect(r.counted[4]).toBe(1);
    for (const q of [1, 2, 3, 4]) {
      const r = compareDrawnCounted(s, quadrant, frames, { quadrant: q });
      expect(r.differing, `Q${q}`).toEqual([]);
    }
    // The events below zero are drawn and counted outside every quadrant.
    const drawnAnywhere = [1, 2, 3, 4].map((q) => compareDrawnCounted(s, quadrant, frames, { quadrant: q }).drawn);
    for (const i of [0, 1, 7, 8]) expect(drawnAnywhere.map((d) => d[i]), `event ${i}`).toEqual([0, 0, 0, 0]);
  });

  it("sets apart an event at raw 0, drawn on the floor (flog −Infinity)", () => {
    const pg = payload(openLeft);
    const exs = Float32Array.from([0, 1000].map((v) => s.rawToDisplay(X, v)));
    const eys = Float32Array.from([1000, 1000].map((v) => s.rawToDisplay(Y, v)));
    const m = drawnMembership(pg, exs, eys, frames);
    expect(Array.from(m.near)).toEqual([1, 0]);
    expect(Array.from(m.inside)).toEqual([1, 1]);
  });
});
