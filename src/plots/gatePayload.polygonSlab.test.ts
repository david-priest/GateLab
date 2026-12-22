// @vitest-environment jsdom
//
// A raw polygon drawn on a biex floor or ceiling holds the events drawn there through a slab of
// extra vertices under (over) its outline there (gatePayload.ts, polygonWithSlab; GATE-1 for
// polygons). The slab is not the user's: the plot gets the outline's vertices as handles, the
// outline draws as drawn, and each edit rebuilds the slab only where it moved the outline.
//
// Synthetic flow file D1: CD4 on FITC-A and CD8 on PE-A, both on FlowJo's commonest biex
// (maxValue 262144, pos 4.418539922, neg 0, width -100, 4096-channel table), whose table starts
// near raw -1,636 and ends near raw 262,868: every value below (above) is drawn on the floor
// (ceiling). jsdom: drawnCounted.ts reads a range through HistogramPlot.

import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import { UNBOUNDED_DRAWN_AT, type PolyRectGate } from "../engine/models";
import { type BiexParams } from "../engine/biex";
import { FIT_GATE_DEFAULTS, fitGateToEvents } from "../engine/fitGate";
import {
  fitWithSlab, gateVerticesFromPlot, polygonFromDisplay, polygonSlabParts, polygonWithoutVertex, polygonWithSlab,
  polygonWithVertexAdded,
} from "./gatePayload";
import {
  applyGateEdit, compareDrawnCounted, draggedVertices, framesShowingEvery, payloadFor, rendererData, rendererEdgeActions,
  type Frames, type Pt,
} from "./drawnCounted";
import { countImage, planeFrame, proposeGate, REFINE_DEFAULTS } from "../refine/refineGates";

const FLOWJO_BIEX: BiexParams = {
  maxValue: 262144, pos: 4.418539922, neg: 0, widthBasis: -100, channelRange: 256, tableChannels: 4096,
};
const D = UNBOUNDED_DRAWN_AT;
const linspace = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const count = (mask: ArrayLike<number>) => Array.from(mask).reduce((a, b) => a + b, 0);

function makeSample(points: Pt[]): Sample {
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "PE-A", marker: "CD8", bits: 32, range: 262144 },
    { index: 2, name: "FSC-A", marker: null, bits: 32, range: 262144 },
  ];
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: points.length, instrument: "flow", keywords: {}, spillover: null, channels,
    columns: [Float32Array.from(points.map((p) => p[0])), Float32Array.from(points.map((p) => p[1])), Float32Array.from(points.map(() => 50000))],
  };
  const s = new Sample(fcs);
  for (const ch of ["CD4", "CD8"]) {
    const i = s.index(ch)!;
    s.setFluorScale(i, "biex");
    expect(s.setFluorBiexParams(i, FLOWJO_BIEX)).toBe(true);
  }
  return s;
}

/** A grid over the table on both axes, and events below and above each table, and below both. */
function d1(): Sample {
  const probe = makeSample([[0, 0]]);
  const lo = probe.rawToDisplay("CD4", -Infinity), hi = probe.rawToDisplay("CD4", Infinity);
  const ds = linspace(lo + 0.02 * (hi - lo), hi - 0.02 * (hi - lo), 15);
  const raw = ds.map((d) => probe.displayToRaw("CD4", d));
  const pts: Pt[] = [];
  for (const x of raw) for (const y of raw) pts.push([x, y]);
  for (const v of raw) for (const beyond of [-20000, -5000, -2500, 300000, 1e6]) pts.push([v, beyond], [beyond, v]);
  for (const a of [-20000, -2500]) for (const b of [-9000, -2500]) pts.push([a, b]);
  return makeSample(pts);
}

const s = d1();
const X = "CD4", Y = "CD8";
const floor = s.rawToDisplay(X, -Infinity), ceiling = s.rawToDisplay(X, Infinity);
/** A display point at fractions of the table's display span on each axis. */
const F = (fx: number, fy: number): Pt => [floor + fx * (ceiling - floor), floor + fy * (ceiling - floor)];
const frames: Frames = framesShowingEvery(s, X, Y);
const base = { gate_id: "g1", name: "P1", color: "#000", label_offset: null, x_channel: X, y_channel: Y, space: "raw" as const };
const drawn = (pts: Pt[], fields: Partial<PolyRectGate> = {}): PolyRectGate => {
  const g = { ...base, gate_type: "polygon" as const, vertices: [] as Pt[], ...fields };
  return { ...g, vertices: polygonFromDisplay(s, g, pts) };
};
const mask = (g: PolyRectGate) => getGateMask(g, s.gatingDataFor(g));

