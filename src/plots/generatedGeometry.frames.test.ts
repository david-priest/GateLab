// @vitest-environment jsdom
//
// Generated gate geometry against the frames GateLab fits (proposal B3): "Fit data + gates".
//
// The automatic frame of an axis (Sample.displayRange: the 0.1st to 99.9th percentiles with 5 %
// padding, the top held to $PnR on flow) claims to contain the robust event distribution. "Fit
// data + gates" on the Gating tab (App.fitPlotAxes: includePlotGatesInAxisRange over the payload
// gates, engine/axisRange.ts) claims to contain that and "every gate on these axes"; the
// Strategy and Illustration tabs' "Fit data + gates" (App.fitChannels: fitChannelAxisRange over
// coordinates App gathers per channel) claims "every plot shown here to its data and the gates on
// it". Checked here: the frames contain every gate vertex, centre and spider arm end, every point
// of the outline the plot draws, and the events they claim.
//
// jsdom: payloadFor builds the payload as the app does (gatePayload.buildPlotGates).

import { describe, expect, it } from "vitest";
import { fitChannelAxisRange, includePlotGatesInAxisRange } from "../engine/axisRange";
import { ellipseBoundary } from "../engine/ellipse";
import { gateFitPoints } from "./gateFitPoints";
import { UNBOUNDED, isUnbounded, type EllipseGate, type Gate, type PolyRectGate, type QuadrantGate } from "../engine/models";
import { quantileType7 } from "../engine/transforms";
import type { Sample } from "../engine/sample";
import { payloadFor } from "./drawnCounted";
import { FLOW_RANGE, SETUPS, buildSample, rng, seeds, setupFrames, type Rng, type Setup } from "./generatedGeometry.testkit";

type Pt = [number, number];
type Kind = "rectangle" | "rectangle open" | "polygon" | "ellipse" | "quadrant" | "spider";
const KINDS: Kind[] = ["rectangle", "rectangle open", "polygon", "ellipse", "quadrant", "spider"];

interface FrameCase { seed: number; setup: Setup; kind: Kind; space: "raw" | "display" | "legacy" }

/** A sample of the setup: a cloud, negatives, a pile at the scale's maximum (flow) or at zero (mass). */
function caseSample(r: Rng, setup: Setup): Sample {
  const { s0, xCh, yCh, fx, fy } = setupFrames(setup);
  const toRaw = (ch: string, f: Pt, k: 0 | 1) => s0.displayToRaw(ch, (k ? fy : fx)[0] + f[k] * ((k ? fy : fx)[1] - (k ? fy : fx)[0]));
  const pts: Pt[] = [];
  for (let i = 0; i < 1500; i++) {
    const p: Pt = [r.range(0.1, 0.9) + 0.05 * r.normal(), r.range(0.1, 0.9) + 0.05 * r.normal()];
    pts.push([toRaw(xCh, p, 0), toRaw(yCh, p, 1)]);
  }
  if (setup.instrument === "flow") for (let i = 0; i < 40; i++) pts.push([toRaw(xCh, [r.u(), 0], 0), FLOW_RANGE - 1]);
  if (setup.y.kind === "fluor") for (let i = 0; i < 40; i++) pts.push([toRaw(xCh, [r.u(), 0], 0), -r.range(10, 3000)]);
  if (setup.y.kind === "mass") for (let i = 0; i < 40; i++) pts.push([toRaw(xCh, [r.u(), 0], 0), 0]);
  return buildSample(setup, pts);
}

