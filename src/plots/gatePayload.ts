// gatePayload.ts — convert stored (gating-space) gates into cytof_plot.js render
// gates for the current display axes. Mirrors GateLabR get_plot_gates + gate_to_display_space:
// only gates on the current axes are drawn, vertices/center are forward-transformed to
// display space, and per-gate counts (within the active population) become labels.

import type { GateSpaceRef, Sample } from "../engine/sample";
import { axesFromCovariance, ellipseBoundary } from "../engine/ellipse";
import { isUnbounded, UNBOUNDED, UNBOUNDED_DRAWN_AT, type EllipseGate, type Gate, type QuadrantGate } from "../engine/models";
import { getGateMask } from "../engine/gates";
import type { FitGateResult } from "../engine/fitGate";
import { gateSpaceBadge } from "../engine/gateSpaceBadge";
import { spiderOverlayShape, type QuadrantArms } from "../engine/quadrantOverlay";
import type { GateCount } from "../engine/populations";

export interface PlotGate {
  gate_id: string;
  gate_type: string;
  x_channel: string; // cytof_plot.js matches gates to the current axes on these
  y_channel: string;
  color: string;
  name: string;
  label_offset: [number, number] | null;
  /** A quadrant gate's four label positions, Q1 to Q4, as dragged deltas in display units. */
  quadrant_label_offsets?: ([number, number] | null)[];
  vertices?: [number, number][];
  /**
   * A rectangle's sides with no bound (UNBOUNDED), [low, high] per axis. They are drawn past every
   * event (drawnRaw); the axis fit leaves them out, and the label sits among the data instead.
   */
  unbounded?: { x: [boolean, boolean]; y: [boolean, boolean] };
  /**
   * The gate's true boundary in display space, for drawing.
   *
   * A polygon's edges are straight in GATING space, which is where membership is decided. Under
   * a non-linear axis their image is a curve, so joining the transformed vertices with straight
   * lines draws something that is not the gate: on an arcsinh SSC-A axis crossing zero the drawn
   * edge misses the real boundary by hundreds of pixels, and events appear on the wrong side of
   * it. Only the outline is densified -- `vertices` stays the editable set, so the drag handles
   * are unchanged and nothing about the stored gate or its export moves.
   */
  outline?: [number, number][];
  /** Rendered as a polygon but backed by an EllipseGate; vertex edits must never come back. */
  ellipse_source?: boolean;
  /**
   * Display-space handle geometry for a selected ellipse, present only when the gate-space →
   * display map is affine on both axes (checked numerically, not assumed) — under a nonlinear
   * axis the on-screen shape is not an ellipse and axis-end handles would lie.
   */
  ellipse?: { mean: [number, number]; major: number; minor: number; angle: number };
  /** false suppresses vertex handles: body select/move stays, per-vertex reshaping is denied. */
  editable?: boolean;
  percent_of_parent?: number | null;
  /**
   * Word drawn after the percentage naming what it was counted over ("pooled"), with a hint for
   * the tooltip. Absent when the count is the plotted file's own, which needs no qualifier.
   */
  percent_scope?: string;
  percent_scope_hint?: string;
  /**
   * A small orange tag after the label, on a gate the viewed file holds at coordinates of its own
   * ("this file") or its group's (the group's name); a click on it offers revert and use for the
   * tree. The hint is its tooltip.
   */
  tailored_tag?: string;
  tailored_tag_hint?: string;
  center?: [number, number];
  /**
   * A curly quadrant's bent dividers, in display coordinates: the horizontal arm from the
   * crosshair rightwards and the vertical arm upwards. For a spider quadrant whose arms lean,
   * all four from the centre (`l` left, `d` down) with `spider` set. Absent for a straight crosshair.
   */
  arms?: QuadrantArms;
  /** A spider quadrant's label places, Q1 to Q4, inside each sector, in display coordinates. */
  quadrant_anchors?: [number, number][];
  quadrant_counts?: number[];
  quadrant_pcts?: (number | null)[];
  /** Drawn with the plot's axes the other way round, and given in its own orientation (buildPlotGates). */
  flipped?: boolean;
  /**
   * On an axis where the gate is held on Gating-ML 2.0's standard flog, the display place of raw 0
   * ([x, y], null on an axis where it is not). Flog has no value at or below raw 0: an event below
   * it is in no flog gate, and one at it is at −Infinity. The gate is drawn at or above this place
   * only: the renderer clips a rectangle or polygon there (a side at or below it, open or not, is
   * drawn on it; `vertices` and `unbounded` are unchanged, so an edit keeps an open side open), a
   * polygon's `outline` is cut there, and a straight quadrant's lines stop there, on the dashed box
   * they span, drawn as a spider quadrant's box is (flogFloors; loadPlots.ts patchFlogFloor).
   */
  flog_floor?: [number | null, number | null];
}

/** The scope a gate count was taken over, when it is not simply the plotted file's own. */
export interface GateCountScope {
  text: string;
  hint: string;
}

/** A small label offset above the gate, in DISPLAY space (mirrors defaultLabelOffset
 *  but computed from the display-space vertices so labels sit just above the gate).
 *  Exported so Strategy/Illustration place auto labels identically to the main plot. */
export function displayLabelOffset(displayVerts: [number, number][]): [number, number] {
  const ys = displayVerts.map((v) => v[1]).filter(Number.isFinite);
  if (ys.length === 0) return [0, 0];
  const yc = ys.reduce((s, y) => s + y, 0) / ys.length;
  const yMax = Math.max(...ys);
  const yMin = Math.min(...ys);
  const h = Math.max(0, yMax - yMin);
  return [0, yMax - yc + Math.max(0.15, h * 0.08)];
}

/**
 * Subdivide one edge until the drawn chord is within `tol` of the true transformed curve.
 *
 * Recursive rather than a fixed count, because the curvature is not spread evenly: asinh
 * compresses hardest near zero, so an edge crossing zero needs its points concentrated there.
 * Uniform subdivision converges far too slowly to be usable -- on a real SSC gate spanning zero,
 * 32 evenly spaced points still left a 113 px error, where adaptive reaches half a pixel in 116
 * points for the whole polygon.
 */
