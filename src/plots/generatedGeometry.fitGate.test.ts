// Generated gate geometry against the engine's membership (proposal B3): "Fit gate".
//
// A gate's right-click "Fit gate" redraws it around its own events (engine/fitGate.ts,
// fitGateToEvents, called by App.computeGateFit with the plotted population). The panel's Keep
// slider is "the share of the gate's events the new boundary wraps, the densest first; below 100%
// the stragglers are left out" (FitGatePanel). So, read with the engine's own getGateMask:
//   - at Keep 100% the fitted gate holds every event the gate held;
//   - at a lower Keep it holds at least that share of them.
// Synthetic data from a seeded generator: a cluster with a scattered background, negative values on
// fluorescence axes, a pile at the scale's maximum (flow) or at zero (mass), on linear, arcsinh,
// logicle and biex axes, for raw-space and display-space gates. App opens the panel with a
// polygon's own vertex count as Vertices (App.openFitGate), so that is the count tested first.

import { describe, expect, it } from "vitest";
import { fitGateToEvents, type FitGateSettings } from "../engine/fitGate";
import { getGateMask } from "../engine/gates";
import type { EllipseGate, Gate, PolyRectGate } from "../engine/models";
import type { Sample } from "../engine/sample";
import { FLOW_RANGE, SETUPS, buildSample, rng, seeds, setupFrames, type Rng, type Setup } from "./generatedGeometry.testkit";

type GateKind = "polygon4" | "polygon7" | "rectangle" | "ellipse";
type Space = "raw" | "display" | "legacy";
type Pt = [number, number];

interface FitCase {
  seed: number;
  setup: Setup;
  space: Space;
  kind: GateKind;
  /** The gate reaches down over the axis's floor (negatives, the zero pile) or up over the pile at the maximum. */
  reach: "inside" | "floor" | "top";
}

/** The events of a case, in raw values, and the gate drawn around their cluster. */
function generate(c: FitCase): { sample: Sample; gate: Gate } {
  const r: Rng = rng(c.seed);
  const { s0, xCh, yCh, fx, fy } = setupFrames(c.setup);
  const X = (f: number) => fx[0] + f * (fx[1] - fx[0]), Y = (f: number) => fy[0] + f * (fy[1] - fy[0]);
  const toRaw = (p: Pt): Pt => [s0.displayToRaw(xCh, X(p[0])), s0.displayToRaw(yCh, Y(p[1]))];
  const cx = r.range(0.35, 0.65);
  const cy = c.reach === "floor" ? 0.12 : c.reach === "top" ? 0.88 : r.range(0.35, 0.65);
  const sx = r.range(0.03, 0.09), sy = r.range(0.03, 0.09), rho = r.range(-0.7, 0.7);
  const pts: Pt[] = [];
  for (let i = 0; i < 900; i++) {
    const a = r.normal(), b = r.normal();
    pts.push(toRaw([cx + sx * a, cy + sy * (rho * a + Math.sqrt(1 - rho * rho) * b)]));
  }
  for (let i = 0; i < 300; i++) pts.push(toRaw([r.range(0.02, 0.98), r.range(0.02, 0.98)]));
  // Below the axis's floor: negatives on fluorescence, exact zeros on mass cytometry.
  const xRaw = () => s0.displayToRaw(xCh, X(cx + sx * r.normal()));
  if (c.setup.y.kind === "fluor") for (let i = 0; i < 80; i++) pts.push([xRaw(), -r.range(20, 5000)]);
  if (c.setup.y.kind === "mass") for (let i = 0; i < 80; i++) pts.push([xRaw(), 0]);
  // A pile at the scale's maximum on flow.
  if (c.setup.instrument === "flow") for (let i = 0; i < 60; i++) pts.push([xRaw(), FLOW_RANGE - 1]);
  const sample = buildSample(c.setup, pts);

  const fields = c.space === "legacy" ? {} : sample.newGateSpaceFields(c.space, xCh, yCh);
  const base = { gate_id: "g1", name: "CD4_positive", color: "#000", label_offset: null, x_channel: xCh, y_channel: yCh, ...fields };
  const toGate = (p: Pt): Pt => [sample.displayToGate(fields, xCh, X(p[0])), sample.displayToGate(fields, yCh, Y(p[1]))];
  // The gate around the cluster, 2.5 sd out; reaching past the floor or the top when asked.
  const ry = (c.reach === "inside" ? 2.5 * sy : 0.16), rx = 2.5 * sx;
  const lo = c.reach === "floor" ? -0.06 : cy - ry, hi = c.reach === "top" ? 1.04 : cy + ry;
  if (c.kind === "rectangle") {
    const [[ax, ay], [bx, by]] = [toGate([cx - rx, lo]), toGate([cx + rx, hi])];
    return { sample, gate: { ...base, gate_type: "rectangle", vertices: [[ax, ay], [bx, ay], [bx, by], [ax, by]] } satisfies PolyRectGate };
  }
  if (c.kind === "ellipse") {
    // Drawn on screen: a display-space ellipse, its covariance carried into the gate's space by
    // the slope of display -> gate at the centre (as drawnCounted.test.ts places one).
    const mid = (lo + hi) / 2, half = (hi - lo) / 2;
    const slope = (ch: string, v: number, span: number) => {
      const h = span * 1e-3;
      return (sample.displayToGate(fields, ch, v + h) - sample.displayToGate(fields, ch, v - h)) / (2 * h);
    };
    const kx = slope(xCh, X(cx), fx[1] - fx[0]), ky = slope(yCh, Y(mid), fy[1] - fy[0]);
    const vx = (rx * (fx[1] - fx[0])) ** 2, vy = (half * (fy[1] - fy[0])) ** 2, cxy = rho * Math.sqrt(vx * vy) * 0.5;
    const g: EllipseGate = {
      ...base, gate_type: "ellipse", mean: toGate([cx, mid]),
      covariance: [[vx * kx * kx, cxy * kx * ky], [cxy * kx * ky, vy * ky * ky]], distance_square: 1,
    };
    return { sample, gate: g };
  }
  const m = c.kind === "polygon4" ? 4 : 7;
  const verts: Pt[] = [];
  for (let k = 0; k < m; k++) {
    const t = (2 * Math.PI * (k + 0.5)) / m;
    const fy0 = (lo + hi) / 2 + ((hi - lo) / 2) * Math.sin(t) * 1.15;
    verts.push(toGate([cx + rx * 1.15 * Math.cos(t), fy0]));
  }
  return { sample, gate: { ...base, gate_type: "polygon", vertices: verts } satisfies PolyRectGate };
}

