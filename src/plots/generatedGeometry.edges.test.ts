// @vitest-environment jsdom
//
// Generated gate geometry against the engine's membership (proposal B3): "Close gaps" and "Extend
// to edges".
//
// Close gaps (the patched renderer's _closeGateGaps, loadPlots.ts) promises that neighbouring
// gates "touch along a shared segment with neither a gap nor a sliver of overlap". Extend to edges
// (_extendSelectedGateToEdges) grows the selected gate "to the first facing edge of another gate
// in its way ... to the plot's edge when nothing is in the way". Read with the engine's own
// getGateMask after App's conversion of the renderer's gate_edit (drawnCounted.ts applyGateEdit):
//   - after Close gaps, events a little either side of each shared segment are in exactly one of
//     the two gates, and in none of the others;
//   - after Extend to edges, the extended gate shares no event with a sibling it did not share
//     one with before.
// drawnCounted.test.ts (#1022) checks one pair per gate kind and axis; here the layouts are
// generated: rows of two to four gates, two-by-two grids, a polygon over two neighbours, with
// seeded gaps and offsets, on linear, logicle, arcsinh and biex axes and CyTOF arcsinh. Gates are
// kept off a biex axis's floor and ceiling (the known GATE-1 class, #1095 and #1106).
//
// jsdom: drawnCounted.ts reads a range as the histogram draws it.

import { describe, expect, it } from "vitest";
import { getGateMask } from "../engine/gates";
import type { Gate, PolyRectGate } from "../engine/models";
import type { Sample } from "../engine/sample";
import { applyGateEdit, framesShowingEvery, payloadFor, probeColumns, rendererData, rendererEdgeActions, PLOT_PX, type Frames } from "./drawnCounted";
import { rectangleSideFromDisplay } from "./gatePayload";
import { SETUPS, buildSample, rng, seeds, setupFrames, type Rng, type Setup } from "./generatedGeometry.testkit";

type Pt = [number, number];
const renderer = rendererEdgeActions();
const EDGE_SETUPS = SETUPS.filter((s) => s.name !== "arcsinh scatter");

/** The sample a case draws on: a grid over the frame, so every part of the plot has events. */
function gridSample(setup: Setup): { s: Sample; xCh: string; yCh: string; frames: Frames } {
  const { s0, xCh, yCh, fx, fy } = setupFrames(setup);
  const pts: Pt[] = [];
  for (let a = 0; a < 60; a++) for (let b = 0; b < 60; b++) {
    pts.push([s0.displayToRaw(xCh, fx[0] + ((a + 0.37) / 60) * (fx[1] - fx[0])), s0.displayToRaw(yCh, fy[0] + ((b + 0.61) / 60) * (fy[1] - fy[0]))]);
  }
  const s = buildSample(setup, pts);
  return { s, xCh, yCh, frames: framesShowingEvery(s, xCh, yCh) };
}

interface Layout {
  gates: Gate[];
  /** Pairs of gates (indices) meant to share a segment after Close gaps, with the segment's display ends before closing. */
  pairs: { a: number; b: number; from: Pt; to: Pt }[];
}

function builder(s: Sample, xCh: string, yCh: string, frames: Frames, space: "raw" | "display" | "legacy") {
  const [[x0, x1], [y0, y1]] = frames;
  const F = (fx: number, fy: number): Pt => [x0 + fx * (x1 - x0), y0 + fy * (y1 - y0)];
  const fields = space === "legacy" ? {} : s.newGateSpaceFields(space, xCh, yCh);
  let id = 0;
  const base = () => ({ gate_id: `g${++id}`, name: `CD4_positive_${id}`, color: "#000", label_offset: null, x_channel: xCh, y_channel: yCh, ...fields });
  const rect = (a: Pt, b: Pt): PolyRectGate => {
    const ax = rectangleSideFromDisplay(s, fields, xCh, a[0]), ay = rectangleSideFromDisplay(s, fields, yCh, a[1]);
    const bx = rectangleSideFromDisplay(s, fields, xCh, b[0]), by = rectangleSideFromDisplay(s, fields, yCh, b[1]);
    return { ...base(), gate_type: "rectangle", vertices: [[ax, ay], [bx, ay], [bx, by], [ax, by]] };
  };
  const poly = (pts: Pt[]): PolyRectGate => ({ ...base(), gate_type: "polygon", vertices: pts.map(([dx, dy]) => [s.displayToGate(fields, xCh, dx), s.displayToGate(fields, yCh, dy)]) });
  return { F, rect, poly };
}