function subdivideEdge(
  a: [number, number],
  b: [number, number],
  toDisplay: (p: [number, number]) => [number, number],
  tol: number,
  /**
   * Display extent of each axis, used to measure the error per axis.
   *
   * The two axes can be in wildly different units -- a linear scatter axis spans hundreds of
   * thousands while an arcsinh one spans about fourteen -- so a single distance in display space
   * is dominated by whichever is larger and says nothing about the other. With X linear and Y
   * arcsinh that made the tolerance ~530 against a largest-possible Y error of ~14: no edge ever
   * exceeded it and nothing subdivided, while both-arcsinh worked purely because its axes happen
   * to be commensurate.
   */
  span: [number, number],
  out: [number, number][],
  t0 = 0,
  t1 = 1,
  depth = 0,
  /**
   * The display points at t0, t1 and halfway between, when the parent step already has them: a
   * half's ends and midpoint are its parent's ends, midpoint and quarter-point, so they are passed
   * down rather than transformed again, and each step transforms only its own two quarter-points.
   * Every t here is dyadic, so a point passed down is bit for bit the one the step would compute.
   */
  known0?: [number, number],
  known1?: [number, number],
  knownMid?: [number, number],
): void {
  const at = (t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const p0 = known0 ?? toDisplay(at(t0));
  const p1 = known1 ?? toDisplay(at(t1));
  const tm = (t0 + t1) / 2;
  const pm = knownMid ?? toDisplay(at(tm));
  const q1 = toDisplay(at(t0 + (t1 - t0) * 0.25));
  const q3 = toDisplay(at(t0 + (t1 - t0) * 0.75));
  // An edge crossing an inflection can have its midpoint exactly on the chord while both
  // halves bow away. Inspect the quarter-points too, in the same per-axis display units.
  const offAt = (point: [number, number], fraction: number): number => Math.hypot(
    (point[0] - (p0[0] + (p1[0] - p0[0]) * fraction)) / span[0],
    (point[1] - (p0[1] + (p1[1] - p0[1]) * fraction)) / span[1],
  );
  const off = Math.max(offAt(q1, 0.25), offAt(pm, 0.5), offAt(q3, 0.75));
  // The depth cap stops a transform that never settles from subdividing forever (a jump costs one
  // path down to it), but a smooth edge needs depth too: one spanning raw values to R on
  // arcsinh(x / c) bends within about c / R of its length, and takes about log2(R / c) + 3 halvings
  // to trace. 15 traces mass cytometry to 100,000 and spectral flow to 4,194,304 at cofactor 150.
  // At 9, raw triangles on mass cytometry ranges to 20,000 were drawn up to 27 times the tolerance
  // off; a wider R / c than 15 reaches can still be.
  if (depth >= 15 || !Number.isFinite(off) || off <= tol) {
    out.push(p1);
    return;
  }
  subdivideEdge(a, b, toDisplay, tol, span, out, t0, tm, depth + 1, p0, pm, q1);
  subdivideEdge(a, b, toDisplay, tol, span, out, tm, t1, depth + 1, pm, p1, q3);
}

/**
 * The polygon's boundary in display space, densified only where the transform bends it.
 *
 * The tolerance is a fraction of the gate's own display extent rather than a pixel count, so it
 * holds at any plot size without this module needing to know one: 0.2% of the bounding-box
 * diagonal is well under a pixel for a gate covering most of a plot.
 */
export function polygonOutline(
  gatingVerts: [number, number][],
  toDisplay: (p: [number, number]) => [number, number],
  displayVerts: [number, number][],
  opts?: {
    /** Override the 0.2% default. The EXPORTER passes half of it and spends the other half on
     *  Douglas-Peucker collapse, so its two-stage boundary keeps the same total bound. */
    tol?: number;
    /** Out-param: filled with { span, edgeBreaks } so a caller can post-process per edge.
     *  edgeBreaks[i] is the index in the returned ring where edge i's appended points begin;
     *  edge i's endpoint (an ORIGINAL vertex, which must survive any simplification) is the
     *  last appended point, at edgeBreaks[i+1] - 1 (ring length for the final edge). */
    detail?: { span?: [number, number]; edgeBreaks?: number[] };
  },
): [number, number][] | undefined {
  if (gatingVerts.length < 3) return undefined;
  const xs = displayVerts.map((v) => v[0]).filter(Number.isFinite);
  const ys = displayVerts.map((v) => v[1]).filter(Number.isFinite);
  if (xs.length < 3 || ys.length < 3) return undefined;
  // Per-axis spans, not a diagonal: see subdivideEdge. A zero span means the gate is degenerate
  // on that axis and cannot bend along it, so it is neutralised rather than dividing by zero.
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  if (!(spanX > 0) && !(spanY > 0)) return undefined;
  const span: [number, number] = [spanX > 0 ? spanX : Infinity, spanY > 0 ? spanY : Infinity];
  // 0.2% of the gate's own extent on the axis that bends, which is sub-pixel at any plot size.
  const tol = opts?.tol ?? 0.002;

  const out: [number, number][] = [toDisplay(gatingVerts[0])];
  const breaks: number[] = [];
  for (let i = 0; i < gatingVerts.length; i++) {
    breaks.push(out.length);
    subdivideEdge(
      gatingVerts[i], gatingVerts[(i + 1) % gatingVerts.length], toDisplay, tol, span, out,
    );
  }
  if (opts?.detail) {
    opts.detail.span = span;
    opts.detail.edgeBreaks = breaks;
  }
  // A straight-in-display gate needs no outline; leaving it off keeps the payload small and the
  // renderer on its existing path.
  return out.length > gatingVerts.length + 1 ? out : undefined;
}


/** The display extent of the data on each axis, or null where a channel has no spread. */
type AxisFrames = [[number, number] | null, [number, number] | null];

/**
 * How far outside the data's own extent a label may still sit before it counts as lost.
 *
 * Not zero: a label placed just beyond the cloud is a normal, deliberate thing to do, and the
 * axis fit leaves room for exactly that.
 */
const OFF_PLOT_MARGIN = 0.35;

/**
 * A user-dragged label offset, but only while it still means something on these axes.
 *
 * `label_offset` is a delta in DISPLAY units, so it silently changes meaning whenever the axis
 * transform does. A label dragged on an arcsinh axis spanning about -4 to 9 carries an offset of
 * several units; read on a logicle axis, which spans 0 to 1, that same offset throws the label
 * several axis-widths away.
 *
 * The rule: a label that would land off the plot goes back to the position it would have had
 * when its gate was made. Nothing is lost in the nether, and nothing has to be hunted for.
 *
 * The reference frame is the AXIS, not the gate. Judging against the gate's own extent looks
 * equivalent and is not: a QUADRANT is a single point, so its extent is zero, the limit collapsed
 * to a constant and every stale quadrant offset survived. That is what flung a quadrant label
 * into the far corner after switching a fluorescence channel from arcsinh to logicle — and,
 * because includePlotGatesInAxisRange() also considered label positions, dragged the axis out to
 * reach it and shrank the data into a corner.
 *
 * Self-correcting: an unusable offset is dropped, the label auto-places beside its gate, and
 * dragging it again records an offset in the units now in force.
 */
function usableLabelOffset(
  stored: [number, number] | null | undefined,
  displayVerts: [number, number][],
  axisFrames: AxisFrames,
): [number, number] | null {
  if (!stored || !stored.every(Number.isFinite)) return null;
  const finite = displayVerts.filter((v) => v.every(Number.isFinite));
  if (finite.length === 0) return null;

  for (const axis of [0, 1] as const) {
    const frame = axisFrames[axis];
    const vs = finite.map((v) => v[axis]);
    if (frame) {
      // Where the label would actually END UP, judged against the data's own display extent
      // with a margin. Deliberately NOT the current zoom: zooming in would otherwise throw away
      // every label placement on the plot, which is destructive and fights the user.
      const anchor = vs.reduce((sum, v) => sum + v, 0) / vs.length;
      const position = anchor + stored[axis];
      const margin = (frame[1] - frame[0]) * OFF_PLOT_MARGIN;
      if (position < frame[0] - margin || position > frame[1] + margin) return null;
      continue;
    }
    // No usable axis frame (a channel with no spread). Fall back to the gate's own extent.
    const span = Math.max(...vs) - Math.min(...vs);
    const room = span > 0 ? span * 20 : Math.abs(vs[0]) * 20 + 1;
    if (Math.abs(stored[axis]) > room) return null;
  }
  return stored;
}

/**
 * A rectangle's corners after a drag, in its own space, with every corner on an open side kept
 * open. The plot hands back the four corners of the box buildPlotGates drew, in its order
 * ([xmin, ymin], [xmax, ymin], [xmax, ymax], [xmin, ymax]), and an open side is drawn past the
 * plot. Converting that drawn position back gave a finite edge, so moving a FlowJo quadrant's
 * rectangle closed it at the top of its biex axis and the clip let it run across the margins.
 */
export function keepOpenSides(sample: Sample, gate: Gate, edited: [number, number][]): [number, number][] {
  if (gate.gate_type !== "rectangle" || edited.length !== 4) return edited;
  const xs = gate.vertices.map((v) => v[0]);
  const ys = gate.vertices.map((v) => v[1]);
  const sides = {
    x: [Math.min(...xs), Math.max(...xs)] as const,
    y: [Math.min(...ys), Math.max(...ys)] as const,
  };
  const open = (ch: string, v: number) => isUnbounded(sample.gateToRaw(gate, ch, v));
  const openX = [open(gate.x_channel, sides.x[0]), open(gate.x_channel, sides.x[1])];
  const openY = [open(gate.y_channel, sides.y[0]), open(gate.y_channel, sides.y[1])];
  if (!openX.some(Boolean) && !openY.some(Boolean)) return edited;
  return edited.map(([x, y], i) => {
    const hiX = i === 1 || i === 2 ? 1 : 0;
    const hiY = i >= 2 ? 1 : 0;
    return [openX[hiX] ? sides.x[hiX] : x, openY[hiY] ? sides.y[hiY] : y];
  });
}

/**
 * The display value an axis draws every event below its table at, or null for an axis with no
 * such floor. A biex axis's inverse stops at its table's first raw value, and every event below
 * that value is drawn on the table's first display value.
 */
function displayFloor(sample: Sample, channel: string): number | null {
  const floor = sample.rawToDisplay(channel, sample.displayToRaw(channel, -Infinity));
  return Number.isFinite(floor) ? floor : null;
}

/**
 * The display value an axis draws every event above its table at, or null for an axis with no
 * such ceiling: on a biex axis, the table's last display value (displayFloor's counterpart).
 */
function displayCeiling(sample: Sample, channel: string): number | null {
  const ceiling = sample.rawToDisplay(channel, sample.displayToRaw(channel, Infinity));
  return Number.isFinite(ceiling) ? ceiling : null;
}

/**
 * One coordinate of a rectangle side drawn on the plot, in the gate's own space. A side drawn at
 * or below the floor of a biex axis holds, on the plot, every event drawn on the floor: all
 * those below the table. Converted to raw it landed on the table's first raw value and left them
 * out, so in a raw-space gate it is stored with no lower bound, as the FlowJo import stores a
 * biex lower bound at or below the table (flowjoWorkspace.ts, openLowerBoundAtOrBelow). A side
 * drawn at or above the ceiling holds every event drawn there, all those above the table, and is
 * stored with no upper bound in the same way (converted, it landed on the table's last raw value).
 */
export function rectangleSideFromDisplay(sample: Sample, gate: GateSpaceRef, channel: string, v: number): number {
  if (sample.gateSpace(gate) === "raw") {
    const floor = displayFloor(sample, channel);
    if (floor !== null && v <= floor) return -UNBOUNDED;
    const ceiling = displayCeiling(sample, channel);
    if (ceiling !== null && v >= ceiling) return UNBOUNDED;
  }
  return sample.displayToGate(gate, channel, v);
}

/**
 * Whether a coordinate the plot hands back is where the plot drew it, up to rounding: one the
 * user did not move. The plot does not always hand an unmoved coordinate back exactly. Close gaps
 * and Extend to edges return every corner through the pixel scale, zx.invert(zx(v)), moved or
 * not (loadPlots.ts), and a quadrant centre is drawn through raw → display and read back through
 * display → raw, which does not round-trip exactly on logicle or biex. Either is off by about
 * 1e-16 of the value, relative. The smallest real move is a pixel, about 2e-3 of the plot's span,
 * so a coordinate within 1e-9 of where it is drawn (relative to its size, absolute below 1) was
 * not moved, and a moved one is never mistaken for it.
 */
export function unmovedOnPlot(moved: number, drawn: number): boolean {
  if (!Number.isFinite(moved) || !Number.isFinite(drawn)) return moved === drawn;
  return Math.abs(moved - drawn) <= 1e-9 * Math.max(1, Math.abs(drawn));
}

/**
 * One coordinate of a straight quadrant's centre drawn on the plot, in the gate's own space. A
 * divider drawn on the floor of a biex axis has every event drawn on the floor on it, and an
 * event on a divider is drawn on its upper or right side. Converted to raw, the centre landed on
 * the table's first raw value, and every event below the table was counted below it. In a
 * raw-space gate it is stored at -UNBOUNDED_DRAWN_AT instead: below every event, so those events
 * are counted above the divider as drawn; still drawn on the floor, where gateToDisplay clamps
 * it; and finite, so the workspace saves and exports it as a number (a quadrant has no unbounded
 * centre). A curly or spider quadrant is held in display space and does not come here.
 */
export function quadrantCenterFromDisplay(sample: Sample, gate: GateSpaceRef, channel: string, v: number): number {
  if (sample.gateSpace(gate) === "raw") {
    const floor = displayFloor(sample, channel);
    if (floor !== null && v <= floor) return -UNBOUNDED_DRAWN_AT;
  }
  return sample.displayToGate(gate, channel, v);
}

/**
 * A quadrant's centre as the plot hands it back after its handle is let go of, in the gate's own
 * space. The plot sends the centre on mouse-up even when it was clicked and not moved; an axis on
 * which it is where the plot drew it (unmovedOnPlot) keeps the stored coordinate, and a moved one
 * is converted: a straight quadrant's through quadrantCenterFromDisplay, a curly or spider
 * quadrant's (held in display space) through displayToGate. Converting an unmoved centre through
 * the display moved it by a rounding error, and events on its divider changed quadrant.
 */
export function quadrantCenterFromPlot(sample: Sample, gate: QuadrantGate, center: [number, number]): [number, number] {
  const straight = !gate.curl && !gate.arms;
  const back = (channel: string, k: 0 | 1): number => {
    if (unmovedOnPlot(center[k], sample.gateToDisplay(gate, channel, gate.center[k]))) return gate.center[k];
    return straight
      ? quadrantCenterFromDisplay(sample, gate, channel, center[k])
      : sample.displayToGate(gate, channel, center[k]);
  };
  return [back(gate.x_channel, 0), back(gate.y_channel, 1)];
}

// --- the slab under a raw polygon's outline on a biex floor or ceiling ------------------------
//
// A biex axis draws every event below its table on the table's floor, and every event above it
// on its ceiling. A raw-space polygon vertex drawn there is stored at the table's first (last)
// raw value, so the events beyond the table, drawn on the polygon's edge along the floor, were
// counted outside it (GATE-1 for polygons). A polygon vertex cannot be unbounded, as a
// rectangle's side can: gateMaskPolygon squares edge lengths. So under each edge whose two ends
// lie on a floor the stored polygon carries a slab, two vertices straight down from them to
// -UNBOUNDED_DRAWN_AT (up to +UNBOUNDED_DRAWN_AT at a ceiling; left and right on the x axis): for
// an edge A→B on the y floor, A, (A.x, -1e12), (B.x, -1e12), B. A vertex on a floor of both axes
// (a corner of the plot, where every event beyond both tables is drawn) carries a loop out round
// that quadrant and back to itself: V, (V.x, far y), (far x, far y), (far x, V.y), V. The slab is
// drawn as a strip of no height on the floor, where gateToDisplay clamps it, so the outline on the
// plot does not change; it holds exactly the events drawn on that stretch of floor. Its vertices
// are not the user's: the plot is given the outline without them, as handles (polygonSlabParts),
// and the slab is rebuilt from that outline after an edit (polygonWithSlab).

/** What the slab helpers read of the events' file: a Sample, or the pooled file Refine reads. */
export type SlabSample = Pick<Sample, "gateToDisplay" | "displayToGate" | "gateSpace">;
type SlabGate = GateSpaceRef & { x_channel: string; y_channel: string };
type Pt = [number, number];

/** A slab vertex's far coordinate: UNBOUNDED_DRAWN_AT, or that value rounded to float32. */
export function isSlabCoordinate(v: number): boolean {
  const a = Math.abs(v);
  return a === UNBOUNDED_DRAWN_AT || a === Math.fround(UNBOUNDED_DRAWN_AT);
}

const isSlabVertex = (v: Pt): boolean => isSlabCoordinate(v[0]) || isSlabCoordinate(v[1]);

/**
 * A stored polygon split into the outline the user drew, its handles, and the slab vertices that
 * follow each outline vertex (`after[i]`, up to the next outline vertex; empty for a polygon with
 * no slab). A vertex with a slab coordinate is a slab vertex; so is a return to the outline
 * vertex a corner's loop starts from (a vertex equal to the last outline vertex, with slab
 * vertices between them). Concatenating each outline vertex with its `after` gives the stored
 * polygon back, from its first outline vertex on.
 */
export function polygonSlabParts(vertices: readonly Pt[]): { outline: Pt[]; after: Pt[][] } {
  const outline: Pt[] = [];
  const after: Pt[][] = [];
  const lead: Pt[] = [];
  let slabSince = false;
  for (const v of vertices) {
    if (isSlabVertex(v)) {
      (after.length ? after[after.length - 1] : lead).push(v);
      slabSince = true;
      continue;
    }
    const last = outline[outline.length - 1];
    if (last && slabSince && v[0] === last[0] && v[1] === last[1]) {
      after[after.length - 1].push(v);
      slabSince = false;
      continue;
    }
    outline.push(v);
    after.push([]);
    slabSince = false;
  }
  // Slab vertices stored before the first outline vertex close the ring: they follow the last.
  if (lead.length && after.length) after[after.length - 1].push(...lead);
  return { outline, after };
}

/**
 * Where an axis's table ends, in a raw-space gate's values, with the display values it draws
 * them at; null for an axis with no such end (any axis but biex) or a gate not in raw space.
 */
function tableEnds(sample: SlabSample, gate: SlabGate, channel: string): { lo: number; hi: number; dLo: number; dHi: number; tol: number } | null {
  if (sample.gateSpace(gate) !== "raw") return null;
  const lo = sample.displayToGate(gate, channel, -Infinity);
  const hi = sample.displayToGate(gate, channel, Infinity);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) return null;
  const dLo = sample.gateToDisplay(gate, channel, lo);
  const dHi = sample.gateToDisplay(gate, channel, hi);
  if (!Number.isFinite(dLo) || !Number.isFinite(dHi) || !(dHi > dLo)) return null;
  // A vertex stored at the table's end rounded to float32 is drawn on it, within far less than a
  // pixel of the axis: 1e-6 of the table's display span.
  return { lo, hi, dLo, dHi, tol: 1e-6 * (dHi - dLo) };
}

