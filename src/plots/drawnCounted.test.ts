// @vitest-environment jsdom
//
// Drawn membership equals counted membership (architecture note 2026-12-12, pattern 5). For each
// gate kind and each axis transform GateLab draws on, the events the plot shows inside a gate (read
// from the renderer payload, drawnCounted.ts) are the events the engine counts, and they stay so
// after each edit the plot offers: a drag, a click on the selected gate without moving it, "Extend
// to edges" and "Close gaps". The findings it guards: GATE-1 (a gate drawn below a biex floor),
// GATE-2 (an unmoved click moved an edge below the floor), REND-1 (an ellipse drag under a
// non-affine map moved its centre by the centroid bias), REND-2 (Extend to edges and Close gaps read
// an open rectangle's corners in the wrong order), REND-4 (Close gaps between raw polygons on
// non-linear axes left a gap and an overlap).
//
// Synthetic events only, made here: flow channels FSC-A, SSC-A, CD3 (FITC-A), CD4 (PE-A); mass
// cytometry channels CD3 (Nd142Di), CD4 (Nd144Di). Each case first builds a sample from a coarse
// cloud to find the plot's frame, places the gate in fractions of that frame as a user would draw
// it, and then builds the sample the case tests: a grid over the frame, events below every biex
// floor, and events on and just beside the gate's edges.
//
// jsdom: drawnCounted.ts reads a range as the histogram draws it (HistogramPlot.plotGateInterval).

import { describe, expect, it } from "vitest";
import { Sample, type GateSpaceRef } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { type BiexParams } from "../engine/biex";
import { UNBOUNDED, flowJoCurlForDisplay, isUnbounded, type EllipseGate, type Gate, type PolyRectGate, type QuadrantGate, type TransformSpec } from "../engine/models";
import { rectangleSideFromDisplay } from "./gatePayload";
import {
  applyGateEdit, applyQuadrantMove, applyRangeEdit, compareDrawnCounted, countedMask, draggedVertices, drawnMembership,
  drawnEvents, framesShowingEvery, payloadFor, probeColumns, rangeBodyDrag, rendererData, rendererEdgeActions,
  type Frames, type Pt,
} from "./drawnCounted";
import { getGateMask } from "../engine/gates";
import { ellipseBoundary } from "../engine/ellipse";

const FLOWJO_BIEX: BiexParams = {
  maxValue: 262144, pos: 4.418539922, neg: 0, widthBasis: -100, channelRange: 256, tableChannels: 4096,
};

// --- synthetic samples ---------------------------------------------------------------------------

type Kind = "scatter" | "fluor" | "mass";
interface ChannelDef { name: string; marker: string | null; kind: Kind }
const FSC: ChannelDef = { name: "FSC-A", marker: null, kind: "scatter" };
const SSC: ChannelDef = { name: "SSC-A", marker: null, kind: "scatter" };
const CD3: ChannelDef = { name: "FITC-A", marker: "CD3", kind: "fluor" };
const CD4: ChannelDef = { name: "PE-A", marker: "CD4", kind: "fluor" };
const M_CD3: ChannelDef = { name: "Nd142Di", marker: "CD3", kind: "mass" };
const M_CD4: ChannelDef = { name: "Nd144Di", marker: "CD4", kind: "mass" };

const logspace = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a * Math.pow(b / a, i / (n - 1)));
const linspace = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));

/** A coarse cloud per channel kind; fluorescence reaches far below every biex floor. */
function cloud(kind: Kind): number[] {
  if (kind === "scatter") return [-2000, ...linspace(0, 250000, 30)];
  if (kind === "fluor") return [-20000, -9000, -5000, -2500, ...linspace(-1500, 1500, 12), ...logspace(1600, 200000, 16)];
  return [-2, 0, 0.5, ...logspace(1, 10000, 24)];
}

/** Events below a biex axis's floor: drawn on the floor, the case GATE-1 is about. */
const BELOW_FLOOR = [-20000, -9000, -5000, -2500];
/** Events above the top of FlowJo's biex table (raw 262,868): drawn on its ceiling. */
const ABOVE_CEILING = [300000, 1e6];

function makeSample(instrument: "flow" | "cytof", defs: ChannelDef[], cols: number[][]): Sample {
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: cols[0].length, instrument, keywords: {}, spillover: null,
    channels: defs.map((d, index) => ({ index, name: d.name, marker: d.marker, bits: 32, range: 262144 })),
    columns: cols.map((c) => Float32Array.from(c)),
  } as unknown as FcsFile;
  return new Sample(fcs);
}

// --- axis setups ---------------------------------------------------------------------------------

type Space = "raw" | "display" | "flog" | "legacy";
interface Setup {
  name: string;
  instrument: "flow" | "cytof";
  x: ChannelDef;
  y: ChannelDef;
  configure(s: Sample): void;
  /** The gate spaces a gate on these axes can be held in. */
  spaces: Space[];
  /** Whether the y axis has a biex floor events are drawn on. */
  floor?: boolean;
}