/** A generated layout of sibling gates with gaps between neighbours (display fractions 0.15 to 0.9). */
function layout(r: Rng, kind: "row" | "grid" | "split" | "polygons", b: ReturnType<typeof builder>): Layout {
  const { F, rect, poly } = b;
  const gap = () => r.range(0.006, 0.05); // 2.4 to 20 px of a 400 px plot
  if (kind === "row") {
    const n = r.int(2, 4);
    const cuts = Array.from({ length: n + 1 }, (_, i) => 0.15 + (0.75 * i) / n + (i > 0 && i < n ? r.range(-0.03, 0.03) : 0));
    const gaps = cuts.map(() => gap());
    const gates = Array.from({ length: n }, (_, i) => rect(F(cuts[i] + (i ? gaps[i] / 2 : 0), r.range(0.25, 0.35)), F(cuts[i + 1] - (i < n - 1 ? gaps[i + 1] / 2 : 0), r.range(0.65, 0.75))));
    const pairs = Array.from({ length: n - 1 }, (_, i) => ({ a: i, b: i + 1, from: F(cuts[i + 1], 0.38), to: F(cuts[i + 1], 0.62) }));
    return { gates, pairs };
  }
  if (kind === "grid") {
    const cx = r.range(0.45, 0.6), cy = r.range(0.45, 0.6), gx = gap(), gy = gap();
    const gates = [
      rect(F(0.2, 0.2), F(cx - gx / 2, cy - gy / 2)), rect(F(cx + gx / 2, 0.2), F(0.88, cy - gy / 2)),
      rect(F(0.2, cy + gy / 2), F(cx - gx / 2, 0.85)), rect(F(cx + gx / 2, cy + gy / 2), F(0.88, 0.85)),
    ];
    const pairs = [
      { a: 0, b: 1, from: F(cx, 0.25), to: F(cx, cy - 0.06) }, { a: 2, b: 3, from: F(cx, cy + 0.06), to: F(cx, 0.8) },
      { a: 0, b: 2, from: F(0.25, cy), to: F(cx - 0.06, cy) }, { a: 1, b: 3, from: F(cx + 0.06, cy), to: F(0.83, cy) },
    ];
    return { gates, pairs };
  }
  if (kind === "split") {
    // A polygon whose lower side runs over two neighbours, with a vertex between them: the gaps
    // to the two differ (a hand-drawn polygon over two populations).
    const mid = r.range(0.45, 0.6), yA = r.range(0.5, 0.6), gB = gap(), gC = gap();
    const top = 0.85;
    const A = poly([F(0.2, yA), F(mid, yA + r.range(-0.004, 0.004)), F(0.88, yA), F(0.88, top), F(0.2, top)]);
    const B = rect(F(0.2, 0.2), F(mid - 0.01, yA - gB));
    const C = rect(F(mid + 0.01, 0.2), F(0.88, yA - gC));
    return {
      gates: [A, B, C],
      pairs: [{ a: 0, b: 1, from: F(0.25, yA), to: F(mid - 0.05, yA) }, { a: 0, b: 2, from: F(mid + 0.05, yA), to: F(0.83, yA) }],
    };
  }
  // polygons: two or three side by side, their facing edges sloping alike, with gaps.
  const n = r.int(2, 3);
  const slope = r.range(-0.15, 0.15);
  const cuts = Array.from({ length: n + 1 }, (_, i) => 0.15 + (0.75 * i) / n);
  const gaps = cuts.map(() => gap());
  const xAt = (c: number, y: number) => c + slope * (y - 0.5);
  const gates = Array.from({ length: n }, (_, i) => {
    const l = (y: number) => xAt(cuts[i], y) + (i ? gaps[i] / 2 : 0), rr = (y: number) => xAt(cuts[i + 1], y) - (i < n - 1 ? gaps[i + 1] / 2 : 0);
    return poly([F(l(0.25), 0.25), F(rr(0.25), 0.25), F(rr(0.75), 0.75), F(l(0.75), 0.75)]);
  });
  const pairs = Array.from({ length: n - 1 }, (_, i) => ({ a: i, b: i + 1, from: F(xAt(cuts[i + 1], 0.32), 0.32), to: F(xAt(cuts[i + 1], 0.68), 0.68) }));
  return { gates, pairs };
}