/**
 * The stored polygon for an outline (its handles, in the gate's own space) with its slab: under
 * each edge lying on a biex floor or ceiling, and round each vertex on a corner, as described
 * above. `keep[i]`, when given, is the slab to keep after outline vertex i as it is (an edge
 * whose two ends a click or an edit left where they were); every other edge's slab is built from
 * where its ends are drawn now. A polygon not in raw space, or on axes with no biex table, is
 * the outline itself.
 */
export function polygonWithSlab(sample: SlabSample, gate: SlabGate, outline: readonly Pt[], keep: readonly (readonly Pt[] | null | undefined)[] = []): Pt[] {
  const n = outline.length;
  const ends = [tableEnds(sample, gate, gate.x_channel), tableEnds(sample, gate, gate.y_channel)] as const;
  const channels = [gate.x_channel, gate.y_channel];
  const on = (v: Pt, k: 0 | 1, side: "lo" | "hi"): boolean => {
    const e = ends[k];
    if (!e) return false;
    const d = sample.gateToDisplay(gate, channels[k], v[k]);
    return side === "lo" ? d <= e.dLo + e.tol : d >= e.dHi - e.tol;
  };
  const far = (side: "lo" | "hi") => (side === "lo" ? -UNBOUNDED_DRAWN_AT : UNBOUNDED_DRAWN_AT);
  const sideOf = (v: number) => (v < 0 ? "lo" : "hi");
  // A corner's loop once: two loops round one quadrant cancel under even-odd.
  const looped = new Set<string>();
  keep.forEach((kept) => kept?.forEach((p) => {
    if (isSlabCoordinate(p[0]) && isSlabCoordinate(p[1])) looped.add(`${sideOf(p[0])}${sideOf(p[1])}`);
  }));
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const v = outline[i];
    const w = outline[(i + 1) % n];
    out.push([v[0], v[1]]);
    const kept = keep[i];
    if (kept) {
      for (const p of kept) out.push([p[0], p[1]]);
      continue;
    }
    if (n < 3 || (!ends[0] && !ends[1])) continue;
    for (const sx of ["lo", "hi"] as const) {
      for (const sy of ["lo", "hi"] as const) {
        if (!on(v, 0, sx) || !on(v, 1, sy) || looped.has(sx + sy)) continue;
        looped.add(sx + sy);
        out.push([v[0], far(sy)], [far(sx), far(sy)], [far(sx), v[1]], [v[0], v[1]]);
      }
    }
    for (const k of [0, 1] as const) {
      const o = (1 - k) as 0 | 1;
      for (const side of ["lo", "hi"] as const) {
        if (!on(v, k, side) || !on(w, k, side) || v[o] === w[o]) continue;
        out.push(k === 1 ? [v[0], far(side)] : [far(side), v[1]], k === 1 ? [w[0], far(side)] : [far(side), w[1]]);
      }
    }
  }
  return out;
}