const idx = (s: Sample, d: ChannelDef) => s.channels.findIndex((c) => c.pnn === d.name || c.key === d.name);
const keyOf = (s: Sample, d: ChannelDef) => s.channels[idx(s, d)].key;
const onBiex = (s: Sample, d: ChannelDef) => {
  const i = idx(s, d);
  s.setFluorScale(i, "biex");
  if (!s.setFluorBiexParams(i, FLOWJO_BIEX)) throw new Error("biex refused");
};

const SETUPS: Setup[] = [
  {
    name: "linear scatter", instrument: "flow", x: FSC, y: SSC, spaces: ["raw", "display"],
    configure: (s) => { s.setScatterScale(idx(s, FSC), "linear"); s.setScatterScale(idx(s, SSC), "linear"); },
  },
  {
    name: "arcsinh scatter", instrument: "flow", x: FSC, y: SSC, spaces: ["raw", "display"],
    configure: (s) => { s.setScatterScale(idx(s, FSC), "arcsinh"); s.setScatterScale(idx(s, SSC), "arcsinh"); },
  },
  {
    name: "logicle", instrument: "flow", x: CD3, y: CD4, spaces: ["raw", "display", "flog"],
    configure: (s) => { s.setFluorScale(idx(s, CD3), "logicle"); s.setFluorScale(idx(s, CD4), "logicle"); },
  },
  {
    name: "arcsinh", instrument: "flow", x: CD3, y: CD4, spaces: ["raw", "display"],
    configure: (s) => { s.setFluorScale(idx(s, CD3), "arcsinh"); s.setFluorScale(idx(s, CD4), "arcsinh"); },
  },
  {
    name: "biex", instrument: "flow", x: CD3, y: CD4, spaces: ["raw", "display", "flog"], floor: true,
    configure: (s) => { onBiex(s, CD3); onBiex(s, CD4); },
  },
  {
    name: "linear x biex", instrument: "flow", x: FSC, y: CD4, spaces: ["raw", "display"], floor: true,
    configure: (s) => { s.setScatterScale(idx(s, FSC), "linear"); onBiex(s, CD4); },
  },
  {
    name: "CyTOF arcsinh", instrument: "cytof", x: M_CD3, y: M_CD4, spaces: ["legacy", "display"],
    configure: () => {},
  },
];

const defsOf = (setup: Setup): ChannelDef[] => setup.instrument === "cytof" ? [M_CD3, M_CD4] : [FSC, SSC, CD3, CD4];

/**
 * Gating-ML 2.0's flog over FlowJo's commonest range, as a Gating-ML import now holds it (standard:
 * no value at or below zero): a log display a gate can be stored in.
 */
const FLOG: TransformSpec = { kind: "flog", T: 262144, M: 4.5, standard: true };

function spaceFields(s: Sample, space: Space, xCh: string, yCh: string): GateSpaceRef {
  if (space === "legacy") return {};
  if (space === "flog") return { space: "display", transforms: { [xCh]: FLOG, [yCh]: FLOG } };
  return s.newGateSpaceFields(space, xCh, yCh);
}

// --- the gates, placed in fractions of the frame ------------------------------------------------

type GateKind = "rectangle" | "rectangle open top" | "rectangle open left" | "polygon" | "ellipse" | "range" | "quadrant" | "curly quadrant" | "spider quadrant"
  | "rectangle below floor" | "polygon below floor" | "range near floor" | "quadrant on floor";

type Base = { name: string; color: string; label_offset: null } & GateSpaceRef;
interface Built { gate: Gate; neighbour?: Gate; wall?: Gate }

/**
 * Whether a gate of this kind can be held in this space on these axes: a curly or spider quadrant
 * is created in the display it is drawn on (GateModals); the floor cases need a biex y axis and a
 * raw gate, the space a flow gate is drawn in.
 */
function applicable(setup: Setup, kind: GateKind, space: Space): boolean {
  if (kind.endsWith("floor")) return !!setup.floor && space === "raw";
  if (kind === "curly quadrant" || kind === "spider quadrant") return space === "display" || space === "legacy";
  return true;
}

let nextId = 0;
const gid = () => `g${++nextId}`;

/** Rounds a raw-space coordinate to the float32 value an event can hold, so events can sit on it. */
const onFloat32 = (space: Space, v: number) => (space === "raw" && !isUnbounded(v) ? Math.fround(v) : v);