/** A gate placed in fractions of the frame, some of it past the data on any side. */
function caseGate(r: Rng, s: Sample, c: FrameCase): Gate {
  const { xCh, yCh, fx, fy } = setupFrames(c.setup);
  const fields = c.space === "legacy" ? {} : s.newGateSpaceFields(c.space, xCh, yCh);
  const D = (f: Pt): Pt => [fx[0] + f[0] * (fx[1] - fx[0]), fy[0] + f[1] * (fy[1] - fy[0])];
  const G = (f: Pt): Pt => { const d = D(f); return [s.displayToGate(fields, xCh, d[0]), s.displayToGate(fields, yCh, d[1])]; };
  const at = (): Pt => [r.range(-0.25, 1.25), r.range(-0.25, 1.25)];
  const base = { gate_id: "g1", name: "CD4_positive", color: "#000", label_offset: null, x_channel: xCh, y_channel: yCh, ...fields };
  switch (c.kind) {
    case "rectangle":
    case "rectangle open": {
      const a = at(), b: Pt = [a[0] + r.range(0.05, 0.5), a[1] + r.range(0.05, 0.5)];
      const [ax, ay] = G(a), [bx, by] = G(b);
      const v: Pt[] = [[ax, ay], [bx, ay], [bx, by], [ax, by]];
      if (c.kind === "rectangle open") v.forEach((p, i) => { if (i >= 2) p[1] = UNBOUNDED; });
      return { ...base, gate_type: "rectangle", vertices: v } satisfies PolyRectGate;
    }
    case "polygon": {
      const c0 = at(), n = r.int(3, 9), rad = r.range(0.05, 0.35);
      const v: Pt[] = [];
      for (let k = 0; k < n; k++) { const t = (2 * Math.PI * k) / n + r.range(0, 0.4); v.push(G([c0[0] + rad * Math.cos(t), c0[1] + rad * Math.sin(t)])); }
      return { ...base, gate_type: "polygon", vertices: v } satisfies PolyRectGate;
    }
    case "ellipse": {
      const m = G(at());
      const slope = (ch: string, k: 0 | 1, d: number) => { const sp = k ? fy[1] - fy[0] : fx[1] - fx[0], h = 1e-3 * sp; return (s.displayToGate(fields, ch, d + h) - s.displayToGate(fields, ch, d - h)) / (2 * h); };
      const md: Pt = [s.gateToDisplay(fields, xCh, m[0]), s.gateToDisplay(fields, yCh, m[1])];
      const kx = slope(xCh, 0, md[0]), ky = slope(yCh, 1, md[1]);
      const a = r.range(0.05, 0.4) * (fx[1] - fx[0]), b = r.range(0.02, 1) * a * (fy[1] - fy[0]) / (fx[1] - fx[0]), t = r.range(0, Math.PI);
      const sxx = a * a * Math.cos(t) ** 2 + b * b * Math.sin(t) ** 2, syy = a * a * Math.sin(t) ** 2 + b * b * Math.cos(t) ** 2, sxy = (a * a - b * b) * Math.sin(t) * Math.cos(t);
      return { ...base, gate_type: "ellipse", mean: m, covariance: [[sxx * kx * kx, sxy * kx * ky], [sxy * kx * ky, syy * ky * ky]], distance_square: 1 } satisfies EllipseGate;
    }
    case "quadrant":
      return { ...base, gate_type: "quadrant", center: G(at()) } satisfies QuadrantGate;
    case "spider": {
      const c0: Pt = [r.range(0.2, 0.8), r.range(0.2, 0.8)], lo = r.range(-0.4, -0.02), hi = r.range(1.02, 1.4);
      return {
        ...base, gate_type: "quadrant", center: G(c0),
        arms: { down: G([c0[0] + r.range(-0.1, 0.1), lo]), right: G([hi, c0[1] + r.range(-0.1, 0.1)]), up: G([c0[0] + r.range(-0.1, 0.1), hi]), left: G([lo, c0[1] + r.range(-0.1, 0.1)]) },
      } satisfies QuadrantGate;
    }
  }
}

function cases(n: number): FrameCase[] {
  const out: FrameCase[] = [];
  for (const setup of SETUPS) for (const space of setup.spaces) for (const kind of KINDS) {
    if (kind === "spider" && space === "raw") continue; // created in display space (GateModals)
    for (const seed of seeds(n, 10000 * (SETUPS.indexOf(setup) + 1) + 1000 * setup.spaces.indexOf(space) + 100 * KINDS.indexOf(kind))) out.push({ seed, setup, kind, space });
  }
  return out;
}