function expectDrawnIsCounted(g: PolyRectGate, sample: Sample = s, f: Frames = frames): void {
  const r = compareDrawnCounted(sample, g, f);
  expect(r.differing, "events drawn and counted differently").toEqual([]);
  expect(r.withinDrawingTolerance.length).toBeLessThanOrEqual(3);
  expect(r.insideCount).toBeGreaterThan(0);
}

/** Events below the y table whose x lies within [a, b] (display), the events drawn on that stretch of the floor. */
function belowFloorBetween(a: number, b: number): number {
  const xs = s.gatingData().column(s.channels[s.index(X)!].key)!, ys = s.gatingData().column(s.channels[s.index(Y)!].key)!;
  let n = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = s.rawToDisplay(X, xs[i]);
    if (ys[i] < s.displayToRaw(Y, -Infinity) && dx >= a && dx <= b) n++;
  }
  return n;
}

describe("a raw polygon with an edge drawn on a biex floor (GATE-1 for polygons)", () => {
  const square = [F(0.2, -0.05), F(0.6, -0.05), F(0.6, 0.5), F(0.2, 0.5)];

  it("is stored with a slab under that edge, and holds the events drawn on it", () => {
    const g = drawn(square);
    const r0 = s.displayToRaw(Y, -Infinity);
    expect(g.vertices).toHaveLength(6);
    expect(g.vertices[1]).toEqual([g.vertices[0][0], -D]);
    expect(g.vertices[2]).toEqual([g.vertices[3][0], -D]);
    expect(g.vertices[0][1]).toBe(r0);
    expect(polygonSlabParts(g.vertices).outline).toEqual([g.vertices[0], g.vertices[3], g.vertices[4], g.vertices[5]]);
    // Without the slab the events drawn on the floor fell outside.
    const outlineOnly = { ...g, vertices: polygonSlabParts(g.vertices).outline };
    expect(count(mask(g)) - count(mask(outlineOnly))).toBe(belowFloorBetween(square[0][0], square[1][0]));
    expect(belowFloorBetween(square[0][0], square[1][0])).toBeGreaterThan(0);
    expectDrawnIsCounted(g);
  });

  it("is drawn as drawn, with handles on its outline only", () => {
    const g = drawn(square);
    const pg = payloadFor(s, g, frames);
    expect(pg.vertices).toHaveLength(4);
    expect(pg.vertices!.map((v) => v[1])).toEqual([floor, floor, square[2][1], square[3][1]].map((v) => expect.closeTo(v, 9)));
    // The slab is part of the outline the plot draws, as a strip of no height on the floor.
    expect(pg.outline).toBeDefined();
    expect(Math.min(...pg.outline!.map((v) => v[1]))).toBeCloseTo(floor, 12);
  });

  it("is stored without a slab when no vertex is drawn on a floor or ceiling, in display space, or on axes with no table", () => {
    expect(drawn([F(0.2, 0.1), F(0.6, 0.1), F(0.6, 0.5), F(0.2, 0.5)]).vertices).toHaveLength(4);
    const display = s.newGateSpaceFields("display", X, Y);
    expect(drawn(square, display).vertices).toHaveLength(4);
    const t = d1();
    for (const ch of [X, Y]) t.setFluorScale(t.index(ch)!, "arcsinh");
    const g = { ...base, gate_type: "polygon" as const, vertices: [] as Pt[] };
    expect(polygonFromDisplay(t, g, [[0, -3], [4, -3], [4, 4], [0, 4]])).toHaveLength(4);
  });

  it("changes nothing on a click, with or without a slab", () => {
    const g = drawn(square);
    const pg = payloadFor(s, g, frames);
    expect(gateVerticesFromPlot(s, g, pg.vertices!)).toBe(g.vertices);
    // A polygon saved before the slab, with an edge on the floor: a click adds none.
    const saved: PolyRectGate = { ...g, vertices: polygonSlabParts(g.vertices).outline };
    const pgSaved = payloadFor(s, saved, frames);
    expect(gateVerticesFromPlot(s, saved, pgSaved.vertices!)).toBe(saved.vertices);
  });

  it("keeps its slab as stored when an edit leaves the edge's ends where they were", () => {
    const g = drawn(square);
    const pg = payloadFor(s, g, frames);
    const moved = pg.vertices!.map((v, i): Pt => (i === 2 ? [v[0] + 10, v[1] + 10] : v));
    const after = gateVerticesFromPlot(s, g, moved);
    expect(after.slice(0, 4)).toEqual(g.vertices.slice(0, 4));
    expect(after).toHaveLength(6);
    expectDrawnIsCounted({ ...g, vertices: after });
  });

  it("rebuilds the slab under a floor vertex moved along the floor, and drops it under one moved off", () => {
    const g = drawn(square);
    const pg = payloadFor(s, g, frames);
    const along = gateVerticesFromPlot(s, g, pg.vertices!.map((v, i): Pt => (i === 1 ? [v[0] + 20, v[1]] : v)));
    expect(along).toHaveLength(6);
    expect(along[2][0]).toBe(along[3][0]);
    expectDrawnIsCounted({ ...g, vertices: along });
    const up = gateVerticesFromPlot(s, g, pg.vertices!.map((v, i): Pt => (i === 1 ? [v[0], v[1] + 30] : v)));
    expect(up).toHaveLength(4);
    expectDrawnIsCounted({ ...g, vertices: up });
  });

  it("gives a polygon saved without a slab one when a vertex is moved onto the floor", () => {
    const saved = drawn([F(0.2, 0.1), F(0.6, 0.1), F(0.6, 0.5), F(0.2, 0.5)]);
    expect(saved.vertices).toHaveLength(4);
    const pg = payloadFor(s, saved, frames);
    const after = gateVerticesFromPlot(s, saved, draggedVertices(pg, 0, -0.2 * (ceiling - floor)));
    expect(after).toHaveLength(6);
    expectDrawnIsCounted({ ...saved, vertices: after });
  });

  it("holds the events beyond both tables at a vertex drawn on the corner, once", () => {
    const g = drawn([F(-0.05, -0.05), F(0.6, -0.05), F(0.6, 0.5), F(-0.05, 0.5)]);
    const { outline, after } = polygonSlabParts(g.vertices);
    expect(outline).toHaveLength(4);
    // The corner's loop, then the slab under the floor edge; the slab beside the left edge last.
    expect(after[0]).toEqual([[outline[0][0], -D], [-D, -D], [-D, outline[0][1]], outline[0], [outline[0][0], -D], [outline[1][0], -D]]);
    expect(after[3]).toEqual([[-D, outline[3][1]], [-D, outline[0][1]]]);
    const xs = s.gatingData().column("CD4")!, ys = s.gatingData().column("CD8")!;
    const m = mask(g);
    for (let i = 0; i < m.length; i++) if (xs[i] < -2000 && ys[i] < -2000) expect(m[i]).toBe(1);
    expectDrawnIsCounted(g);
    // Rebuilt with its loop kept, the corner gets no second one, which would cancel the first.
    const rebuilt = polygonWithSlab(s, g, outline, [after[0], null, null, null]);
    expect(rebuilt.filter((v) => v[0] === -D && v[1] === -D)).toHaveLength(1);
  });

  it("holds the events above the table at an edge drawn on the ceiling", () => {
    const g = drawn([F(0.2, 0.4), F(0.6, 0.4), F(0.6, 1.05), F(0.2, 1.05)]);
    expect(g.vertices).toHaveLength(6);
    expect(g.vertices.filter((v) => v[1] === D)).toHaveLength(2);
    expectDrawnIsCounted(g);
  });

  it("is drawn reaching past the plot on an axis with no table, where it holds the events beyond", () => {
    const g = drawn(square);
    const t = d1();
    t.setFluorScale(t.index(Y)!, "arcsinh");
    const f = framesShowingEvery(t, X, Y);
    const pg = payloadFor(t, g, f);
    expect(pg.vertices).toHaveLength(4);
    expect(Math.min(...pg.outline!.map((v) => v[1]))).toBeLessThan(f[1][0]);
    expectDrawnIsCounted(g, t, f);
  });

  it("deletes and adds outline vertices with the slab rebuilt only on the edges they change", () => {
    const g = drawn([F(0.2, -0.05), F(0.4, -0.05), F(0.6, -0.05), F(0.6, 0.5), F(0.2, 0.5)]);
    expect(polygonSlabParts(g.vertices).outline).toHaveLength(5);
    // The top-right vertex: the floor's two runs keep their slabs.
    const withoutTop = polygonWithoutVertex(s, g, 3);
    expect(polygonSlabParts(withoutTop).outline).toHaveLength(4);
    expect(withoutTop.filter((v) => v[1] === -D)).toHaveLength(4);
    expectDrawnIsCounted({ ...g, vertices: withoutTop });
    // The middle floor vertex: one run along the floor, one slab.
    const withoutMiddle = polygonWithoutVertex(s, g, 1);
    expect(withoutMiddle.filter((v) => v[1] === -D)).toHaveLength(2);
    expectDrawnIsCounted({ ...g, vertices: withoutMiddle });
    // A vertex added on the floor between the first two: three runs.
    const at: Pt = [s.displayToRaw(X, F(0.3, 0)[0]), s.displayToRaw(Y, floor)];
    const added = polygonWithVertexAdded(s, g, 0, at);
    expect(polygonSlabParts(added).outline).toHaveLength(6);
    expect(added.filter((v) => v[1] === -D)).toHaveLength(6);
    expectDrawnIsCounted({ ...g, vertices: added });
  });
});