function buildGate(s0: Sample, setup: Setup, kind: GateKind, space: Space): Built | null {
  const xCh = keyOf(s0, setup.x), yCh = keyOf(s0, setup.y);
  const [[x0, x1], [y0, y1]] = framesShowingEvery(s0, xCh, yCh);
  // A flog gate sits above zero, where flog has values: an event at or below zero is in no flog
  // gate (Gating-ML 2.0), so the cases test it where it holds events (see FLOG-0 below).
  const F = space === "flog"
    ? (fx: number, fy: number): Pt => [x0 + (0.4 + 0.55 * fx) * (x1 - x0), y0 + (0.4 + 0.55 * fy) * (y1 - y0)]
    : (fx: number, fy: number): Pt => [x0 + fx * (x1 - x0), y0 + fy * (y1 - y0)];
  const fields = spaceFields(s0, space, xCh, yCh);
  const toGate = ([dx, dy]: Pt): Pt => [onFloat32(space, s0.displayToGate(fields, xCh, dx)), onFloat32(space, s0.displayToGate(fields, yCh, dy))];
  const rectSide = (ch: string, v: number) => onFloat32(space, rectangleSideFromDisplay(s0, fields, ch, v));
  const base: Base = { name: kind.replace(/ /g, "_"), color: "#000", label_offset: null, ...fields };
  const rect = (a: Pt, b: Pt, ch: [string, string] = [xCh, yCh]): PolyRectGate => {
    const [ax, ay] = [rectSide(ch[0], a[0]), rectSide(ch[1], a[1])];
    const [bx, by] = [rectSide(ch[0], b[0]), rectSide(ch[1], b[1])];
    return { ...base, gate_id: gid(), gate_type: "rectangle", x_channel: ch[0], y_channel: ch[1], vertices: [[ax, ay], [bx, ay], [bx, by], [ax, by]] };
  };
  const poly = (pts: Pt[]): PolyRectGate => ({ ...base, gate_id: gid(), gate_type: "polygon", x_channel: xCh, y_channel: yCh, vertices: pts.map(toGate) });
  if (!applicable(setup, kind, space)) return null;
  const built = placeGate(kind, F, rect, poly, toGate, rectSide, base, fields, [xCh, yCh], [[x0, x1], [y0, y1]], s0);
  if (!built) return null;
  // Something on the plot for "Extend to edges" to stop at, so the extended gate leaves events out.
  return { ...built, wall: rect(F(0.86, 0.05), F(0.97, 0.95)) };
}

function placeGate(
  kind: GateKind, F: (fx: number, fy: number) => Pt, rect: (a: Pt, b: Pt, ch?: [string, string]) => PolyRectGate,
  poly: (pts: Pt[]) => PolyRectGate, toGate: (p: Pt) => Pt, rectSide: (ch: string, v: number) => number,
  base: Base, fields: GateSpaceRef, [xCh, yCh]: [string, string], [[x0, x1], [y0, y1]]: Frames, s0: Sample,
): Built | null {
  switch (kind) {
    case "rectangle":
      return { gate: rect(F(0.3, 0.3), F(0.7, 0.72)), neighbour: rect(F(0.74, 0.33), F(0.92, 0.75)) };
    case "rectangle open top": {
      const g = rect(F(0.3, 0.35), F(0.7, 0.9));
      g.vertices = g.vertices.map(([x, y], i) => [x, i >= 2 ? UNBOUNDED : y]);
      return { gate: g };
    }
    case "rectangle open left": {
      const g = rect(F(0.1, 0.3), F(0.6, 0.7));
      g.vertices = g.vertices.map(([x, y], i) => [i === 0 || i === 3 ? -UNBOUNDED : x, y]);
      return { gate: g };
    }
    case "polygon":
      // The neighbour's facing edge runs 4 % of the plot from the gate's, both sloping (REND-4).
      return {
        gate: poly([F(0.05, 0.15), F(0.25, 0.15), F(0.65, 0.75), F(0.05, 0.75)]),
        neighbour: poly([F(0.33, 0.12), F(0.95, 0.12), F(0.95, 0.9), F(0.8, 0.9)]),
      };
    case "ellipse": {
      // Drawn as an ellipse on screen (display space, GateModals); a raw one is an import.
      const c = F(0.5, 0.5);
      // Semi-axes of 22 % and 12 % of the plot, tilted on the plot: the covariance in display
      // units, carried into the gate's space by the slope of display -> gate at the centre.
      const a = 0.22, b = 0.12, t = Math.PI / 7;
      const X = x1 - x0, Y = y1 - y0;
      const cov = ([kx, ky]: [number, number]): [[number, number], [number, number]] => {
        const sxx = (a * a * Math.cos(t) ** 2 + b * b * Math.sin(t) ** 2) * X * X;
        const syy = (a * a * Math.sin(t) ** 2 + b * b * Math.cos(t) ** 2) * Y * Y;
        const sxy = (a * a - b * b) * Math.sin(t) * Math.cos(t) * X * Y;
        return [[sxx * kx * kx, sxy * kx * ky], [sxy * kx * ky, syy * ky * ky]];
      };
      const slope = (ch: string, v: number, span: number) => {
        const h = span * 1e-3;
        return (s0.displayToGate(fields, ch, v + h) - s0.displayToGate(fields, ch, v - h)) / (2 * h);
      };
      const g: EllipseGate = {
        ...base, gate_id: gid(), gate_type: "ellipse", x_channel: xCh, y_channel: yCh,
        mean: [s0.displayToGate(fields, xCh, c[0]), s0.displayToGate(fields, yCh, c[1])],
        covariance: cov([slope(xCh, c[0], x1 - x0), slope(yCh, c[1], y1 - y0)]),
        distance_square: 1,
      };
      return { gate: g };
    }
    case "range": {
      // [[lo, lo], [hi, lo], [hi, hi], [lo, hi]], as App's onNewRange hands it to the dialog.
      const lo = rectSide(xCh, F(0.3, 0)[0]), hi = rectSide(xCh, F(0.7, 0)[0]);
      return { gate: { ...base, gate_id: gid(), gate_type: "rectangle", x_channel: xCh, y_channel: xCh, vertices: [[lo, lo], [hi, lo], [hi, hi], [lo, hi]] } };
    }
    case "quadrant":
      return { gate: { ...base, gate_id: gid(), gate_type: "quadrant", x_channel: xCh, y_channel: yCh, center: toGate(F(0.45, 0.5)) } };
    case "curly quadrant": {
      // Created in display space whatever the selector says (GateModals), as FlowJo's bend.
      return {
        gate: {
          ...base, gate_id: gid(), gate_type: "quadrant", x_channel: xCh, y_channel: yCh, center: toGate(F(0.4, 0.4)),
          curl: flowJoCurlForDisplay(x1 - x0, y1 - y0),
        },
      };
    }
    case "spider quadrant": {
      // Arms leaning, their ends on a box past every event (GateModals.axisArms, then dragged).
      const bx0 = x0 - 0.1 * (x1 - x0), bx1 = x1 + 0.1 * (x1 - x0), by0 = y0 - 0.1 * (y1 - y0), by1 = y1 + 0.1 * (y1 - y0);
      const c = F(0.45, 0.5);
      const g: QuadrantGate = {
        ...base, gate_id: gid(), gate_type: "quadrant", x_channel: xCh, y_channel: yCh, center: toGate(c),
        arms: {
          down: toGate([c[0] - 0.12 * (x1 - x0), by0]),
          right: toGate([bx1, c[1] + 0.1 * (y1 - y0)]),
          up: toGate([c[0] + 0.1 * (x1 - x0), by1]),
          left: toGate([bx0, c[1] - 0.08 * (y1 - y0)]),
        },
      };
      return { gate: g };
    }
    case "rectangle below floor":
      // GATE-1: the lower side drawn below the floor of the biex y axis.
      return { gate: rect(F(0.3, 0.01), F(0.7, 0.5)) };
    case "polygon below floor":
      // GATE-1 for a polygon: two vertices drawn below the floor of the biex y axis.
      return { gate: poly([F(0.3, 0.01), F(0.7, 0.01), F(0.7, 0.5), F(0.3, 0.5)]) };
    case "range near floor": {
      // A range on the biex axis whose lower end sits just above the floor; a drag takes it below.
      const yc = yCh;
      const lo = rectSide(yc, F(0, 0.09)[1]), hi = rectSide(yc, F(0, 0.5)[1]);
      return { gate: { ...base, gate_id: gid(), gate_type: "rectangle", x_channel: yc, y_channel: yc, vertices: [[lo, lo], [hi, lo], [hi, hi], [lo, hi]] } };
    }
    case "quadrant on floor":
      // A crosshair whose horizontal line is drawn on the floor of the biex y axis.
      return { gate: { ...base, gate_id: gid(), gate_type: "quadrant", x_channel: xCh, y_channel: yCh, center: toGate([F(0.45, 0)[0], s0.rawToDisplay(yCh, -Infinity)]) } };
  }
}

