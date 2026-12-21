// drawnCounted.ts — test support for the invariant "drawn membership equals counted membership"
// (architecture note 2026-12-12, pattern 5). Imported by drawnCounted.test.ts only; nothing in the
// app imports it.
//
// Given a sample and a gate, it builds the renderer payload the app sends (buildPlotGates), decides
// from that payload alone which events the plot shows inside the gate, decides with the engine
// (getGateMask on the gate's own columns) which events are counted, and names the events on which
// the two differ. It also replays the plot's edit actions through the code App and the renderer
// run: the patched renderer's own "Extend to edges" and "Close gaps", and App's conversion of a
// gate_edit, a quadrant move and a range edit back into the gate's space.
//
// Where an event is drawn: the plot draws each event at its display value, the float32
// Sample.displayColumn the payload carries (x_b64, y_b64). A gate is drawn from the payload's
// display geometry, in doubles.
//
// Boundary convention (the engine's, gates.ts): an event on a gate's edge is inside. A rectangle,
// polygon and ellipse hold their boundary; a quadrant's divider belongs to its upper/right side.
// On the plot an event counts as on an edge within EXACT_TOL of the plot's span on each axis, which
// is far below a pixel and covers the float32 rounding of the drawn event (about 6e-8 of a value).
// That decides an event on the edge only where the engine can tell it is on the edge: a raw-space
// gate whose edge lies on a value an event can hold (the raw columns are float32). A display-space
// gate tests float32 transformed values against double vertices, so an event within EXACT_TOL of
// its edge may lie a rounding error either side; such events are reported apart (below).
//
// Where the payload draws an approximation of the boundary -- a polygon's densified outline under
// a non-linear map (within 0.2 % of the gate's extent, gatePayload.polygonOutline), an ellipse's
// 64-point boundary, a curly or spider quadrant's sampled arms -- an event within CURVE_BAND of the
// span of a drawn edge may legitimately fall on either side of it. Such events are reported apart
// (withinDrawingTolerance) and are not a disagreement. Shapes drawn exactly (rectangles, ranges,
// straight polygons, a straight quadrant) get no band.

import cytofSrc from "../../vendor/GateLabR/inst/app/www/cytof_plot.js?raw";
import { patchCytofForGateLab } from "./loadPlots";
import { buildPlotGates, ellipseMeanFromPlot, gateVerticesFromPlot, polygonFromDisplay, quadrantCenterFromPlot, rectangleSideFromDisplay, type PlotGate } from "./gatePayload";
import { plotGateInterval } from "./HistogramPlot";
import type { GateSpaceRef, Sample } from "../engine/sample";
import { getGateMask, type AssayData } from "../engine/gates";
import { validArms, type Gate, type QuadrantGate } from "../engine/models";

export const EXACT_TOL = 1e-6;
export const CURVE_BAND = 3e-3;

export type Pt = [number, number];
export type Frames = [[number, number], [number, number]];

/** The display values the plot draws the events at, x and y (y is x on a histogram). */
export function drawnEvents(sample: Sample, xCh: string, yCh: string): { xs: Float32Array; ys: Float32Array } {
  const xi = sample.index(xCh);
  const yi = sample.index(yCh);
  if (xi === undefined || yi === undefined) throw new Error(`no channel ${xi === undefined ? xCh : yCh}`);
  return { xs: sample.displayColumn(xi), ys: sample.displayColumn(yi) };
}

/** A plot range on each axis that shows every event, with a margin: nothing is off the plot. */
export function framesShowingEvery(sample: Sample, xCh: string, yCh: string): Frames {
  const { xs, ys } = drawnEvents(sample, xCh, yCh);
  const frame = (vals: Float32Array): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const v of vals) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const pad = (hi - lo) * 0.05 || 1;
    return [lo - pad, hi + pad];
  };
  return [frame(xs), frame(ys)];
}

