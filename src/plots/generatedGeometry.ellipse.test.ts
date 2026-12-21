// @vitest-environment jsdom
//
// Generated gate geometry against the engine's membership (proposal B3): ellipses.
//
// 1. The outline GateLab generates for an ellipse (engine/ellipse.ts ellipseBoundary, which the
//    plot payload, the axis fit and the FlowJo, FlowJo 11, Chorus and Gating-ML writers sample)
//    lies on the ellipse as the engine decides membership (ellipseQuadraticForm, gateMaskEllipse):
//    each outline point's quadratic form is the gate's distanceSquare, a point a little inside is
//    in the gate and one a little outside is not. The handles the plot draws (the payload's
//    ellipse: mean, major, minor, angle in display units) describe that same outline.
// 2. An ellipse written by GateLab's own writers (Gating-ML standard and Cytobank, FlowJo 10,
//    FlowJo 11) and read back by its own readers holds the same events, or a note of the writer or
//    reader names the gate (an approximation the format makes and says, as the interchange round
//    trip in src/interchangeRoundTrip counts it). That harness tests one fixed ellipse per axis;
//    here the ellipses are generated: any angle, eccentricity to 1:60, sizes from a sliver to most
//    of the axis, centred anywhere including below zero, with events on rings just inside and
//    just outside the boundary, negatives and a pile at the scale's maximum.
//
// Synthetic files only, written here: channels Time, FSC-A, SSC-A, FL1-A, FL2-A; files D1 and D2.

import { describe, expect, it } from "vitest";
import { axesFromCovariance, covarianceFromAxes, ellipseBoundary, ellipseQuadraticForm } from "../engine/ellipse";
import { gateMaskEllipse } from "../engine/gates";
import { writeFcs } from "../engine/fcsExport";
import { exportGatingML } from "../engine/gatingmlExport";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "../engine/flowjo11Workbench";
import { linkChildToParent, newGateRef, newPopulation, newRootPopulation, type EllipseGate, type PopulationMap, type TransformSpec } from "../engine/models";
import { transformFromSpec } from "../engine/sample";
import type { Sample } from "../engine/sample";
import { recomputeOwnTreeGating } from "../store";
import { importGatingOnto, openFcs, type GatingTree } from "../headless/headless";
import { payloadFor } from "./drawnCounted";
import { rng, seeds, type Rng } from "./generatedGeometry.testkit";

type Mat = [[number, number], [number, number]];

/** A generated covariance: half-axes a >= b at angle t, as covarianceFromAxes builds it. */
function randomShape(r: Rng, scale: number): { cov: Mat; major: number; minor: number; angle: number; d2: number } {
  const major = scale * r.range(0.02, 0.6);
  const minor = major / r.pick([1, 1.0001, 1.5, 4, 20, 60]);
  const angle = r.pick([0, Math.PI / 2, Math.PI / 4, r.range(-Math.PI, Math.PI), r.range(-Math.PI, Math.PI)]);
  const d2 = r.pick([1, 2.5, 4, 0.3]);
  return { cov: covarianceFromAxes(major, minor, angle, d2), major, minor, angle, d2 };
}

const formOf = (g: EllipseGate, x: number, y: number): number => {
  const { ia, ib, ic } = ellipseQuadraticForm(g);
  const dx = x - g.mean[0], dy = y - g.mean[1];
  return ia * dx * dx + 2 * ib * dx * dy + ic * dy * dy;
};