/**
 * Events on and beside the gate's edges, in raw values: on a rectangle's or quadrant's edge (raw
 * gates, whose edges lie on float32 values) and 1e-4 of the plot either side of it; on a polygon's
 * edges (raw gates); 4 % inside and outside an ellipse's boundary. An event on an ellipse's boundary
 * is left out: the quadratic form decides it by its rounding, and the plot draws the boundary as 64
 * chords.
 */
function edgeEvents(s0: Sample, gate: Gate): [number, number][] {
  const out: [number, number][] = [];
  const xCh = gate.x_channel, yCh = gate.y_channel;
  const raw = s0.gateSpace(gate) === "raw";
  const [[x0, x1], [y0, y1]] = framesShowingEvery(s0, xCh, yCh);
  const dxs = linspace(x0 + 0.05 * (x1 - x0), x1 - 0.05 * (x1 - x0), 9);
  const dys = linspace(y0 + 0.05 * (y1 - y0), y1 - 0.05 * (y1 - y0), 9);
  const toRawX = (d: number) => s0.displayToRaw(xCh, d), toRawY = (d: number) => s0.displayToRaw(yCh, d);
  const step = [1e-4 * (x1 - x0), 1e-4 * (y1 - y0)];
  // A coordinate in gate space, on the edge (raw gates only) and 1e-4 of the plot either side.
  const around = (ch: string, k: 0 | 1, v: number): number[] => {
    if (isUnbounded(v)) return [];
    const r = s0.gateToRaw(gate, ch, v);
    const d = s0.rawToDisplay(ch, r);
    return [...(raw ? [r] : []), s0.displayToRaw(ch, d - step[k]), s0.displayToRaw(ch, d + step[k])];
  };
  if (gate.gate_type === "rectangle" && xCh === yCh) {
    for (const v of new Set(gate.vertices.map((p) => p[0]))) for (const r of around(xCh, 0, v)) out.push([r, r]);
    return out;
  }
  if (gate.gate_type === "rectangle") {
    for (const v of new Set(gate.vertices.map((p) => p[0]))) for (const r of around(xCh, 0, v)) for (const d of dys) out.push([r, toRawY(d)]);
    for (const v of new Set(gate.vertices.map((p) => p[1]))) for (const r of around(yCh, 1, v)) for (const d of dxs) out.push([toRawX(d), r]);
  } else if (gate.gate_type === "polygon") {
    const vs = gate.vertices;
    for (let i = 0; i < vs.length; i++) {
      const a = vs[i], b = vs[(i + 1) % vs.length];
      for (const t of [0, 0.25, 0.5, 0.75]) {
        const p: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const r: Pt = [s0.gateToRaw(gate, xCh, p[0]), s0.gateToRaw(gate, yCh, p[1])];
        if (raw) out.push(r);
      }
    }
  } else if (gate.gate_type === "ellipse") {
    const [mx, my] = gate.mean;
    for (const [bx, by] of ellipseBoundary(gate, 16)) {
      for (const f of [0.96, 1.04]) {
        out.push([s0.gateToRaw(gate, xCh, mx + (bx - mx) * f), s0.gateToRaw(gate, yCh, my + (by - my) * f)]);
      }
    }
  } else if (gate.gate_type === "quadrant") {
    const [cx, cy] = gate.center;
    for (const r of around(xCh, 0, cx)) for (const d of dys) out.push([r, toRawY(d)]);
    for (const r of around(yCh, 1, cy)) for (const d of dxs) out.push([toRawX(d), r]);
  }
  return out;
}