interface EdgeCase { seed: number; setup: Setup; space: "raw" | "display" | "legacy"; kind: "row" | "grid" | "split" | "polygons" }
const label = (c: EdgeCase) => `seed=${c.seed} ${c.setup.name} | ${c.kind} | ${c.space}`;

/** Masks of each gate over raw probe points. */
function masksAt(s: Sample, gates: Gate[], xCh: string, yCh: string, rx: number[], ry: number[]): Uint8Array[] {
  return gates.map((g) => getGateMask(g, probeColumns(s, g, { [xCh]: rx, [yCh]: ry })));
}

/** Close gaps on every gate of the layout; the gates after App converts each gate_edit back. */
function closeAll(s: Sample, gates: Gate[], frames: Frames, xCh: string, yCh: string): { after: Gate[]; changed: boolean } {
  const pgs = gates.map((g) => payloadFor(s, g, frames));
  const out = renderer.close(rendererData(xCh, yCh, frames, pgs, null));
  const byId = Object.fromEntries(out.notified.map((n) => [n.gate_id, n.vertices]));
  return { after: gates.map((g) => (byId[g.gate_id] ? applyGateEdit(s, g, byId[g.gate_id]) : g)), changed: out.changed };
}

/** Events a little either side of each pair's shared segment that are in none or more than one gate. */
function closeFaults(c: EdgeCase): string[] {
  const r = rng(c.seed);
  const { s, xCh, yCh, frames } = gridSample(c.setup);
  const L = layout(r, c.kind, builder(s, xCh, yCh, frames, c.space));
  const { after, changed } = closeAll(s, L.gates, frames, xCh, yCh);
  if (!changed) return [`${label(c)}: Close gaps changed nothing`];
  const [[x0, x1], [y0, y1]] = frames;
  const out: string[] = [];
  for (const p of L.pairs) {
    // The shared segment, read from the closed gates: the pair's facing edges after closing, as
    // the midline of the probe band (the gap the gates had is closed onto it).
    const nx = -(p.to[1] - p.from[1]) / (y1 - y0), ny = (p.to[0] - p.from[0]) / (x1 - x0), len = Math.hypot(nx, ny);
    const rx: number[] = [], ry: number[] = [];
    // Across the whole band the gap was (up to 0.05 of the plot), either side of where it was.
    for (let t = 0.02; t <= 0.98; t += 0.02) for (const k of [-0.06, -0.04, -0.03, -0.02, -0.01, -0.005, 0.005, 0.01, 0.02, 0.03, 0.04, 0.06]) {
      const dx = p.from[0] + (p.to[0] - p.from[0]) * t + (nx / len) * k * (x1 - x0);
      const dy = p.from[1] + (p.to[1] - p.from[1]) * t + (ny / len) * k * (y1 - y0);
      rx.push(s.displayToRaw(xCh, dx)); ry.push(s.displayToRaw(yCh, dy));
    }
    const m = masksAt(s, after, xCh, yCh, rx, ry);
    let none = 0, both = 0, others = 0;
    for (let i = 0; i < rx.length; i++) {
      const inA = m[p.a][i], inB = m[p.b][i];
      if (!inA && !inB) none++;
      if (inA && inB) both++;
      if (m.some((mm, g) => g !== p.a && g !== p.b && mm[i])) others++;
    }
    if (none || both || others) out.push(`${label(c)}: gates ${p.a + 1} and ${p.b + 1}: of ${rx.length} events across their gap, ${none} in neither, ${both} in both, ${others} in another gate`);
  }
  return out;
}