describe("an ellipse's generated outline lies on the ellipse the engine counts", () => {
  it("each outline point's quadratic form is the gate's distanceSquare, and points just inside and outside fall on their sides", () => {
    const bad: string[] = [];
    for (const seed of seeds(300, 1)) {
      const r = rng(seed);
      const scale = r.pick([1, 10, 1000, 262144]);
      const { cov, d2 } = randomShape(r, scale);
      const g: EllipseGate = {
        gate_id: "e", name: "E1", color: "#000", label_offset: null, x_channel: "a", y_channel: "b", gate_type: "ellipse",
        mean: [r.range(-0.3, 1) * scale, r.range(-0.3, 1) * scale], covariance: cov, distance_square: d2,
      };
      for (const n of [16, 64, 256]) {
        const ring = ellipseBoundary(g, n);
        const worst = Math.max(...ring.map(([x, y]) => Math.abs(formOf(g, x, y) / d2 - 1)));
        if (worst > 1e-9) bad.push(`seed=${seed} n=${n}: an outline point's form is off distanceSquare by ${worst.toExponential(2)} of it`);
        const near = (f: number) => ring.map(([x, y]) => [g.mean[0] + (x - g.mean[0]) * f, g.mean[1] + (y - g.mean[1]) * f] as [number, number]);
        const inside = gateMaskEllipse(near(1 - 1e-6).map((p) => p[0]), near(1 - 1e-6).map((p) => p[1]), g);
        const outside = gateMaskEllipse(near(1 + 1e-6).map((p) => p[0]), near(1 + 1e-6).map((p) => p[1]), g);
        if (inside.some((v) => !v)) bad.push(`seed=${seed} n=${n}: a point 1e-6 inside the outline is outside the gate`);
        if (outside.some((v) => v)) bad.push(`seed=${seed} n=${n}: a point 1e-6 outside the outline is inside the gate`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("covariance -> axes -> covariance (the handle edit's path) holds the same events", () => {
    const bad: string[] = [];
    for (const seed of seeds(300, 1001)) {
      const r = rng(seed);
      const scale = r.pick([1, 10, 1000, 262144]);
      const { cov, d2 } = randomShape(r, scale);
      const g: EllipseGate = {
        gate_id: "e", name: "E1", color: "#000", label_offset: null, x_channel: "a", y_channel: "b", gate_type: "ellipse",
        mean: [0.4 * scale, 0.3 * scale], covariance: cov, distance_square: d2,
      };
      const ax = axesFromCovariance(cov, d2);
      const back: EllipseGate = { ...g, covariance: covarianceFromAxes(ax.major, ax.minor, ax.angle, d2) };
      // Events on rings 0.1 % inside and outside, and scattered.
      const xs: number[] = [], ys: number[] = [];
      for (const f of [0.999, 1.001]) for (const [x, y] of ellipseBoundary(g, 128)) { xs.push(g.mean[0] + (x - g.mean[0]) * f); ys.push(g.mean[1] + (y - g.mean[1]) * f); }
      const a = gateMaskEllipse(xs, ys, g), b = gateMaskEllipse(xs, ys, back);
      const differ = a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);
      if (differ) bad.push(`seed=${seed}: ${differ} of ${xs.length} events change side after covariance -> axes -> covariance`);
    }
    expect(bad).toEqual([]);
  });
});

// --- the plot's handles ------------------------------------------------------------------------

describe("the plot's ellipse handles describe the outline it draws", () => {
  it("major, minor and angle in display units give the drawn outline, on linear and on display-space axes", () => {
    const bad: string[] = [];
    let checked = 0;
    for (const seed of seeds(60, 2001)) {
      const r = rng(seed);
      const s = fileSample(r, "D1.fcs");
      const axis = r.pick(["linear scatter", "arcsinh", "logicle"] as const);
      const [xp, yp] = axis === "linear scatter" ? ["FSC-A", "SSC-A"] : ["FL1-A", "FL2-A"];
      const xk = keyOfPnn(s, xp), yk = keyOfPnn(s, yp);
      if (axis === "linear scatter") { s.setScatterScale(s.index(xk)!, "linear"); s.setScatterScale(s.index(yk)!, "linear"); }
      else { s.setFluorScale(s.index(xk)!, axis); s.setFluorScale(s.index(yk)!, axis); }
      // Drawn on screen: held in the display the plot shows (raw on linear axes, as a raw gate is drawn).
      const fields = axis === "linear scatter" ? s.newGateSpaceFields("raw", xk, yk) : s.newGateSpaceFields("display", xk, yk);
      const g = generatedEllipse(r, s, fields, xk, yk);
      const frames: [[number, number], [number, number]] = [[-1e9, 1e9], [-1e9, 1e9]];
      const pg = payloadFor(s, g, frames);
      if (!pg.ellipse) { bad.push(`seed=${seed} ${axis}: no handles offered for an ellipse drawn on the plot's own axes`); continue; }
      checked++;
      const { mean, major, minor, angle } = pg.ellipse;
      const handles: EllipseGate = { ...g, mean, covariance: covarianceFromAxes(major, minor, angle, g.distance_square) };
      const worst = Math.max(...pg.vertices!.map(([x, y]) => Math.abs(Math.sqrt(formOf(handles, x, y) / g.distance_square) - 1)));
      if (worst > 1e-6) bad.push(`seed=${seed} ${axis}: the drawn outline lies ${worst.toExponential(2)} of its radius off the handles' ellipse`);
    }
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(40);
  });
});

// --- round trips through GateLab's own writers and readers ----------------------------------------

const RANGE = 262144;
const CHANNELS = ["Time", "FSC-A", "SSC-A", "FL1-A", "FL2-A"] as const;
const SPECS = {
  logicle: { kind: "logicle", T: RANGE, W: 0.5, M: 4.5, A: 0 } as TransformSpec,
  arcsinh: { kind: "asinh", cofactor: 150 } as TransformSpec,
  biex: { kind: "biex", maxValue: RANGE, pos: 4.42, neg: 0, widthBasis: -10, channelRange: 256, tableChannels: 4096 } as TransformSpec,
  flog: { kind: "flog", T: RANGE, M: 4.5, standard: true } as TransformSpec,
};
type Axis = "linear" | keyof typeof SPECS;
const AXES: Axis[] = ["linear", "logicle", "arcsinh", "biex", "flog"];
type Format = "gatingml" | "gatingmlCytobank" | "flowjo10" | "flowjo11";
const FORMATS: Format[] = ["gatingml", "gatingmlCytobank", "flowjo10", "flowjo11"];

const keyOfPnn = (s: Sample, pnn: string) => s.channels.find((c) => c.pnn === pnn)!.key;

/** A file's events: a scattered background, negatives, a pile at the scale's maximum; FL1-A and FL2-A only. */
function fileEvents(r: Rng, n = 1200): number[][] {
  const cols = CHANNELS.map(() => new Array<number>(n).fill(0));
  const fluor = (): number => {
    const band = r.u();
    if (band < 0.25) return -800 + 1600 * r.u();
    if (band < 0.95) return Math.exp(Math.log(100) + r.u() * Math.log(2000));
    return RANGE - 1;
  };
  for (let i = 0; i < n; i++) {
    cols[0][i] = i * 10;
    cols[1][i] = 20000 + r.u() * 180000;
    cols[2][i] = 10000 + r.u() * 140000;
    cols[3][i] = fluor();
    cols[4][i] = fluor();
  }
  return cols;
}

function fileSample(r: Rng, name: string, extra: [number, number][] = []): Sample {
  const cols = fileEvents(r);
  for (const [x, y] of extra) { cols[0].push(cols[0].length * 10); cols[1].push(50000); cols[2].push(50000); cols[3].push(x); cols[4].push(y); }
  const bytes = writeFcs(cols, CHANNELS.map((c) => ({ name: c, desc: c.startsWith("FL") ? `M${c[2]}` : "", range: RANGE })), { keywords: [["$CYT", "Synthetic cytometer"], ["$FIL", name]] });
  return openFcs(bytes, name);
}

/** A generated ellipse in the gate's own space, placed in the part of the axes the data covers. */
function generatedEllipse(r: Rng, s: Sample, fields: object, fl1: string, fl2: string): EllipseGate {
  const ref = fields as EllipseGate;
  const toGate = (ch: string, raw: number) => s.rawToGate(ref, ch, raw);
  const lo = toGate(fl1, 50), hi = toGate(fl1, 150000);
  const span = hi - lo;
  const { cov, d2 } = randomShape(r, span);
  const mean: [number, number] = [lo + r.range(0.15, 0.85) * span, toGate(fl2, 50) + r.range(0.15, 0.85) * (toGate(fl2, 150000) - toGate(fl2, 50))];
  return { gate_id: "g_e", name: "E1", color: "#377eb8", label_offset: null, x_channel: fl1, y_channel: fl2, gate_type: "ellipse", mean, covariance: cov, distance_square: d2, ...fields };
}

/** Raw events on rings 2 % inside and outside the ellipse's boundary, in its own space. */
function ringEvents(s: Sample, g: EllipseGate): [number, number][] {
  const out: [number, number][] = [];
  for (const f of [0.98, 1.02]) for (const [x, y] of ellipseBoundary(g, 48)) {
    const gx = g.mean[0] + (x - g.mean[0]) * f, gy = g.mean[1] + (y - g.mean[1]) * f;
    const rx = s.gateToRaw(g, g.x_channel, gx), ry = s.gateToRaw(g, g.y_channel, gy);
    if (Number.isFinite(rx) && Number.isFinite(ry) && Math.abs(rx) < 1e7 && Math.abs(ry) < 1e7) out.push([rx, ry]);
  }
  return out;
}

function treeOf(g: EllipseGate): GatingTree {
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const p = newPopulation("P_E1", [newGateRef(g.gate_id, true)], root.population_id, "and");
  populations[p.population_id] = p;
  populations = linkChildToParent(populations, p.population_id, root.population_id);
  return { gates: { [g.gate_id]: g }, gate_order: [g.gate_id], populations, root_population_id: root.population_id };
}

/** The events of the tree's one population on a sample, as the app counts them. */
function held(sample: Sample, tree: GatingTree): number[] {
  const masks = recomputeOwnTreeGating(sample, tree).masks;
  const id = Object.values(tree.populations).find((p) => p.name === "P_E1")?.population_id;
  const m = id ? masks[id] : undefined;
  const out: number[] = [];
  if (m) for (let i = 0; i < m.length; i++) if (m[i]) out.push(i);
  return out;
}

interface Trip { seed: number; axis: Axis; format: Format; before: number[]; after: number[] | null; said: string[] }

/** One generated ellipse written by a format's writer and read back onto a fresh copy of its file. */
function roundTrip(seed: number, axis: Axis, format: Format): Trip {
  const r = rng(seed);
  const probe = fileSample(rng(seed), "D1.fcs");
  const fl1 = keyOfPnn(probe, "FL1-A"), fl2 = keyOfPnn(probe, "FL2-A");
  const fields = axis === "linear" ? { space: "raw" as const } : { space: "display" as const, transforms: { [fl1]: SPECS[axis], [fl2]: SPECS[axis] } };
  // flog has no value at or below zero: keep a flog ellipse above it.
  const g0 = generatedEllipse(r, probe, fields, fl1, fl2);
  const g: EllipseGate = axis === "flog" ? { ...g0, mean: [Math.max(g0.mean[0], transformFromSpec(SPECS.flog).forward(3000)), Math.max(g0.mean[1], transformFromSpec(SPECS.flog).forward(3000))] } : g0;
  const extra = ringEvents(probe, g);
  const s = fileSample(rng(seed), "D1.fcs", extra);
  const tree = treeOf(g);
  const before = held(s, tree);
  const said: string[] = [];
  let text: string;
  try {
    if (format === "flowjo10") {
      const out = exportFlowJoWorkspace({ samples: [{ sample: s, fileName: "D1.fcs", ...tree }], groups: [{ name: "treated", fileNames: ["D1.fcs"] }], now: new Date(0) });
      said.push(...out.warnings);
      text = out.xml;
    } else if (format === "flowjo11") {
      let n = 0;
      const out = exportFlowJo11Workbench({ samples: [{ sample: s, fileName: "D1.fcs", ...tree }], fcsFolder: "/data", name: "roundtrip", uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` });
      said.push(...out.warnings);
      text = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(out.bytes));
    } else {
      const warnings: string[] = [];
      text = exportGatingML({ ...tree, sample: s, format: format === "gatingml" ? "standard" : "cytobank", timestamp: "2026-12-20T00:00:00", warnings });
      said.push(...warnings);
    }
    const fresh = fileSample(rng(seed), "D1.fcs", extra);
    const back = importGatingOnto(fresh, "D1.fcs", text, "roundtrip");
    said.push(...back.refusals.map((x) => x.message), ...back.notes);
    return { seed, axis, format, before, after: held(back.sample, back.tree), said };
  } catch (e) {
    said.push(`refused: ${e instanceof Error ? e.message : String(e)}`);
    return { seed, axis, format, before, after: null, said };
  }
}

/**
 * Whether a difference is said: a note or refusal names the gate or its population, or the writer
 * says it wrote an ellipse as its boundary polygon (FlowJo 10 and 11 on an axis that bends it;
 * within 0.2 % of the gate's extent). That note counts the gates and does not name them.
 */
const named = (t: Trip) => t.said.some((m) => m.includes("E1") || /ellipse gate\(s\) were written as their boundary polygon/.test(m));

function describeTrip(t: Trip): string {
  if (!t.after) return `seed=${t.seed} ${t.format} / ${t.axis}: refused (${t.said.join(" / ").slice(0, 200)})`;
  const a = new Set(t.after), b = new Set(t.before);
  const lost = t.before.filter((i) => !a.has(i)).length, gained = t.after.filter((i) => !b.has(i)).length;
  return `seed=${t.seed} ${t.format} / ${t.axis}: ${t.before.length} -> ${t.after.length} events (${lost} lost, ${gained} gained)${named(t) ? " (said)" : " (unsaid)"}`;
}

const sameEvents = (t: Trip) => t.after !== null && t.after.join() === t.before.join();

describe("a generated ellipse written and read back by GateLab holds the same events, or the writer says why", () => {
  // The axes on which the interchange round trip's fixed ellipse passes for each format (expected.ts).
  const exact: Record<Format, Axis[]> = {
    gatingml: ["linear", "logicle", "arcsinh", "flog"],
    gatingmlCytobank: ["linear", "logicle", "arcsinh"],
    flowjo10: ["linear", "logicle", "arcsinh", "biex"],
    flowjo11: ["linear", "logicle", "arcsinh", "biex"],
  };
  for (const format of FORMATS) {
    it(`${format}: every generated ellipse on ${exact[format].join(", ")} holds the same events or is named in a note`, () => {
      const trips = exact[format].flatMap((axis) => seeds(12, 3000 + 100 * AXES.indexOf(axis)).map((seed) => roundTrip(seed, axis, format)));
      for (const t of trips) expect(t.before.length, `seed=${t.seed} ${t.axis}: the ellipse holds events`).toBeGreaterThan(0);
      const silent = trips.filter((t) => t.after !== null && !sameEvents(t) && !named(t)).map(describeTrip);
      expect(silent).toEqual([]);
    });
  }

  it("gatingml: an ellipse on linear, logicle or arcsinh axes (Gating-ML's own transforms) comes back holding exactly the same events", () => {
    const trips = (["linear", "logicle", "arcsinh"] as Axis[]).flatMap((axis) => seeds(12, 3000 + 100 * AXES.indexOf(axis)).map((seed) => roundTrip(seed, axis, "gatingml")));
    expect(trips.filter((t) => !sameEvents(t)).map(describeTrip)).toEqual([]);
  });
});