/**
 * A polygon's stored vertices with outline vertex `index` deleted: the edge that replaces its two
 * gets its slab from where it is drawn; every other edge keeps its own.
 */
export function polygonWithoutVertex(sample: SlabSample, gate: SlabGate & { vertices: Pt[] }, index: number): Pt[] {
  const { outline, after } = polygonSlabParts(gate.vertices);
  const n = outline.length;
  const keep = after.map((a, i) => (i === index || i === (index + n - 1) % n ? null : a));
  return polygonWithSlab(sample, gate, outline.filter((_, i) => i !== index), keep.filter((_, i) => i !== index));
}

/**
 * A polygon's stored vertices with a vertex added on the outline edge from outline vertex `edge`
 * to the next, at `point` in the gate's own space: the two edges it makes get their slab from
 * where they are drawn; every other edge keeps its own.
 */
export function polygonWithVertexAdded(sample: SlabSample, gate: SlabGate & { vertices: Pt[] }, edge: number, point: Pt): Pt[] {
  const { outline, after } = polygonSlabParts(gate.vertices);
  const nextOutline = [...outline.slice(0, edge + 1), point, ...outline.slice(edge + 1)];
  const keep: (Pt[] | null)[] = [...after.slice(0, edge), null, null, ...after.slice(edge + 1)];
  return polygonWithSlab(sample, gate, nextOutline, keep);
}