/** The sample a case tests: a grid over the frame, events below every floor, and the edge events. */
function caseSample(setup: Setup, s0: Sample, gates: Gate[]): Sample {
  const defs = defsOf(setup);
  const xi = defs.indexOf(setup.x), yi = defs.indexOf(setup.y);
  const xCh = keyOf(s0, setup.x), yCh = keyOf(s0, setup.y);
  const [[x0, x1], [y0, y1]] = framesShowingEvery(s0, xCh, yCh);
  const gx = linspace(x0 + 0.02 * (x1 - x0), x1 - 0.02 * (x1 - x0), 24).map((d) => s0.displayToRaw(xCh, d));
  const gy = linspace(y0 + 0.02 * (y1 - y0), y1 - 0.02 * (y1 - y0), 24).map((d) => s0.displayToRaw(yCh, d));
  const pts: [number, number][] = [];
  for (const x of gx) for (const y of gy) pts.push([x, y]);
  if (setup.y.kind === "fluor") for (const y of BELOW_FLOOR) for (const x of gx.filter((_, i) => i % 3 === 0)) pts.push([x, y]);
  if (setup.x.kind === "fluor") for (const x of BELOW_FLOOR) for (const y of gy.filter((_, i) => i % 3 === 0)) pts.push([x, y]);
  if (setup.floor) for (const y of ABOVE_CEILING) for (const x of gx.filter((_, i) => i % 3 === 0)) pts.push([x, y]);
  for (const g of gates) pts.push(...edgeEvents(s0, g));
  const cols = defs.map((d, k) => (k === xi ? pts.map((p) => p[0]) : k === yi ? pts.map((p) => p[1]) : pts.map(() => (d.kind === "scatter" ? 50000 : 100))));
  const s = makeSample(setup.instrument, defs, cols);
  setup.configure(s);
  return s;
}

function coarseSample(setup: Setup): Sample {
  const defs = defsOf(setup);
  const xs = cloud(setup.x.kind), ys = cloud(setup.y.kind);
  const pts: [number, number][] = [];
  for (const x of xs) for (const y of ys) pts.push([x, y]);
  const xi = defs.indexOf(setup.x), yi = defs.indexOf(setup.y);
  const cols = defs.map((d, k) => (k === xi ? pts.map((p) => p[0]) : k === yi ? pts.map((p) => p[1]) : pts.map(() => (d.kind === "scatter" ? 50000 : 100))));
  const s = makeSample(setup.instrument, defs, cols);
  setup.configure(s);
  return s;
}

// --- assertions ------------------------------------------------------------------------------------

const quadrantsOf = (g: Gate) => (g.gate_type === "quadrant" ? [1, 2, 3, 4] : [undefined]);

/** Drawn equals counted for every quadrant of the gate, with events on both sides. */
function expectDrawnIsCounted(s: Sample, gate: Gate, frames: Frames, when: string): void {
  for (const q of quadrantsOf(gate)) {
    const r = compareDrawnCounted(s, gate, frames, { quadrant: q });
    const label = `${gate.name}${q ? ` Q${q}` : ""} ${when}`;
    expect(r.insideCount, `${label}: events counted inside`).toBeGreaterThan(0);
    expect(r.outsideCount, `${label}: events counted outside`).toBeGreaterThan(0);
    const show = r.differing.slice(0, 5).map((i) => {
      const { xs, ys } = drawnEvents(s, gate.x_channel, gate.y_channel);
      return `#${i} at display (${xs[i].toPrecision(6)}, ${ys[i].toPrecision(6)}) drawn ${r.drawn[i]} counted ${r.counted[i]}`;
    });
    expect(r.differing, `${label}: events drawn and counted differently: ${show.join("; ")}`).toEqual([]);
    // The drawing tolerance excuses only a handful of events hugging a curved edge.
    expect(r.withinDrawingTolerance.length, `${label}: events within the drawing tolerance`).toBeLessThanOrEqual(Math.max(3, r.counted.length * 0.01));
  }
}