function edgeCases(kinds: EdgeCase["kind"][], n: number): EdgeCase[] {
  const out: EdgeCase[] = [];
  for (const setup of EDGE_SETUPS) for (const space of setup.spaces) for (const kind of kinds) {
    for (const seed of seeds(n, 20000 + 1000 * EDGE_SETUPS.indexOf(setup) + 100 * setup.spaces.indexOf(space) + 10 * kinds.indexOf(kind))) out.push({ seed, setup, space, kind });
  }
  return out;
}

describe("Close gaps leaves no event in two neighbouring gates, or in neither, along each closed gap", () => {
  it("rows of rectangles and two-by-two grids", () => {
    expect(edgeCases(["row", "grid"], 4).flatMap(closeFaults)).toEqual([]);
  });

  it("rows of polygons with sloping facing edges, where their edges are straight on the plot", () => {
    // A raw polygon on a non-linear axis is curved on the plot; Close gaps then adds the other
    // gate's ends as vertices (REND-4), which drawnCounted.test.ts covers for a pair.
    const cases = edgeCases(["polygons"], 4).filter((c) => c.space !== "raw" || c.setup.name === "linear scatter");
    expect(cases.flatMap(closeFaults)).toEqual([]);
  });

  it("leaves no gap between a polygon and either of two neighbours its side runs over, when the side has a vertex between them", () => {
    // _closeGateGaps fits one line per group of facing edges. The polygon's lower side is two
    // edges, each grouped with a different neighbour, so the vertex between them lies on two
    // nearly parallel lines. It once went onto the first line alone, and the next edge ran from
    // one neighbour's line to the other's (XF:GG/close-gaps-split-side); it is now split, one
    // point on each line.
    const cases = edgeCases(["split"], 4).filter((c) => c.space !== "raw" || c.setup.name === "linear scatter");
    expect(cases.flatMap(closeFaults)).toEqual([]);
  });
});

// --- Extend to edges ----------------------------------------------------------------------------