const label = (c: FrameCase) => `seed=${c.seed} ${c.setup.name} | ${c.kind} | ${c.space}`;
const contains = ([lo, hi]: [number, number], v: number, tol: number) => v >= lo - tol && v <= hi + tol;

/** What the plot draws of a gate, in display units: vertices, outline, centre, arm ends; open sides left out. */
function drawnPoints(pg: ReturnType<typeof payloadFor>): { x: number[]; y: number[] } {
  const x: number[] = [], y: number[] = [];
  const open = pg.unbounded;
  const vs = pg.vertices ?? [];
  const xs = vs.map((v) => v[0]), ys = vs.map((v) => v[1]);
  const [xlo, xhi, ylo, yhi] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (const [vx, vy] of [...vs, ...(pg.outline ?? [])]) {
    if (!(open && ((open.x[0] && vx === xlo) || (open.x[1] && vx === xhi)))) x.push(vx);
    if (!(open && ((open.y[0] && vy === ylo) || (open.y[1] && vy === yhi)))) y.push(vy);
  }
  if (pg.center) { x.push(pg.center[0]); y.push(pg.center[1]); }
  const arms = pg.arms as unknown as { spider?: boolean; h?: Pt[]; v?: Pt[]; l?: Pt[]; d?: Pt[] } | undefined;
  if (arms?.spider) for (const line of [arms.h, arms.v, arms.l, arms.d]) if (line?.length) { const e = line[line.length - 1]; x.push(e[0]); y.push(e[1]); }
  return { x: x.filter(Number.isFinite), y: y.filter(Number.isFinite) };
}