function masksOf(s: Sample, gate: Gate): Uint8Array[] {
  return quadrantsOf(gate).map((q) => countedMask(s, gate, q));
}

// --- the matrix ------------------------------------------------------------------------------------

type Edit = "none" | "click" | "drag" | "drag down" | "extend" | "close gaps";
const KINDS: GateKind[] = ["rectangle", "rectangle open top", "rectangle open left", "polygon", "ellipse", "range", "quadrant", "curly quadrant", "spider quadrant",
  "rectangle below floor", "polygon below floor", "range near floor", "quadrant on floor"];

function editsFor(kind: GateKind): Edit[] {
  if (kind === "range" || kind === "range near floor") return ["none", "drag", "drag down"]; // a click sends no edit (HistogramPlot)
  if (kind.includes("quadrant")) return ["none", "click", "drag", "drag down"];
  if (kind === "ellipse") return ["none", "click", "drag", "drag down"];
  const edits: Edit[] = ["none", "click", "drag", "drag down", "extend"];
  if (kind === "rectangle" || kind === "polygon") edits.push("close gaps");
  return edits;
}

/**
 * Cases that disagree on master (baccff87) because of a defect not yet fixed, by finding. Each is
 * run as it.fails, so the suite says so when one is fixed. None has a finding id in the register
 * of 2026-12-12; each is a variant of the finding named.
 */
const DEFECTS: { reason: string; cases: string[] }[] = [
  {
    // gatePayload.ts: GateModals and gateVerticesFromPlot convert a polygon vertex with
    // displayToGate, which lands at the table's first raw value; only rectangles get
    // rectangleSideFromDisplay. The events below the table are drawn on the bottom edge.
    reason: "GATE-1 variant: a polygon vertex drawn or extended below a biex floor is stored at the table's start, leaving out the events drawn on the floor",
    cases: [
      ...["none", "click", "drag", "drag down", "extend"].flatMap((e) => [`biex | polygon below floor | raw | ${e}`, `linear x biex | polygon below floor | raw | ${e}`]),
      "biex | polygon | raw | extend", "linear x biex | polygon | raw | extend",
    ],
  },
  {
    // App.tsx onRangeEdit converts a dragged end with displayToGate, not rectangleSideFromDisplay.
    reason: "GATE-1 variant: a range end dragged below a biex floor is stored at the table's start, leaving out the events drawn on the floor",
    cases: ["biex | range near floor | raw | drag down", "linear x biex | range near floor | raw | drag down"],
  },
  {
    reason: "GATE-1 variant: a raw quadrant centred on a biex floor puts the events drawn on its divider below it",
    cases: ["none", "click", "drag", "drag down"].flatMap((e) => [`biex | quadrant on floor | raw | ${e}`, `linear x biex | quadrant on floor | raw | ${e}`]),
  },
  {
    // rectangleSideFromDisplay opens a side drawn at or below the floor, not one at or above the
    // top of the table (raw 262,868 for FlowJo's 262,144 biex).
    reason: "GATE-1 variant at the top of a biex axis: a side extended to the plot's top is stored at the table's end, leaving out the events drawn on the ceiling",
    cases: ["rectangle", "rectangle open left", "rectangle below floor"].flatMap((k) => [`biex | ${k} | raw | extend`, `linear x biex | ${k} | raw | extend`]),
  },
  {
    // App.tsx onQuadrantMove converts the unmoved centre through the display and back.
    reason: "GATE-2 variant: a click on a raw quadrant's centre moves it by a rounding error, and events on its divider change quadrant",
    cases: ["logicle | quadrant | raw | click", "biex | quadrant | raw | click", "linear x biex | quadrant | raw | click"],
  },
  {
    // The renderer hands back every corner through its pixel scale (zx.invert(zx(v))), so
    // gateVerticesFromPlot no longer sees the sides Close gaps did not move as unmoved.
    reason: "GATE-2 variant: Close gaps moves a rectangle's or polygon's unmoved sides by a rounding error, and events on them change membership",
    cases: [
      ...["linear scatter", "arcsinh scatter", "logicle", "arcsinh", "biex", "linear x biex"].map((s) => `${s} | rectangle | raw | close gaps`),
      "linear scatter | polygon | raw | close gaps",
    ],
  },
  {
    // Gating-ML 2.0's flog has no value at or below zero, so an event there is in no flog gate,
    // while the plot draws it inside one that reaches below zero. Sample.rawToGate also stores a
    // vertex dragged below zero as forward(Number.MIN_VALUE), which underflows to -Infinity.
    reason: "FLOG-0: events at or below zero are in no flog gate but are drawn inside one reaching below zero; a vertex dragged there becomes -Infinity",
    cases: [
      ...["none", "click", "drag", "drag down"].flatMap((e) => [`logicle | quadrant | flog | ${e}`, `biex | quadrant | flog | ${e}`]),
      ...["none", "click", "drag", "drag down", "extend"].flatMap((e) => [`logicle | rectangle open left | flog | ${e}`, `biex | rectangle open left | flog | ${e}`]),
      ...["rectangle", "rectangle open top", "polygon"].flatMap((k) => [`logicle | ${k} | flog | extend`, `biex | ${k} | flog | extend`]),
      "logicle | polygon | flog | drag down",
    ],
  },
];
const KNOWN: Record<string, string> = Object.fromEntries(DEFECTS.flatMap((d) => d.cases.map((c) => [c, d.reason])));