/**
 * A new raw-space polygon from the vertices drawn on the plot (display units), with its slab: every
 * vertex is drawn now. GateModals stores a drawn polygon through this.
 */
export function polygonFromDisplay(sample: SlabSample, gate: SlabGate, drawn: readonly Pt[]): Pt[] {
  const outline = drawn.map(([x, y]) => [sample.displayToGate(gate, gate.x_channel, x), sample.displayToGate(gate, gate.y_channel, y)] as Pt);
  return polygonWithSlab(sample, gate, outline);
}

/**
 * A Fit gate result (engine/fitGate.ts) with the slab its fitted outline needs, and the events it
 * then holds. The fit places a polygon's boundary in display units, past the floor where events
 * pile on it, and its vertices there come back at the table's first raw value: with no slab the
 * events drawn on the floor fell outside the fitted gate. The fit reads the gate's outline, not
 * its slab, and a gate with no table on its axes comes back as fitted.
 */
export function fitWithSlab(sample: Sample, result: FitGateResult | null, populationMask: Uint8Array | null): FitGateResult | null {
  if (!result || result.gate.gate_type !== "polygon") return result;
  const fitted = result.gate;
  const vertices = polygonWithSlab(sample, fitted, polygonSlabParts(fitted.vertices).outline);
  if (vertices.length === fitted.vertices.length) return result;
  const gate = { ...fitted, vertices };
  const mask = getGateMask(gate, sample.gatingDataFor(gate));
  let held = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && (!populationMask || populationMask[i])) held++;
  return { ...result, gate, held };
}

/**
 * A polygon's or rectangle's vertices as the plot hands them back after a drag or a click, in
 * the gate's own space. A coordinate the plot hands back where it drew it, up to rounding
 * (unmovedOnPlot), was not moved, and keeps the gate's stored value: converted through the display it would land where the display
 * can take it, and an edge beyond a biex table's floor moved up onto the floor on a plain click.
 * A moved coordinate is converted (a rectangle's by rectangleSideFromDisplay), and an open side
 * stays open (keepOpenSides). The plot draws a rectangle as its box, corners in the order
 * buildPlotGates gives them, and a polygon as its outline vertices in their order, without its
 * slab (polygonSlabParts): an edge with neither end moved keeps its slab as stored, every other
 * edge gets the slab of where it is now drawn, and a click that moves nothing changes nothing.
 */