interface FitOutcome { held: number; before: number; lost: number; fitted: Gate | null }

function fit(sample: Sample, gate: Gate, settings: FitGateSettings): FitOutcome {
  const data = sample.gatingDataFor(gate);
  const was = getGateMask(gate, data);
  const res = fitGateToEvents(gate, sample, null, settings);
  let before = 0;
  for (const v of was) if (v) before++;
  if (!res) return { held: 0, before, lost: before, fitted: null };
  const now = getGateMask(res.gate, sample.gatingDataFor(res.gate));
  let held = 0;
  for (let i = 0; i < was.length; i++) if (was[i] && now[i]) held++;
  return { held, before, lost: before - held, fitted: res.gate };
}

/** The settings App opens the panel with, Keep and Margin as given. */
function settingsFor(gate: Gate, keep: number, margin: number, vertices?: number): FitGateSettings {
  return { keep, margin, maxVertices: vertices ?? (gate.gate_type === "polygon" ? gate.vertices.length : 24) };
}

function casesFor(kind: GateKind, reach: FitCase["reach"][], n: number): FitCase[] {
  const out: FitCase[] = [];
  for (const setup of SETUPS) for (const space of setup.spaces) for (const rch of reach) {
    for (const seed of seeds(n, 1000 * (SETUPS.indexOf(setup) + 1) + 100 * setup.spaces.indexOf(space) + 10 * reach.indexOf(rch))) {
      out.push({ seed, setup, space, kind, reach: rch });
    }
  }
  return out;
}

const label = (c: FitCase) => `seed=${c.seed} ${c.setup.name} | ${c.kind} | ${c.space} | ${c.reach}`;

/** Every case at these settings whose fitted gate holds fewer of the gate's events than `need` of them. */
function shortfalls(cases: FitCase[], keep: number, margin: number, vertices?: number): string[] {
  const bad: string[] = [];
  for (const c of cases) {
    const { sample, gate } = generate(c);
    const o = fit(sample, gate, settingsFor(gate, keep, margin, vertices));
    if (o.before < 3) continue;
    const need = Math.ceil(keep * o.before - 1e-9);
    if (o.held < need) bad.push(`${label(c)}: keep ${keep} margin ${margin}: held ${o.held} of the gate's ${o.before} events, wants ${need}`);
  }
  return bad;
}

/** A raw gate on a biex axis reaching its floor: the known GATE-1 class (#1095, #1106), not tested here. */
const notBiexFloor = (c: FitCase) => !(c.setup.floor && c.space === "raw" && c.reach === "floor");
/** Any gate on a biex axis reaching its floor: a fitted vertex pushed below the floor by the margin is clamped there, the same class. */
const notOnBiexFloor = (c: FitCase) => !(c.setup.floor && c.reach === "floor");
/** A gate pushed past the top of a biex table by the margin: the known biex-ceiling class (#1095), not tested here. */
const notBiexTop = (c: FitCase) => !(c.setup.floor && c.reach === "top");
/** Axes on which a raw gate's straight edges are straight on the plot. */
const straightRaw = (c: FitCase) => c.space !== "raw" || c.setup.name === "linear scatter";
const linearOnly = (c: FitCase) => c.setup.name === "linear scatter" || c.setup.name === "CyTOF arcsinh";