/** The payload gate the app sends for this gate on these axes. */
export function payloadFor(sample: Sample, gate: Gate, frames: Frames, xCh = gate.x_channel, yCh = gate.y_channel): PlotGate {
  const out = buildPlotGates(sample, { [gate.gate_id]: gate }, [gate.gate_id], {}, xCh, yCh, null, frames);
  const pg = out.find((g) => g.gate_id === gate.gate_id);
  if (!pg) throw new Error(`gate ${gate.name} not drawn on ${xCh} x ${yCh}`);
  if (pg.flipped) throw new Error("drawnMembership reads a payload in the plot's orientation; this gate is flipped");
  return pg;
}

// --- geometry in plot-span units -----------------------------------------------------------

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax, ey = by - ay;
  const L = ex * ex + ey * ey;
  const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / L)) : 0;
  return Math.hypot(px - ax - t * ex, py - ay - t * ey);
}

function ringDist(px: number, py: number, ring: Pt[], closed: boolean): number {
  let d = Infinity;
  const n = ring.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    d = Math.min(d, segDist(px, py, a[0], a[1], b[0], b[1]));
  }
  return d;
}

function crossingInside(px: number, py: number, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The u of a polyline running upward (or rightward, with the axes swapped) at a given v. */
function along(poly: Pt[], v: number, k: 0 | 1): number {
  const o = 1 - k;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    if ((a[k] <= v && v <= b[k]) || (b[k] <= v && v <= a[k])) {
      const t = b[k] === a[k] ? 0 : (v - a[k]) / (b[k] - a[k]);
      return a[o] + t * (b[o] - a[o]);
    }
  }
  // Past the arm's drawn end (the edge of the plotted range): its last point's place.
  return poly[poly.length - 1][o];
}

export interface DrawnOptions {
  /** A quadrant (1-4, GateLab's numbering) of a quadrant gate. */
  quadrant?: number;
  /**
   * Whether an event within EXACT_TOL of an exactly drawn edge is on it, and so inside (true: a
   * raw-space gate), or a rounding error either side of it and set apart in `near` (false).
   */
  edgesDecided?: boolean;
}

export interface DrawnMembership {
  inside: Uint8Array;
  /**
   * Events where drawn and counted may differ without a defect (1): within CURVE_BAND of an
   * approximated drawn edge, or within EXACT_TOL of an exact one when edges are not decided.
   */
  near: Uint8Array;
}

/**
 * Which events the plot shows inside a payload gate. `quadrant` (1-4, GateLab's numbering) picks a
 * quadrant of a quadrant gate. A range (a rectangle with one channel on both axes) is read as the
 * histogram draws it (plotGateInterval).
 */
export function drawnMembership(
  pg: PlotGate,
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  frames: Frames,
  opts: DrawnOptions = {},
): DrawnMembership {
  const out = drawnInShape(pg, xs, ys, frames, opts);
  const floors = pg.flog_floor;
  if (!floors) return out;
  // A gate held on Gating-ML 2.0's standard flog is drawn at or above the display place of raw 0
  // on that axis (gatePayload flog_floor): the renderer clips a rectangle or polygon there, and a
  // straight quadrant's lines stop there, on the box they span. An event below it is outside the
  // drawing. An event on it (raw 0, flog −Infinity) is set apart: the plot draws it on the edge,
  // and the count holds it in a rectangle open on that side and in the lower quadrants, but not in
  // a polygon or a closed rectangle.
  const [[x0, x1], [y0, y1]] = frames;
  const fu = floors[0] === null ? null : (floors[0] - x0) / (x1 - x0);
  const fv = floors[1] === null ? null : (floors[1] - y0) / (y1 - y0);
  for (let i = 0; i < xs.length; i++) {
    const u = (xs[i] - x0) / (x1 - x0), v = (ys[i] - y0) / (y1 - y0);
    if ((fu !== null && u < fu - EXACT_TOL) || (fv !== null && v < fv - EXACT_TOL)) out.inside[i] = 0;
    if ((fu !== null && Math.abs(u - fu) <= EXACT_TOL) || (fv !== null && Math.abs(v - fv) <= EXACT_TOL)) out.near[i] = 1;
  }
  return out;
}