interface Case { setup: Setup; kind: GateKind; space: Space; edit: Edit }
const CASES: Case[] = [];
for (const setup of SETUPS) {
  for (const kind of KINDS) {
    for (const space of setup.spaces) {
      if (!applicable(setup, kind, space)) continue;
      for (const edit of editsFor(kind)) CASES.push({ setup, kind, space, edit });
    }
  }
}

const keyOfCase = (c: Case) => `${c.setup.name} | ${c.kind} | ${c.space} | ${c.edit}`;

const renderer = rendererEdgeActions();

function runCase({ setup, kind, space, edit }: Case): void {
  const s0 = coarseSample(setup);
  const built = buildGate(s0, setup, kind, space);
  if (!built) throw new Error("no gate built for an applicable case");
  const { gate, neighbour } = built;
  const s = caseSample(setup, s0, neighbour ? [gate, neighbour] : [gate]);
  const xCh = gate.x_channel, yCh = gate.y_channel;
  // A range is drawn on the histogram of its one channel.
  const viewFrames: Frames = framesShowingEvery(s, xCh, yCh);
  const [[x0, x1], [y0, y1]] = viewFrames;

  expectDrawnIsCounted(s, gate, viewFrames, "as drawn");
  if (edit === "none") return;

  const before = masksOf(s, gate);
  const pg = payloadFor(s, gate, viewFrames);
  let after: Gate;
  // The display geometry the user let go of, where it is drawn exactly, for the drop check below.
  let dropped: ReturnType<typeof payloadFor> | null = null;
  const step: Pt = edit === "drag" ? [0.05 * (x1 - x0), 0.04 * (y1 - y0)] : edit === "drag down" ? [0.03 * (x1 - x0), -0.06 * (y1 - y0)] : [0, 0];

  if (edit === "click" || edit === "drag" || edit === "drag down") {
    if (gate.gate_type === "rectangle" && gate.x_channel === gate.y_channel) {
      const moved = rangeBodyDrag(pg, (edit === "drag" ? 0.05 : -0.06) * (x1 - x0));
      after = applyRangeEdit(s, gate, moved);
      const lo = moved.lo ?? Math.min(...pg.vertices!.map((v) => v[0]));
      const hi = moved.hi ?? Math.max(...pg.vertices!.map((v) => v[0]));
      dropped = { ...pg, vertices: [[lo, lo], [hi, lo], [hi, hi], [lo, hi]] };
    } else if (gate.gate_type === "quadrant") {
      const c: Pt = [pg.center![0] + step[0], pg.center![1] + step[1]];
      after = applyQuadrantMove(s, gate, c);
      if (!gate.arms && !gate.curl) dropped = { ...pg, center: c };
    } else {
      const verts = draggedVertices(pg, step[0], step[1]);
      after = applyGateEdit(s, gate, verts);
      if (gate.gate_type === "rectangle") dropped = { ...pg, vertices: verts };
      if (gate.gate_type === "polygon" && edit !== "click") {
        // Each vertex lands where it was dropped.
        const landed = payloadFor(s, after, viewFrames).vertices!;
        landed.forEach((p, i) => {
          expect(Math.abs(p[0] - verts[i][0]) / (x1 - x0), `${gate.name}: vertex ${i} x lands where dropped`).toBeLessThan(1e-6);
          expect(Math.abs(p[1] - verts[i][1]) / (y1 - y0), `${gate.name}: vertex ${i} y lands where dropped`).toBeLessThan(1e-6);
        });
      }
      if (gate.gate_type === "ellipse" && after.gate_type === "ellipse") {
        // The mean moves on the plot by the drag's step (REND-1).
        const meanAt = (g: EllipseGate): Pt => [s.gateToDisplay(g, xCh, g.mean[0]), s.gateToDisplay(g, yCh, g.mean[1])];
        const [b, a] = [meanAt(gate), meanAt(after)];
        expect(Math.abs(a[0] - b[0] - step[0]) / (x1 - x0), `${gate.name}: mean x moves by the step`).toBeLessThan(1e-6);
        expect(Math.abs(a[1] - b[1] - step[1]) / (y1 - y0), `${gate.name}: mean y moves by the step`).toBeLessThan(1e-6);
      }
    }
    if (edit === "click") {
      masksOf(s, after).forEach((m, k) => expect(Array.from(m), `${gate.name}: a click leaves the events where they were${quadrantsOf(gate)[k] ? ` (Q${k + 1})` : ""}`).toEqual(Array.from(before[k])));
    }
  } else if (edit === "extend") {
    const out = renderer.extend(rendererData(xCh, yCh, viewFrames, [pg, payloadFor(s, built.wall!, viewFrames)], gate.gate_id), gate.gate_id);
    expect(out.changed, `${gate.name}: Extend to edges changes the gate`).toBe(true);
    const e = out.notified.find((n) => n.gate_id === gate.gate_id)!;
    after = applyGateEdit(s, gate, e.vertices);
    if (gate.gate_type === "rectangle") dropped = { ...pg, vertices: e.vertices };
    // Extending with nothing in the way only grows the gate (REND-2: an open side kept open).
    const lost = Array.from(before[0]).filter((v, i) => v && !countedMask(s, after)[i]).length;
    expect(lost, `${gate.name}: events Extend to edges dropped`).toBe(0);
  } else {
    // Close gaps between the gate and its neighbour.
    const other = neighbour!;
    const pgs = [pg, payloadFor(s, other, viewFrames)];
    const out = renderer.close(rendererData(xCh, yCh, viewFrames, pgs, null));
    expect(out.changed, "Close gaps changes the gates").toBe(true);
    const byId = Object.fromEntries(out.notified.map((n) => [n.gate_id, n.vertices]));
    after = byId[gate.gate_id] ? applyGateEdit(s, gate, byId[gate.gate_id]) : gate;
    const otherAfter = byId[other.gate_id] ? applyGateEdit(s, other, byId[other.gate_id]) : other;
    expectDrawnIsCounted(s, otherAfter, viewFrames, "(the neighbour) after Close gaps");
    // Along the closed edge, events a little either side of it are in exactly one gate (REND-4).
    const A = byId[gate.gate_id] ?? pg.vertices!, B = byId[other.gate_id] ?? pgs[1].vertices!;
    const p = B.reduce((m, v) => (v[0] < m[0] ? v : m)), q = A.reduce((m, v) => (v[0] > m[0] ? v : m));
    const pp: Pt = gate.gate_type === "rectangle" ? [q[0], Math.max(Math.min(...A.map((v) => v[1])), Math.min(...B.map((v) => v[1])))] : p;
    const qq: Pt = gate.gate_type === "rectangle" ? [q[0], Math.min(Math.max(...A.map((v) => v[1])), Math.max(...B.map((v) => v[1])))] : q;
    const nx = -(qq[1] - pp[1]) / (y1 - y0), ny = (qq[0] - pp[0]) / (x1 - x0), len = Math.hypot(nx, ny);
    const rx: number[] = [], ry: number[] = [];
    for (let t = 0.05; t <= 0.95; t += 0.01) {
      for (const k of [-0.02, -0.01, -0.005, -0.002, 0.002, 0.005, 0.01, 0.02]) {
        const dx = pp[0] + (qq[0] - pp[0]) * t + (nx / len) * k * (x1 - x0);
        const dy = pp[1] + (qq[1] - pp[1]) * t + (ny / len) * k * (y1 - y0);
        rx.push(s.displayToRaw(xCh, dx)); ry.push(s.displayToRaw(yCh, dy));
      }
    }
    const inA = getGateMask(after, probeColumns(s, after, { [xCh]: rx, [yCh]: ry }));
    const inB = getGateMask(otherAfter, probeColumns(s, otherAfter, { [xCh]: rx, [yCh]: ry }));
    let neither = 0, both = 0;
    for (let i = 0; i < rx.length; i++) { if (!inA[i] && !inB[i]) neither++; if (inA[i] && inB[i]) both++; }
    expect({ neither, both }, `of ${rx.length} events straddling the closed edge`).toEqual({ neither: 0, both: 0 });
  }

  expectDrawnIsCounted(s, after, viewFrames, `after ${edit}`);
  if (dropped) {
    // Where the gate is drawn exactly, the events inside what was let go of are the events counted.
    const { xs, ys } = drawnEvents(s, xCh, xCh === yCh ? xCh : yCh);
    quadrantsOf(after).forEach((q) => {
      const shown = drawnMembership(dropped!, xs, ys, viewFrames, { quadrant: q, edgesDecided: s.gateSpace(after) === "raw" });
      const counted = countedMask(s, after, q);
      const diff = Array.from(counted).flatMap((v, i) => (v !== shown.inside[i] && !shown.near[i] ? [i] : []));
      expect(diff, `${gate.name}${q ? ` Q${q}` : ""}: events inside the dropped ${edit} that are counted otherwise`).toEqual([]);
    });
  }
}

describe("drawn membership equals counted membership", () => {
  it("covers every gate kind, transform and edit, and names only cases it runs as known", () => {
    expect(new Set(CASES.map((c) => c.kind)).size).toBe(KINDS.length);
    expect(new Set(CASES.map((c) => c.setup.name)).size).toBe(SETUPS.length);
    expect(new Set(CASES.map((c) => c.edit)).size).toBe(6);
    const keys = new Set(CASES.map(keyOfCase));
    expect(Object.keys(KNOWN).filter((k) => !keys.has(k))).toEqual([]);
  });
  for (const c of CASES) {
    const key = keyOfCase(c);
    const known = KNOWN[key];
    if (known) it.fails(`${key} (${known})`, () => runCase(c));
    else it(key, () => runCase(c));
  }
});