describe("Fit gate holds the share of the gate's events its Keep states", () => {
  it("cases are generated with events in the gate on every setup and space", () => {
    for (const kind of ["polygon7", "rectangle", "ellipse"] as const) {
      for (const c of casesFor(kind, ["inside"], 1)) {
        const { sample, gate } = generate(c);
        const o = fit(sample, gate, settingsFor(gate, 1, 0.03));
        expect(o.before, label(c)).toBeGreaterThan(100);
        expect(o.fitted, label(c)).not.toBeNull();
      }
    }
  });

  it("a rectangle at Keep 100% and the default margin holds every event it held", () => {
    const bad = shortfalls(casesFor("rectangle", ["inside", "floor", "top"], 4).filter(notBiexFloor), 1, 0.03);
    expect(bad).toEqual([]);
  });

  it("a rectangle at Keep 95%, 80% and 50% holds at least that share of its events", () => {
    const cases = casesFor("rectangle", ["inside", "floor", "top"], 3).filter(notBiexFloor);
    const bad = [0.95, 0.8, 0.5].flatMap((k) => shortfalls(cases, k, 0.03));
    expect(bad).toEqual([]);
  });

  it("a polygon with Vertices at 48 at Keep 100% holds every event it held where its edges are straight on the plot", () => {
    const bad = shortfalls(casesFor("polygon7", ["inside", "floor", "top"], 4).filter(straightRaw).filter(notOnBiexFloor).filter(notBiexTop), 1, 0.03, 48);
    expect(bad).toEqual([]);
  });

  it("an ellipse at Keep 100% and the default margin holds every event it held", () => {
    const bad = shortfalls(casesFor("ellipse", ["inside", "top"], 4).filter(notBiexTop), 1, 0.03);
    expect(bad).toEqual([]);
  });

  it("an ellipse at Keep 95% and 80% holds at least that share of its events", () => {
    const cases = casesFor("ellipse", ["inside"], 3);
    const bad = [0.95, 0.8].flatMap((k) => shortfalls(cases, k, 0.03));
    expect(bad).toEqual([]);
  });

  it("Fit gate at Keep 100% holds every event a polygon held at the polygon's own vertex count (was XF:GG/fit-polygon-vertex-cap)", () => {
    // Linear axes only, so the cut is the only cause. App.openFitGate opens the panel with
    // Vertices at the polygon's own count; fitPolygonBoundary's simplifyConvex then removes the
    // hull's least-area corners until that count fits, and each corner removed takes the events
    // beyond its new chord out of the gate. The 3 % margin does not bring them back.
    // Smallest: seed=1000 linear scatter | polygon4 | raw | inside: 857 of 879 held.
    const bad = shortfalls(casesFor("polygon4", ["inside"], 4).filter(linearOnly), 1, 0.03)
      .concat(shortfalls(casesFor("polygon7", ["inside"], 4).filter(linearOnly), 1, 0.03));
    expect(bad).toEqual([]);
  });

  it("Fit gate below Keep 100% holds at least the stated share of a polygon's events at the polygon's own vertex count (was XF:GG/fit-polygon-vertex-cap-share)", () => {
    // Smallest: seed=1000 linear scatter | polygon4 | raw | inside at Keep 95%: 786 of 879 held, 836 wanted.
    const cases = casesFor("polygon4", ["inside"], 3).filter(linearOnly);
    const bad = [0.95, 0.8].flatMap((k) => shortfalls(cases, k, 0.03));
    expect(bad).toEqual([]);
  });

  it("Fit gate holds every kept event of a raw-space polygon on a logicle, arcsinh or biex axis (was XF:GG/fit-raw-polygon-bow)", () => {
    // fitPolygonBoundary wraps the kept events in DISPLAY units and fitGateToEvents maps only the
    // vertices to the gate's raw space; the engine then tests edges straight in raw values, which
    // on a non-linear axis bow inward of the display hull, past events the hull wrapped.
    // Smallest: seed=3002 logicle | polygon7 | raw | inside, Vertices 48, margin 3 %: event 831
    // (raw 902.76, 3689.99) lies inside the fitted polygon's display chords and outside it as counted.
    const cases = casesFor("polygon7", ["inside"], 8).filter((c) => c.space === "raw" && !straightRaw(c));
    const bad = shortfalls(cases, 1, 0.03, 48);
    expect(bad).toEqual([]);
  });

  it("Fit gate at Keep 100% with Margin 0% holds the events on the boundary it fitted through them (was XF:GG/fit-margin-zero)", () => {
    // Margin 0 is on the slider (FIT_GATE_RANGES.margin.min). The kept events on the box, hull or
    // ellipse boundary are mapped from their float32 display values (or their distance) back into
    // the gate's space and land a rounding error either side of the event. With a pile of events
    // at one value on that boundary the whole pile goes: seed=5010 biex | rectangle | raw | top,
    // 899 of 961 held (the 60 events at 262,143 out). Smallest: seed=1101 linear scatter | ellipse
    // | display | inside, 909 of 910.
    const bad = shortfalls(casesFor("rectangle", ["inside", "top"], 4).filter((c) => !(c.setup.floor && c.reach === "top" && c.space === "display")), 1, 0)
      .concat(shortfalls(casesFor("ellipse", ["inside"], 4), 1, 0));
    expect(bad).toEqual([]);
  });
});