/** Extend one gate of a generated scatter of non-overlapping siblings; what it comes to share with them. */
function extendFaults(c: EdgeCase, where: "beside" | "diagonal"): string[] {
  const r = rng(c.seed);
  const { s, xCh, yCh, frames } = gridSample(c.setup);
  const { F, rect, poly } = builder(s, xCh, yCh, frames, c.space);
  // The gate to extend, near the middle; siblings in the cells around it, some diagonal to it.
  const cx = r.range(0.4, 0.6), cy = r.range(0.4, 0.6), w = r.range(0.06, 0.12), h = r.range(0.06, 0.12);
  const target = r.u() < 0.5 ? rect(F(cx - w, cy - h), F(cx + w, cy + h))
    : poly([F(cx - w, cy - h), F(cx + w, cy - h * r.range(0.6, 1.4)), F(cx + w, cy + h), F(cx - w * r.range(0.6, 1.4), cy + h)]);
  const siblings: Gate[] = [];
  const cellOf: string[] = [];
  const cells: Pt[] = where === "beside" ? [[0, -1], [-1, 0], [1, 0], [0, 1]] : [[-1, -1], [1, -1], [-1, 1], [1, 1]];
  for (const [i, j] of cells) {
    if (r.u() < 0.5) continue;
    const ox = cx + i * r.range(w + 0.06, 0.3), oy = cy + j * r.range(h + 0.06, 0.3);
    const sw = r.range(0.02, 0.05), sh = r.range(0.02, 0.05);
    if (ox - sw < 0.15 || ox + sw > 0.9 || oy - sh < 0.15 || oy + sh > 0.9) continue;
    siblings.push(rect(F(ox - sw, oy - sh), F(ox + sw, oy + sh)));
    cellOf.push(i && j ? "diagonal" : "beside");
  }
  if (!siblings.length) return [];
  const [[x0, x1], [y0, y1]] = frames;
  const rx: number[] = [], ry: number[] = [];
  for (let a = 0; a < 200; a++) for (let b = 0; b < 200; b++) {
    rx.push(s.displayToRaw(xCh, x0 + ((a + 0.31) / 200) * (x1 - x0)));
    ry.push(s.displayToRaw(yCh, y0 + ((b + 0.73) / 200) * (y1 - y0)));
  }
  const before = masksAt(s, [target, ...siblings], xCh, yCh, rx, ry);
  const pgs = [target, ...siblings].map((g) => payloadFor(s, g, frames));
  const out = renderer.extend(rendererData(xCh, yCh, frames, pgs, target.gate_id), target.gate_id);
  if (!out.changed) return [];
  const e = out.notified.find((n) => n.gate_id === target.gate_id)!;
  const after = applyGateEdit(s, target, e.vertices);
  const now = masksAt(s, [after], xCh, yCh, rx, ry)[0];
  const faults: string[] = [];
  siblings.forEach((sib, k) => {
    let shared = 0, wasShared = 0;
    for (let i = 0; i < rx.length; i++) { if (now[i] && before[k + 1][i]) shared++; if (before[0][i] && before[k + 1][i]) wasShared++; }
    if (shared > wasShared) {
      const [sx, sy] = [payloadFor(s, sib, frames).vertices!.map((v) => v[0]), payloadFor(s, sib, frames).vertices!.map((v) => v[1])];
      const px = PLOT_PX[0] / (x1 - x0), py = PLOT_PX[1] / (y1 - y0);
      faults.push(`${label(c)}: the extended ${target.gate_type} takes ${shared} of 40,000 grid points of the ${cellOf[k]} sibling at display x ${Math.min(...sx).toPrecision(4)}..${Math.max(...sx).toPrecision(4)}, y ${Math.min(...sy).toPrecision(4)}..${Math.max(...sy).toPrecision(4)} (${((Math.max(...sx) - Math.min(...sx)) * px).toFixed(0)} x ${((Math.max(...sy) - Math.min(...sy)) * py).toFixed(0)} px)`);
    }
  });
  return faults;
}

const extendCases = (from: number): EdgeCase[] => EDGE_SETUPS.flatMap((setup) => setup.spaces.flatMap((space) => seeds(6, from + 100 * EDGE_SETUPS.indexOf(setup) + 10 * setup.spaces.indexOf(space)).map((seed): EdgeCase => ({ seed, setup, space, kind: "row" }))));

describe("Extend to edges leaves the extended gate sharing no event with a sibling", () => {
  it("siblings above, below, left and right of it stop it", () => {
    const cases = extendCases(70000);
    expect(cases.flatMap((c) => extendFaults(c, "beside"))).toEqual([]);
  });

  it("does not grow a gate over a sibling that lies diagonal to it", () => {
    // _extendSelectedGateToEdges moves each side to the first facing edge in its way. A sibling
    // beyond a corner of the gate is in front of neither side; both sides once ran to the plot's
    // edges and the corner landed past the sibling (XF:GG/extend-over-diagonal-sibling). A
    // sibling the first pass grows over now stops the second pass.
    const cases = extendCases(60000);
    expect(cases.flatMap((c) => extendFaults(c, "diagonal"))).toEqual([]);
  });
});