describe("the automatic frame holds the events it claims", () => {
  it("holds the 0.1st to 99.9th percentile of each axis's drawn values, up to $PnR on flow", () => {
    const bad: string[] = [];
    for (const setup of SETUPS) for (const seed of seeds(5, 500 + 10 * SETUPS.indexOf(setup))) {
      const s = caseSample(rng(seed), setup);
      for (const ch of [setup.x, setup.y]) {
        const i = s.channels.findIndex((c) => c.pnn === ch.name);
        const col = Array.from(s.displayColumn(i)).filter(Number.isFinite).sort((a, b) => a - b);
        const [lo, hi] = s.displayRange(i);
        const qlo = quantileType7(col, 0.001), qhi = quantileType7(col, 0.999);
        const ceiling = s.displayCeiling(i);
        const top = ceiling !== undefined && qhi > ceiling ? ceiling : qhi;
        if (!(lo <= qlo && hi >= top)) bad.push(`seed=${seed} ${setup.name} ${ch.name}: frame [${lo}, ${hi}] misses [${qlo}, ${top}]`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("Fit data + gates (Gating tab) holds the data and every gate on the plot", () => {
  it("contains every vertex, outline point, centre and spider arm end the plot draws", () => {
    const bad: string[] = [];
    for (const c of cases(4)) {
      const r = rng(c.seed);
      const s = caseSample(r, c.setup);
      const g = caseGate(r, s, c);
      const xi = s.index(g.x_channel)!, yi = s.index(g.y_channel)!;
      const data: [[number, number], [number, number]] = [s.displayRange(xi), s.displayRange(yi)];
      const pg = payloadFor(s, g, data);
      const fx = includePlotGatesInAxisRange(data[0], [pg], "x"), fy = includePlotGatesInAxisRange(data[1], [pg], "y");
      if (!(fx[0] <= data[0][0] && fx[1] >= data[0][1] && fy[0] <= data[1][0] && fy[1] >= data[1][1])) bad.push(`${label(c)}: the fit narrowed the data's frame`);
      const { x, y } = drawnPoints(pg);
      const outX = x.filter((v) => !contains(fx, v, 0)), outY = y.filter((v) => !contains(fy, v, 0));
      if (outX.length || outY.length) bad.push(`${label(c)}: ${outX.length + outY.length} drawn points outside the fitted frame x [${fx}] y [${fy}], e.g. ${[...outX, ...outY][0]}`);
    }
    expect(bad).toEqual([]);
  });

  it("contains an ellipse's own extent, not only the 64 points the plot samples, to within half a pixel of a 400-pixel plot", () => {
    const bad: string[] = [];
    for (const c of cases(8).filter((k) => k.kind === "ellipse")) {
      const r = rng(c.seed);
      const s = caseSample(r, c.setup);
      const g = caseGate(r, s, c) as EllipseGate;
      const xi = s.index(g.x_channel)!, yi = s.index(g.y_channel)!;
      const data: [[number, number], [number, number]] = [s.displayRange(xi), s.displayRange(yi)];
      const pg = payloadFor(s, g, data);
      const fx = includePlotGatesInAxisRange(data[0], [pg], "x"), fy = includePlotGatesInAxisRange(data[1], [pg], "y");
      const dense = ellipseBoundary(g, 4096).map(([gx, gy]) => [s.gateToDisplay(g, g.x_channel, gx), s.gateToDisplay(g, g.y_channel, gy)]);
      const tx = (fx[1] - fx[0]) / 800, ty = (fy[1] - fy[0]) / 800;
      const out = dense.filter(([dx, dy]) => !contains(fx, dx, tx) || !contains(fy, dy, ty));
      if (out.length) bad.push(`${label(c)}: ${out.length} of 4,096 boundary points outside the fitted frame`);
    }
    expect(bad).toEqual([]);
  });
});

describe("Fit data + gates (Strategy and Illustration tabs) holds every gate drawn on the channel", () => {
  /**
   * App.fitChannels, replayed: per channel, each gate's points (gateFitPoints, which App uses)
   * converted with gateToDisplay, an unbounded side left out; then
   * fitChannelAxisRange(displayRange, coordinates).
   */
  function strategyFit(s: Sample, g: Gate, key: string, k: 0 | 1): [number, number] {
    const points = gateFitPoints(g);
    const coords: number[] = [];
    for (const p of points) {
      if (!p) continue;
      const v = p[k];
      if (isUnbounded(s.gateToRaw(g, key, v))) continue;
      coords.push(s.gateToDisplay(g, key, v));
    }
    return fitChannelAxisRange(s.displayRange(s.index(key)!), coords);
  }

  it("contains every vertex, centre and spider arm end of a rectangle, polygon or quadrant", () => {
    const bad: string[] = [];
    for (const c of cases(4).filter((k) => k.kind !== "ellipse")) {
      const r = rng(c.seed);
      const s = caseSample(r, c.setup);
      const g = caseGate(r, s, c);
      const fx = strategyFit(s, g, g.x_channel, 0), fy = strategyFit(s, g, g.y_channel, 1);
      const { x, y } = drawnPoints(payloadFor(s, g, [fx, fy]));
      const out = [...x.filter((v) => !contains(fx, v, 0)), ...y.filter((v) => !contains(fy, v, 0))];
      if (out.length) bad.push(`${label(c)}: ${out.length} drawn points outside the fitted frame, e.g. ${out[0]}`);
    }
    expect(bad).toEqual([]);
  });

  it("Fit data + gates on the Strategy and Illustration tabs keeps the whole drawn ellipse inside the frame", () => {
    // App.fitChannels once gathered ellipseBoundary(gate, 16). Where those 16 points lay inside
    // the data's frame the range was not widened, while the curve between them (drawn from 64
    // points) reached past it, by up to 1 - cos(pi/16), about 2 %, of the semi-axis
    // (XF:GG/strategy-fit-ellipse-16). It now gathers the plot's own 64 points (gateFitPoints).
    // Ellipses placed so their 16 sampled points stop just inside the data's frame on one side.
    // Held where gate units are display units (a display-space gate under the transform it was
    // drawn in, a CyTOF gate, a raw gate on linear axes), so a shift of the mean is a shift on the plot.
    const bad: string[] = [];
    let placed = 0;
    for (const setup of SETUPS) for (const space of setup.spaces) {
      if (space === "raw" && setup.name !== "linear scatter") continue;
      for (const seed of seeds(6, 90000 + 100 * SETUPS.indexOf(setup) + 10 * setup.spaces.indexOf(space))) {
        const r = rng(seed);
        const s = caseSample(r, setup);
        const { xCh, yCh } = setupFrames(setup);
        const fields = space === "legacy" ? {} : s.newGateSpaceFields(space, xCh, yCh);
        const data: [[number, number], [number, number]] = [s.displayRange(s.index(xCh)!), s.displayRange(s.index(yCh)!)];
        const X = data[0][1] - data[0][0], Y = data[1][1] - data[1][0];
        const a = r.range(0.1, 0.35), b = a * r.range(0.3, 1), t = r.range(0, Math.PI);
        const sxx = (a * a * Math.cos(t) ** 2 + b * b * Math.sin(t) ** 2) * X * X, syy = (a * a * Math.sin(t) ** 2 + b * b * Math.cos(t) ** 2) * Y * Y;
        const sxy = (a * a - b * b) * Math.sin(t) * Math.cos(t) * X * Y;
        const g0: EllipseGate = {
          gate_id: "g1", name: "CD4_positive", color: "#000", label_offset: null, x_channel: xCh, y_channel: yCh, gate_type: "ellipse", ...fields,
          mean: [(data[0][0] + data[0][1]) / 2, (data[1][0] + data[1][1]) / 2], covariance: [[sxx, sxy], [sxy, syy]], distance_square: 1,
        };
        // Set the mean back from one edge by the reach of the 16 sampled points, less a hair.
        const side = r.int(0, 3), k = side < 2 ? 0 : 1, high = side % 2 === 0;
        const sampled = ellipseBoundary(g0, 16).map((p) => p[k] - g0.mean[k]);
        const reach = high ? Math.max(...sampled) : Math.min(...sampled);
        const mean: Pt = [...g0.mean] as Pt;
        mean[k] = (high ? data[k][1] : data[k][0]) - reach - (high ? 1 : -1) * 1e-9 * (k ? Y : X);
        const g: EllipseGate = { ...g0, mean };
        if (Math.abs(s.gateToDisplay(g, k ? yCh : xCh, mean[k]) - mean[k]) > 1e-6 * (k ? Y : X)) throw new Error(`${setup.name} ${space}: gate units are not display units`);
        placed++;
        const fx = strategyFit(s, g, xCh, 0), fy = strategyFit(s, g, yCh, 1);
        const pg = payloadFor(s, g, [fx, fy]);
        const tx = (fx[1] - fx[0]) / 800, ty = (fy[1] - fy[0]) / 800;
        const px = (d: number) => Math.max(fx[0] - d, d - fx[1]) / (fx[1] - fx[0]) * 400, py = (d: number) => Math.max(fy[0] - d, d - fy[1]) / (fy[1] - fy[0]) * 400;
        const out = pg.vertices!.filter(([dx, dy]) => !contains(fx, dx, tx) || !contains(fy, dy, ty));
        if (out.length) {
          const past = Math.max(...out.map(([dx, dy]) => Math.max(px(dx), py(dy))));
          bad.push(`seed=${seed} ${setup.name} | ellipse | ${space}: ${out.length} of the 64 drawn outline points lie outside the fitted frame, up to ${past.toFixed(1)} px of a 400 px plot`);
        }
      }
    }
    expect(placed).toBeGreaterThan(30);
    expect(bad).toEqual([]);
  });
});