describe("the plot's edit actions on a slabbed polygon", () => {
  const renderer = rendererEdgeActions();
  const wall = (fx0: number, fx1: number): PolyRectGate => ({
    ...base, gate_id: "w", name: "W", gate_type: "rectangle",
    vertices: [F(fx0, 0.05), F(fx1, 0.05), F(fx1, 0.9), F(fx0, 0.9)].map(([x, y]) => [s.displayToRaw(X, x), s.displayToRaw(Y, y)] as Pt),
  });

  it("Extend to edges keeps the slab and extends it with the edge", () => {
    const g = drawn([F(0.3, -0.05), F(0.5, -0.05), F(0.5, 0.5), F(0.3, 0.5)]);
    const out = renderer.extend(rendererData(X, Y, frames, [payloadFor(s, g, frames), payloadFor(s, wall(0.8, 0.95), frames)], g.gate_id), g.gate_id);
    expect(out.changed).toBe(true);
    const e = out.notified.find((n) => n.gate_id === g.gate_id)!;
    expect(e.vertices).toHaveLength(4);
    const after = applyGateEdit(s, g, e.vertices) as PolyRectGate;
    expect(polygonSlabParts(after.vertices).outline).toHaveLength(4);
    expect(after.vertices.length).toBeGreaterThan(4);
    expect(count(mask(after))).toBeGreaterThan(count(mask(g)));
    expectDrawnIsCounted(after);
  });

  it("Close gaps keeps the slab of each polygon", () => {
    // Facing edges upright, so closing the gap moves the floor vertices along the floor.
    const a = { ...drawn([F(0.1, -0.05), F(0.45, -0.05), F(0.45, 0.6), F(0.1, 0.6)]), gate_id: "ga" };
    const b = { ...drawn([F(0.48, -0.05), F(0.8, -0.05), F(0.8, 0.6), F(0.48, 0.6)]), gate_id: "gb" };
    const out = renderer.close(rendererData(X, Y, frames, [payloadFor(s, a, frames), payloadFor(s, b, frames)], null));
    expect(out.changed).toBe(true);
    for (const g of [a, b]) {
      const e = out.notified.find((n) => n.gate_id === g.gate_id);
      const after = e ? (applyGateEdit(s, g, e.vertices) as PolyRectGate) : g;
      expect(after.vertices.filter((v) => v[1] === -D).length).toBeGreaterThanOrEqual(2);
      // The slab is the one its outline now needs.
      expect(after.vertices).toEqual(polygonWithSlab(s, after, polygonSlabParts(after.vertices).outline));
      expectDrawnIsCounted(after);
    }
  });

  it("Fit gate gives a polygon fitted onto the floor a slab, and counts what it then holds", () => {
    const g = drawn([F(0.1, -0.05), F(0.7, -0.05), F(0.7, 0.5), F(0.1, 0.5)]);
    const fitted = fitWithSlab(s, fitGateToEvents(g, s, null, { ...FIT_GATE_DEFAULTS, maxVertices: 4 }), null)!;
    expect(fitted.gate.gate_type).toBe("polygon");
    const fg = fitted.gate as PolyRectGate;
    expect(fg.vertices.some((v) => v[1] === -D)).toBe(true);
    expect(fitted.held).toBe(count(mask(fg)));
    expectDrawnIsCounted(fg);
  });

  it("Refine moves the outline and rebuilds the slab under it", () => {
    const g = drawn([F(0.1, -0.05), F(0.4, -0.05), F(0.4, 0.4), F(0.1, 0.4)]);
    const dx = s.displayColumn(s.index(X)!), dy = s.displayColumn(s.index(Y)!);
    const parent = new Uint8Array(dx.length).fill(1);
    // Wanted: the events drawn at 0.3-0.6 of the table on x, on or above the floor up to 0.4.
    const wanted = Uint8Array.from(dx, (x, i) => (x >= F(0.3, 0)[0] && x <= F(0.6, 0)[0] && dy[i] <= F(0, 0.4)[1] ? 1 : 0));
    const frame = planeFrame(dx, dy, parent, 128)!;
    const image = countImage(dx, dy, parent, wanted, frame);
    const p = proposeGate(g, s, parent, wanted, count(wanted), image, false, [true, false], { ...REFINE_DEFAULTS, edges: false });
    expect(p.status).toBe("moved");
    if (p.status !== "moved") return;
    const after = p.gate as PolyRectGate;
    expect(polygonSlabParts(after.vertices).outline).toHaveLength(4);
    expect(after.vertices.filter((v) => v[1] === -D)).toHaveLength(2);
    expectDrawnIsCounted(after);
  });
});