/** drawnMembership before the flog floor: the shape the payload draws. */
function drawnInShape(
  pg: PlotGate,
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  frames: Frames,
  opts: DrawnOptions,
): DrawnMembership {
  const { quadrant, edgesDecided = true } = opts;
  const n = xs.length;
  const inside = new Uint8Array(n);
  const near = new Uint8Array(n);
  const [[x0, x1], [y0, y1]] = frames;
  const sx = x1 - x0, sy = y1 - y0;
  const U = (v: number) => (v - x0) / sx;
  const V = (v: number) => (v - y0) / sy;
  const P = (p: Pt): Pt => [U(p[0]), V(p[1])];

  if (pg.gate_type === "rectangle" && pg.x_channel === pg.y_channel) {
    const r = plotGateInterval(pg);
    if (!r) return { inside, near };
    const lo = U(r.lo), hi = U(r.hi);
    for (let i = 0; i < n; i++) {
      const u = U(xs[i]);
      inside[i] = (r.open[0] || u >= lo - EXACT_TOL) && (r.open[1] || u <= hi + EXACT_TOL) ? 1 : 0;
      if (!edgesDecided && ((!r.open[0] && Math.abs(u - lo) <= EXACT_TOL) || (!r.open[1] && Math.abs(u - hi) <= EXACT_TOL))) near[i] = 1;
    }
    return { inside, near };
  }

  if (pg.gate_type === "rectangle") {
    const vs = pg.vertices!.map(P);
    const ux = vs.map((v) => v[0]), vy = vs.map((v) => v[1]);
    const [a, b, c, d] = [Math.min(...ux), Math.max(...ux), Math.min(...vy), Math.max(...vy)];
    for (let i = 0; i < n; i++) {
      const u = U(xs[i]), v = V(ys[i]);
      const inU = u >= a - EXACT_TOL && u <= b + EXACT_TOL, inV = v >= c - EXACT_TOL && v <= d + EXACT_TOL;
      inside[i] = inU && inV ? 1 : 0;
      const onU = Math.min(Math.abs(u - a), Math.abs(u - b)) <= EXACT_TOL, onV = Math.min(Math.abs(v - c), Math.abs(v - d)) <= EXACT_TOL;
      if (!edgesDecided && ((onU && inV) || (onV && inU))) near[i] = 1;
    }
    return { inside, near };
  }

  if (pg.gate_type === "polygon") {
    const ring = (pg.outline ?? pg.vertices!).map(P);
    const approx = !!pg.outline || !!pg.ellipse_source;
    for (let i = 0; i < n; i++) {
      const u = U(xs[i]), v = V(ys[i]);
      const d = ringDist(u, v, ring, true);
      inside[i] = d <= EXACT_TOL || crossingInside(u, v, ring) ? 1 : 0;
      if ((approx && d <= CURVE_BAND) || (!edgesDecided && d <= EXACT_TOL)) near[i] = 1;
    }
    return { inside, near };
  }

  if (pg.gate_type === "quadrant") {
    const q = quadrant ?? 1;
    const [cu, cv] = P(pg.center!);
    const arms = pg.arms;
    if (arms?.spider) {
      const h = arms.h.map(P), up = arms.v.map(P), l = arms.l!.map(P), d = arms.d!.map(P);
      const end = (a: Pt[]) => a[a.length - 1];
      const rev = (a: Pt[]) => [...a].reverse();
      const polys: Record<number, Pt[]> = {
        1: [...up, [end(l)[0], end(up)[1]], ...rev(l)],
        2: [...h, [end(h)[0], end(up)[1]], ...rev(up)],
        3: [...d, [end(h)[0], end(d)[1]], ...rev(h)],
        4: [...l, [end(l)[0], end(d)[1]], ...rev(d)],
      };
      const ring = polys[q];
      for (let i = 0; i < n; i++) {
        const u = U(xs[i]), v = V(ys[i]);
        const dist = ringDist(u, v, ring, true);
        inside[i] = dist <= EXACT_TOL || crossingInside(u, v, ring) ? 1 : 0;
        const armDist = Math.min(...[h, up, l, d].map((a) => ringDist(u, v, a, false)));
        if (armDist <= CURVE_BAND) near[i] = 1;
      }
      return { inside, near };
    }
    const h = arms?.h?.map(P) ?? [];
    const up = arms?.v?.map(P) ?? [];
    for (let i = 0; i < n; i++) {
      const u = U(xs[i]), v = V(ys[i]);
      // A curly quadrant's vertical divider above the crosshair is its up arm, the horizontal one
      // right of it its right arm; elsewhere, and for a straight quadrant, the crosshair's lines.
      const xdiv = up.length > 1 && v > cv ? along(up, v, 1) : cu;
      const ydiv = h.length > 1 && u > cu ? along(h, u, 0) : cv;
      const right = u >= xdiv - EXACT_TOL;
      const above = v >= ydiv - EXACT_TOL;
      inside[i] = (q === 1 ? !right && above : q === 2 ? right && above : q === 3 ? right && !above : !right && !above) ? 1 : 0;
      if (!edgesDecided && (Math.abs(u - xdiv) <= EXACT_TOL || Math.abs(v - ydiv) <= EXACT_TOL)) near[i] = 1;
      if (h.length > 1 || up.length > 1) {
        if (Math.min(h.length > 1 ? ringDist(u, v, h, false) : Infinity, up.length > 1 ? ringDist(u, v, up, false) : Infinity) <= CURVE_BAND) near[i] = 1;
      }
    }
    return { inside, near };
  }
  throw new Error(`drawnMembership: no reading for a payload ${pg.gate_type}`);
}