export function gateVerticesFromPlot(sample: Sample, gate: Gate, edited: [number, number][]): [number, number][] {
  if (gate.gate_type !== "polygon" && gate.gate_type !== "rectangle") return edited;
  const parts = gate.gate_type === "polygon" ? polygonSlabParts(gate.vertices) : null;
  let stored: [number, number][] = parts ? parts.outline : gate.vertices;
  if (gate.gate_type === "rectangle") {
    const xs = gate.vertices.map((v) => v[0]);
    const ys = gate.vertices.map((v) => v[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    stored = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  }
  const sameShape = stored.length === edited.length;
  const back = (channel: string, i: number, k: 0 | 1, moved: number): number => {
    if (sameShape && unmovedOnPlot(moved, sample.gateToDisplay(gate, channel, stored[i][k]))) return stored[i][k];
    return gate.gate_type === "rectangle"
      ? rectangleSideFromDisplay(sample, gate, channel, moved)
      : sample.displayToGate(gate, channel, moved);
  };
  const converted = edited.map(([x, y], i) => [back(gate.x_channel, i, 0, x), back(gate.y_channel, i, 1, y)] as [number, number]);
  if (parts) {
    const moved = converted.map((v, i) => !sameShape || v[0] !== stored[i][0] || v[1] !== stored[i][1]);
    if (!moved.some(Boolean)) return gate.vertices;
    const n = converted.length;
    return polygonWithSlab(sample, gate, converted, parts.after.map((a, i) => (sameShape && !moved[i] && !moved[(i + 1) % n] ? a : null)));
  }
  return keepOpenSides(sample, gate, converted);
}

/**
 * An ellipse's mean after its body was dragged on the plot, in the gate's own space. The plot
 * draws the ellipse as its sampled boundary (buildPlotGates) and moves every point of it by the
 * drag; the mean moves on the plot by that same step, from where the plot draws it. Taking the
 * centroid of the moved boundary instead put the mean where the boundary's centroid is, which
 * under a non-affine map (a logicle W changed after drawing, a raw ellipse on a transformed axis)
 * is not the mean's own place, so every drag also moved the ellipse by that bias (second code
 * review, REND-1). An axis the drag did not move keeps its stored coordinate.
 */
export function ellipseMeanFromPlot(sample: Sample, gate: EllipseGate, edited: [number, number][]): [number, number] {
  const drawn = ellipseBoundary(gate).map(([x, y]) => [
    sample.gateToDisplay(gate, gate.x_channel, x),
    sample.gateToDisplay(gate, gate.y_channel, y),
  ] as [number, number]);
  if (drawn.length !== edited.length || edited.length === 0) {
    // Not the boundary this file's plot drew: its moved centroid is all there is to go on.
    const cx = edited.reduce((a, v) => a + v[0], 0) / edited.length;
    const cy = edited.reduce((a, v) => a + v[1], 0) / edited.length;
    return [sample.displayToGate(gate, gate.x_channel, cx), sample.displayToGate(gate, gate.y_channel, cy)];
  }
  const step = (k: 0 | 1) => edited.reduce((a, v, i) => a + (v[k] - drawn[i][k]), 0) / edited.length;
  const moved = (k: 0 | 1, channel: string): number => {
    const d = step(k);
    if (d === 0) return gate.mean[k];
    return sample.displayToGate(gate, channel, sample.gateToDisplay(gate, channel, gate.mean[k]) + d);
  };
  return [moved(0, gate.x_channel), moved(1, gate.y_channel)];
}

/**
 * The display place of raw 0 on each axis where the gate is held on Gating-ML 2.0's standard flog
 * (PlotGate.flog_floor), or null when it is on neither axis. The count follows the standard (biex.ts
 * flogTransform: −Infinity at 0, NaN below; gates.ts), as FlowKit and flowCore do; this is where
 * the drawing stops so that it shows the same events.
 */
function flogFloors(sample: Sample, gate: Gate, xChannel: string, yChannel: string): [number | null, number | null] | null {
  if (sample.gateSpace(gate) === "raw") return null;
  const floor = (ch: string): number | null => {
    const spec = gate.transforms?.[ch];
    if (!spec || spec.kind !== "flog" || !spec.standard) return null;
    const d0 = sample.rawToDisplay(ch, 0);
    return Number.isFinite(d0) ? d0 : null;
  };
  const f: [number | null, number | null] = [floor(xChannel), floor(yChannel)];
  return f[0] === null && f[1] === null ? null : f;
}

/**
 * A ring cut to the half-planes at or above each floor (Sutherland-Hodgman, one pass per axis with
 * a floor). Returns the ring itself when every point is finite and none lies below a floor. A point
 * that is not finite (an edge to a vertex at flog −Infinity interpolates to NaN) cannot be drawn
 * and is left out.
 */
function clipRingAtFloors(ring: [number, number][], floors: [number | null, number | null]): [number, number][] {
  let out = ring.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
    ? ring
    : ring.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  for (const k of [0, 1] as const) {
    const f = floors[k];
    if (f === null || !out.some((p) => p[k] < f)) continue;
    const next: [number, number][] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i], b = out[(i + 1) % out.length];
      const aIn = a[k] >= f, bIn = b[k] >= f;
      if (aIn) next.push(a);
      if (aIn !== bIn) {
        const t = (f - a[k]) / (b[k] - a[k]);
        const p: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        p[k] = f;
        next.push(p);
      }
    }
    out = next;
  }
  return out;
}

/**
 * Gates drawn on (xChannel, yChannel), in display space, in gate order: those drawn with these
 * axes, and those drawn with them the other way round (after Swap X and Y). A reversed gate is
 * given in its own orientation, its x_channel the plot's Y, as though the plot were drawn its
 * way; the renderer transposes it on screen, and its drags and label moves come back in the
 * gate's own terms. `flipped` marks it for code that reads the payload in the plot's terms
 * (plotGatesInPlotOrientation).
 */
export function buildPlotGates(
  sample: Sample,
  gates: Record<string, Gate>,
  gateOrder: string[],
  gateCounts: Record<string, GateCount>,
  xChannel: string,
  yChannel: string,
  countScope: GateCountScope | null = null,
  /**
   * The ranges the plot shows, when known: a curly quadrant's arms run to the edge of what is
   * on screen. Labels keep judging themselves against the data's own extent (axisFrames).
   */
  viewFrames: AxisFrames = [null, null],
): PlotGate[] {
  const normal = buildOrientedPlotGates(sample, gates, gateOrder, gateCounts, xChannel, yChannel, countScope, viewFrames);
  // One channel on both axes (a range, the histogram) has no other orientation.
  if (xChannel === yChannel) return normal;
  const reversed = buildOrientedPlotGates(sample, gates, gateOrder, gateCounts, yChannel, xChannel, countScope, [viewFrames[1], viewFrames[0]]);
  if (!reversed.length) return normal;
  const byId = new Map<string, PlotGate>(normal.map((gate) => [gate.gate_id, gate]));
  for (const gate of reversed) byId.set(gate.gate_id, { ...gate, flipped: true });
  const ids = gateOrder.length ? gateOrder : Object.keys(gates);
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * The payload's gates in the plot's terms, [X, Y], for code that reads coordinates by axis (the
 * axis fit): a reversed gate's points, offsets and open sides are swapped back.
 */
export function plotGatesInPlotOrientation(gates: readonly PlotGate[]): PlotGate[] {
  const swap = (p: [number, number]): [number, number] => [p[1], p[0]];
  const swapAll = (pts: [number, number][]) => pts.map(swap);
  return gates.map((gate) => {
    if (!gate.flipped) return gate;
    return {
      ...gate,
      x_channel: gate.y_channel,
      y_channel: gate.x_channel,
      label_offset: gate.label_offset && swap(gate.label_offset),
      ...(gate.vertices ? { vertices: swapAll(gate.vertices) } : {}),
      ...(gate.outline ? { outline: swapAll(gate.outline) } : {}),
      ...(gate.unbounded ? { unbounded: { x: gate.unbounded.y, y: gate.unbounded.x } } : {}),
      ...(gate.flog_floor ? { flog_floor: [gate.flog_floor[1], gate.flog_floor[0]] as [number | null, number | null] } : {}),
      ...(gate.center ? { center: swap(gate.center) } : {}),
      ...(gate.arms
        ? { arms: Object.fromEntries(Object.entries(gate.arms).map(([key, value]) => [key, Array.isArray(value) ? swapAll(value as [number, number][]) : value])) as PlotGate["arms"] }
        : {}),
      flipped: false,
    };
  });
}

/** Gates drawn on (xChannel, yChannel) in that orientation, in display space. */
function buildOrientedPlotGates(
  sample: Sample,
  gates: Record<string, Gate>,
  gateOrder: string[],
  gateCounts: Record<string, GateCount>,
  xChannel: string,
  yChannel: string,
  countScope: GateCountScope | null,
  viewFrames: AxisFrames,
): PlotGate[] {
  const out: PlotGate[] = [];
  // The display extent of the DATA on each axis — the frame a label has to land inside.
  // Cached on Sample, so this costs nothing per gate.
  const frameOf = (channel: string): [number, number] | null => {
    const idx = sample.index(channel);
    if (idx === undefined) return null;
    const [lo, hi] = sample.displayRange(idx);
    return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? [lo, hi] : null;
  };
  const axisFrames: AxisFrames = [frameOf(xChannel), frameOf(yChannel)];
  // A label is kept wherever it lands within the wider of the data's extent and the plotted
  // range: zooming in does not throw placements away (the data extent still covers them), and
  // zooming out lets a label sit in the empty part of the plot rather than snapping back.
  const union = (a: [number, number] | null, b: [number, number] | null): [number, number] | null =>
    a && b ? [Math.min(a[0], b[0]), Math.max(a[1], b[1])] : a ?? b;
  const labelFrames: AxisFrames = [union(axisFrames[0], viewFrames[0]), union(axisFrames[1], viewFrames[1])];
  const ids = gateOrder.length ? gateOrder : Object.keys(gates);
  for (const gid of ids) {
    const gate = gates[gid];
    if (!gate) continue;
    if (gate.x_channel !== xChannel || gate.y_channel !== yChannel) continue; // normal orientation only

    const counts = gateCounts[gid];
    const toDisplay = ([vx, vy]: [number, number]): [number, number] => [
      sample.gateToDisplay(gate, xChannel, vx),
      sample.gateToDisplay(gate, yChannel, vy),
    ];
    // Two-letter space badge, drawn under the label. Null on CyTOF, where it would read the
    // same on every gate forever.
    const badge = gateSpaceBadge(sample, gate);
    const floors = flogFloors(sample, gate, xChannel, yChannel);
    const common = {
      gate_id: gid,
      x_channel: xChannel,
      y_channel: yChannel,
      color: gate.color,
      name: gate.name,
      space_badge: badge?.text,
      space_hint: badge?.hint,
      ...(countScope
        ? { percent_scope: countScope.text, percent_scope_hint: countScope.hint }
        : {}),
      ...(floors ? { flog_floor: floors } : {}),
    };

    if (gate.gate_type === "quadrant") {
      // Bent arms run from the crosshair to the far edge of what the plot shows, sampled evenly
      // ON SCREEN (a transformed axis packs most of its pixels near the crosshair, where the
      // bend starts, so sampling evenly in the gate's space drew the first segment as a chord)
      // with each point evaluated in the gate's own space, so the curve on screen is the curve
      // the mask evaluates.
      let arms: QuadrantArms | undefined;
      const [xFrame, yFrame] = axisFrames;
      const xEnd = viewFrames[0]?.[1] ?? xFrame?.[1];
      const yEnd = viewFrames[1]?.[1] ?? yFrame?.[1];
      // A spider quadrant's four arms run from its centre to their ends on its box.
      const xView = viewFrames[0] ?? xFrame;
      const yView = viewFrames[1] ?? yFrame;
      const spider = spiderOverlayShape(sample, gate, xChannel, yChannel, false, xView && yView ? { x: xView, y: yView } : undefined);
      if (spider) {
        arms = spider.arms;
      } else if (gate.curl && xEnd !== undefined && yEnd !== undefined) {
        const curl = gate.curl;
        const [cx, cy] = gate.center;
        const armTo = (arm: "h" | "v", displayEnd: number): [number, number][] => {
          const channel = arm === "h" ? xChannel : yChannel;
          const origin = arm === "h" ? cx : cy;
          const start = sample.gateToDisplay(gate, channel, origin);
          if (!(displayEnd > start)) return [];
          const steps = 48;
          const pts: [number, number][] = [];
          for (let i = 0; i <= steps; i++) {
            const along = sample.displayToGate(gate, channel, start + ((displayEnd - start) * i) / steps);
            const d = along - origin;
            if (!(d >= 0)) continue;
            const bend = Math.pow(d, curl.power);
            pts.push(toDisplay(arm === "h" ? [cx + d, cy + curl.kx * bend] : [cx + curl.ky * bend, cy + d]));
          }
          return pts;
        };
        arms = { h: armTo("h", xEnd), v: armTo("v", yEnd) };
      }
      out.push({
        ...common,
        gate_type: "quadrant",
        label_offset: usableLabelOffset(gate.label_offset, [toDisplay(gate.center)], labelFrames),
        center: toDisplay(gate.center),
        ...(arms ? { arms } : {}),
        ...(spider ? { quadrant_anchors: spider.anchors } : {}),
        quadrant_counts: counts?.quadrants?.map((q) => q.event_count),
        quadrant_pcts: counts?.quadrants?.map((q) => q.percent_of_parent),
        ...(gate.quadrant_label_offsets
          ? { quadrant_label_offsets: gate.quadrant_label_offsets.map((o, q) => usableLabelOffset(o, [spider?.anchors[q] ?? toDisplay(gate.center)], labelFrames)) }
          : {}),
      });
    } else if (gate.gate_type === "rectangle") {
      // Render as the axis-aligned box (mask uses min/max), so 2- or 4-corner
      // stored rectangles both draw correctly.
      let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
      for (const [vx, vy] of gate.vertices) {
        if (vx < xmin) xmin = vx;
        if (vx > xmax) xmax = vx;
        if (vy < ymin) ymin = vy;
        if (vy > ymax) ymax = vy;
      }
      const displayVerts: [number, number][] = [
        [xmin, ymin],
        [xmax, ymin],
        [xmax, ymax],
        [xmin, ymax],
      ].map((c) => toDisplay(c as [number, number]));
      const open = (ch: string, v: number) => isUnbounded(sample.gateToRaw(gate, ch, v));
      const unbounded = {
        x: [open(xChannel, xmin), open(xChannel, xmax)] as [boolean, boolean],
        y: [open(yChannel, ymin), open(yChannel, ymax)] as [boolean, boolean],
      };
      const anyOpen = unbounded.x.some(Boolean) || unbounded.y.some(Boolean);
      // An open side is drawn at raw ±1e12 (drawnRaw), which on a logicle axis is a few decades
      // past the top: zoomed out far enough, it came into the plot as an edge, with the label on
      // the edge of the view outside it. It is drawn at least a whole span past the wider of the
      // plotted range and the data, so it stays off the plot however far out the view goes.
      for (const k of [0, 1] as const) {
        const frame = labelFrames[k];
        const sides = k === 0 ? unbounded.x : unbounded.y;
        if (!frame || !(sides[0] || sides[1])) continue;
        const span = frame[1] - frame[0];
        const ends = displayVerts.map((p) => p[k]);
        const lo = Math.min(...ends), hi = Math.max(...ends);
        for (const p of displayVerts) {
          if (sides[0] && p[k] === lo) p[k] = Math.min(lo, frame[0] - span);
          if (sides[1] && p[k] === hi) p[k] = Math.max(hi, frame[1] + span);
        }
      }
      // The renderer anchors a label at the mean of the vertices. With a side drawn past every
      // event that mean is far off the plot, so the automatic label is placed on the rectangle as
      // it appears within the plotted range (the data's frame when the range is not known), and
      // moved by the difference of the two means.
      let autoLabel = displayLabelOffset(displayVerts);
      if (anyOpen) {
        const seenFrame = (k: 0 | 1) => viewFrames[k] ?? labelFrames[k];
        const clip = (v: number, k: 0 | 1): number => {
          const frame = seenFrame(k);
          const sides = k === 0 ? unbounded.x : unbounded.y;
          if (!frame) return v;
          const ends = displayVerts.map((p) => p[k]);
          // An open lower side on a standard flog axis is drawn from raw 0 (flog_floor), which
          // may lie inside the range.
          const f = floors?.[k] ?? null;
          if (sides[0] && v === Math.min(...ends)) return f !== null ? Math.max(frame[0], f) : frame[0];
          if (sides[1] && v === Math.max(...ends)) return frame[1];
          return v;
        };
        const seen = displayVerts.map((p) => [clip(p[0], 0), clip(p[1], 1)] as [number, number]);
        const mean = (pts: [number, number][], k: 0 | 1) => pts.reduce((sum, p) => sum + p[k], 0) / pts.length;
        const own = displayLabelOffset(seen);
        // An open top reaches the top of the plot, where a label set above the rectangle would
        // sit in the margin: it goes just inside the top instead, no lower than the middle.
        const yFrame = seenFrame(1);
        if (unbounded.y[1] && yFrame) {
          const ys = seen.map((p) => p[1]);
          const top = Math.max(...ys);
          const inside = Math.max(mean(seen, 1), top - (yFrame[1] - yFrame[0]) * 0.06);
          own[1] = inside - mean(seen, 1);
        }
        autoLabel = [own[0] + mean(seen, 0) - mean(displayVerts, 0), own[1] + mean(seen, 1) - mean(displayVerts, 1)];
      }
      out.push({
        ...common,
        gate_type: "rectangle",
        vertices: displayVerts,
        ...(anyOpen ? { unbounded } : {}),
        // Label offset must be in DISPLAY space (cytof applies it to display coords).
        label_offset: usableLabelOffset(gate.label_offset, displayVerts, labelFrames) ?? autoLabel,
        percent_of_parent: counts?.percent_of_parent ?? null,
      });
    } else if (gate.gate_type === "ellipse") {
      // The renderer receives the sampled boundary as a POLYGON: the fill/stroke/label/move
      // machinery all work unchanged, and the outline bends the curve through the display
      // transforms exactly as it does for any polygon. editable:false suppresses vertex
      // handles — dragging 64 sampled points would corrupt the covariance form, and reshaping
      // an ellipse is a dedicated editor, not a vertex tweak. Body move still works: a
      // translation applies uniformly to every boundary point, and the app maps it back to
      // the mean.
      const boundary = ellipseBoundary(gate);
      const displayVerts = boundary.map(toDisplay);
      // Handle geometry, iff the gate→display map is affine on both axes across the ellipse's
      // own extent. Checked numerically with a midpoint test rather than inferred from the
      // gate's space field: a display-space gate stops being affine the moment the axis scale
      // is changed after drawing, and a raw-space gate on linear axes is perfectly editable.
      const xs = boundary.map((v) => v[0]);
      const ys = boundary.map((v) => v[1]);
      const affine = (ch: string, lo: number, hi: number): number | null => {
        const dLo = sample.gateToDisplay(gate, ch, lo);
        const dHi = sample.gateToDisplay(gate, ch, hi);
        const dMid = sample.gateToDisplay(gate, ch, (lo + hi) / 2);
        const span = Math.abs(dHi - dLo);
        if (!(span > 0)) return null;
        if (Math.abs(dMid - (dLo + dHi) / 2) > 1e-6 * span) return null;
        return (dHi - dLo) / (hi - lo || 1);
      };
      const kx = affine(gate.x_channel, Math.min(...xs), Math.max(...xs));
      const ky = affine(gate.y_channel, Math.min(...ys), Math.max(...ys));
      let handleGeom: PlotGate["ellipse"];
      if (kx !== null && ky !== null) {
        // Σ_display = K·Σ·K with K = diag(kx, ky); axes re-derived from it, because per-axis
        // scaling does not act componentwise on (major, minor, angle).
        const c = gate.covariance;
        const covD: [[number, number], [number, number]] = [
          [c[0][0] * kx * kx, c[0][1] * kx * ky],
          [c[1][0] * ky * kx, c[1][1] * ky * ky],
        ];
        const ax = axesFromCovariance(covD, gate.distance_square);
        handleGeom = { mean: toDisplay(gate.mean), major: ax.major, minor: ax.minor, angle: ax.angle };
      }
      out.push({
        ...common,
        gate_type: "polygon",
        ellipse_source: true,
        editable: false,
        ...(handleGeom ? { ellipse: handleGeom } : {}),
        vertices: displayVerts,
        outline: polygonOutline(boundary, toDisplay, displayVerts),
        label_offset: usableLabelOffset(gate.label_offset, displayVerts, labelFrames)
          ?? displayLabelOffset(displayVerts),
        percent_of_parent: counts?.percent_of_parent ?? null,
      });
    } else {
      // A raw polygon's slab (polygonWithSlab) is not the user's: its handles are the outline's
      // vertices only, and the slab is drawn as part of the outline, a strip of no height on a
      // biex floor (or reaching past the plot on an axis with no table, where it holds events).
      const parts = gate.gate_type === "polygon" && sample.gateSpace(gate) === "raw" ? polygonSlabParts(gate.vertices) : null;
      const slabbed = !!parts && parts.outline.length !== gate.vertices.length;
      const displayVerts = (slabbed ? parts!.outline : gate.vertices).map(toDisplay);
      const outline = polygonOutline(gate.vertices, toDisplay, displayVerts) ?? (slabbed ? gate.vertices.map(toDisplay) : undefined);
      // On a standard flog axis the outline is cut at raw 0 (the renderer clips the drawn polygon
      // there too); `vertices` stays the editable set.
      const cut = floors ? clipRingAtFloors(outline ?? displayVerts, floors) : undefined;
      out.push({
        ...common,
        gate_type: gate.gate_type,
        vertices: displayVerts,
        outline: cut && cut !== (outline ?? displayVerts) ? cut : outline,
        label_offset: usableLabelOffset(gate.label_offset, displayVerts, labelFrames)
          ?? displayLabelOffset(displayVerts),
        percent_of_parent: counts?.percent_of_parent ?? null,
      });
    }
  }
  return out;
}