export interface DrawnCounted {
  payload: PlotGate;
  /** The engine's mask: the events counted. */
  counted: Uint8Array;
  /** The events the plot shows inside. */
  drawn: Uint8Array;
  /** Events counted and drawn differently, outside any drawing tolerance. */
  differing: number[];
  /** Events counted and drawn differently within CURVE_BAND of an approximated edge. */
  withinDrawingTolerance: number[];
  insideCount: number;
  outsideCount: number;
}

/** The engine's mask for a gate on this sample, in the gate's own space. */
export function countedMask(sample: Sample, gate: Gate, quadrant?: number): Uint8Array {
  return getGateMask(gate, sample.gatingDataFor(gate), quadrant);
}

/** Compares the drawn and the counted membership of one gate (or quadrant) on this sample. */
export function compareDrawnCounted(
  sample: Sample,
  gate: Gate,
  frames: Frames,
  opts: { quadrant?: number; payload?: PlotGate; xCh?: string; yCh?: string } = {},
): DrawnCounted {
  const xCh = opts.xCh ?? gate.x_channel;
  const yCh = opts.yCh ?? gate.y_channel;
  const payload = opts.payload ?? payloadFor(sample, gate, frames, xCh, yCh);
  const { xs, ys } = drawnEvents(sample, xCh, yCh);
  const counted = countedMask(sample, gate, opts.quadrant);
  const { inside: drawn, near } = drawnMembership(payload, xs, ys, frames, { quadrant: opts.quadrant, edgesDecided: sample.gateSpace(gate) === "raw" });
  const differing: number[] = [];
  const withinDrawingTolerance: number[] = [];
  let insideCount = 0;
  for (let i = 0; i < counted.length; i++) {
    if (counted[i]) insideCount++;
    if (counted[i] !== drawn[i]) (near[i] ? withinDrawingTolerance : differing).push(i);
  }
  return { payload, counted, drawn, differing, withinDrawingTolerance, insideCount, outsideCount: counted.length - insideCount };
}

// --- edit actions, replayed --------------------------------------------------------------------

/**
 * A whole-gate drag as the renderer makes it (cytof_plot.js _makeGateMoveDrag): every payload
 * vertex moved by the same display step, sent on mouse-up as gate_edit. A step of zero is a click
 * on the selected gate, which sends the vertices unchanged. Snapping to other gates is left out:
 * the cases drag a gate with no other gate on the plot.
 */
export function draggedVertices(pg: PlotGate, dx: number, dy: number): Pt[] {
  return pg.vertices!.map(([x, y]) => [x + dx, y + dy] as Pt);
}

/**
 * App.tsx onGateEdit, replayed: an ellipse's mean through ellipseMeanFromPlot, a polygon's or
 * rectangle's vertices through gateVerticesFromPlot; then the store's editGate / moveEllipse,
 * which replace those fields (store.ts). A quadrant sends no gate_edit.
 */
export function applyGateEdit(sample: Sample, gate: Gate, vertices: Pt[]): Gate {
  if (gate.gate_type === "quadrant") return gate;
  if (gate.gate_type === "ellipse") return { ...gate, mean: ellipseMeanFromPlot(sample, gate, vertices) };
  return { ...gate, vertices: gateVerticesFromPlot(sample, gate, vertices) };
}

/**
 * GateModals' new polygon, replayed: the vertices drawn on the plot, in display units, stored in
 * the gate's space by polygonFromDisplay, with a slab under each edge drawn on a biex floor or
 * ceiling of a raw-space gate.
 */
export function drawnPolygonVertices(sample: Sample, fields: GateSpaceRef, xCh: string, yCh: string, drawn: Pt[]): Pt[] {
  return polygonFromDisplay(sample, { ...fields, x_channel: xCh, y_channel: yCh }, drawn);
}

/**
 * App.tsx onQuadrantMove, replayed: the centre handle's drop point, in display units, converted
 * per axis by App's own quadrantCenterFromPlot (an unmoved axis keeps its stored coordinate, and a
 * straight raw quadrant's divider dropped on a biex floor stays below every event drawn there); then
 * the store's moveQuadrantCenter, which refuses a spider centre outside its box. The renderer
 * sends the handle's position on mouse-up even when it did not move.
 */
export function applyQuadrantMove(sample: Sample, gate: QuadrantGate, center: Pt): QuadrantGate {
  const c: Pt = quadrantCenterFromPlot(sample, gate, center);
  if (gate.arms && !validArms(c, gate.arms)) return gate;
  return { ...gate, center: c };
}

/**
 * App.tsx onRangeEdit, replayed (the conversion lives inline in App): an end the histogram drag
 * moved comes back in display units and is converted with rectangleSideFromDisplay; an end it did
 * not move keeps its stored value. HistogramPlot sends nothing for a click, and never moves an
 * open end.
 */
export function applyRangeEdit(sample: Sample, gate: Gate, edit: { lo?: number; hi?: number }): Gate {
  if (gate.gate_type !== "rectangle" || gate.x_channel !== gate.y_channel) throw new Error("not a range");
  const ch = gate.x_channel;
  const xs = gate.vertices.map((v) => v[0]);
  const ys = gate.vertices.map((v) => v[1]);
  let lo = Math.max(Math.min(...xs), Math.min(...ys));
  let hi = Math.min(Math.max(...xs), Math.max(...ys));
  if (edit.lo !== undefined) lo = rectangleSideFromDisplay(sample, gate, ch, edit.lo);
  if (edit.hi !== undefined) hi = rectangleSideFromDisplay(sample, gate, ch, edit.hi);
  if (lo > hi) [lo, hi] = [hi, lo];
  return { ...gate, vertices: [[lo, lo], [hi, lo], [hi, hi], [lo, hi]] };
}

/** A histogram body drag of a range by `dx` display units (HistogramPlot: an open end stays). */
export function rangeBodyDrag(pg: PlotGate, dx: number): { lo?: number; hi?: number } {
  const r = plotGateInterval(pg);
  if (!r) throw new Error("not a range payload");
  const lo = r.open[0] ? undefined : r.lo + dx;
  const hi = r.open[1] ? undefined : r.hi + dx;
  return { ...(lo !== undefined ? { lo } : {}), ...(hi !== undefined ? { hi } : {}) };
}

function functionSource(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`${name} not found in the patched renderer`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${name} not closed`);
}

export interface RendererEdit { gate_id: string; vertices: Pt[] }
export interface RendererEdgeActions {
  extend(data: unknown, id: string): { changed: boolean; notified: RendererEdit[] };
  close(data: unknown, ids?: string[]): { changed: boolean; notified: RendererEdit[] };
}

/** The plot's width and height in pixels for the replayed renderer actions. */
export const PLOT_PX: [number, number] = [400, 400];

/**
 * The patched renderer's own "Extend to edges" and "Close gaps" (loadPlots.ts
 * patchCytofForGateLab), run on d3-like linear scales with y inverted as cytof_plot.js builds
 * them, with _notifyGateEdit capturing the gate_edit each sends.
 */
export function rendererEdgeActions(): RendererEdgeActions {
  type Scale = ((v: number) => number) & { invert: (p: number) => number };
  const linear = (domain: [number, number], range: [number, number]): Scale => {
    const f = ((v: number) => range[0] + ((v - domain[0]) / (domain[1] - domain[0])) * (range[1] - range[0])) as Scale;
    f.invert = (p: number) => domain[0] + ((p - range[0]) / (range[1] - range[0])) * (domain[1] - domain[0]);
    return f;
  };
  const patched = patchCytofForGateLab(cytofSrc);
  const [W, H] = PLOT_PX;
  return new Function("makeScales", `
    var _plotData = null, _xBase = true, notified = [];
    var _sx = null, _sy = null;
    var _zx = function () { return _sx; }, _zy = function () { return _sy; };
    function _notifyGateEdit(g) { notified.push({ gate_id: g.gate_id, vertices: g.vertices.map(function (v) { return [v[0], v[1]]; }) }); }
    function _drawGates() {}
    ${functionSource(patched, "_extendSelectedGateToEdges")}
    ${functionSource(patched, "_closeGateGaps")}
    var use = function (data) { _plotData = data; notified = []; var s = makeScales(data.x_range, data.y_range); _sx = s[0]; _sy = s[1]; };
    return {
      extend: function (data, id) { use(data); return { changed: _extendSelectedGateToEdges(id), notified: notified }; },
      close: function (data, ids) { use(data); return { changed: _closeGateGaps(ids), notified: notified }; },
    };
  `)((xr: [number, number], yr: [number, number]) => [linear(xr, [0, W]), linear(yr, [H, 0])]) as RendererEdgeActions;
}

/** The plot data the renderer's edge actions read: axes, ranges, selection and payload gates. */
export function rendererData(xCh: string, yCh: string, frames: Frames, gates: PlotGate[], selected: string | null) {
  // The renderer mutates the payload it is given; hand it a copy.
  return { x_label: xCh, y_label: yCh, x_range: frames[0], y_range: frames[1], selected_gate_id: selected, gates: JSON.parse(JSON.stringify(gates)) as PlotGate[] };
}

/** Columns for a gate over arbitrary raw probe values, in the gate's own space. */
export function probeColumns(sample: Sample, gate: Gate, raw: Record<string, ArrayLike<number>>): AssayData {
  const n = Object.values(raw)[0]?.length ?? 0;
  return {
    n,
    column: (ch) => {
      const r = raw[ch];
      if (!r) return undefined;
      if (sample.gateSpace(gate) === "raw") return r;
      return Float32Array.from(r, (v) => sample.rawToGate(gate, ch, v));
    },
  };
}
