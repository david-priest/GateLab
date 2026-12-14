// "Extend to edges" and "Close gaps" hand a rectangle back with its corners in the gate's own
// order, [xmin, ymin], [xmax, ymin], [xmax, ymax], [xmin, ymax], which App's keepOpenSides reads by
// index (second code review, REND-2). They were put together in pixel order, and with the screen's
// y running down that made the first corner [xmin, ymax]: a rectangle open at the top came back
// with the open side written onto its bottom, and held no event on the plot.
//
// The renderer's own patched functions run on d3-like linear scales with y inverted, as
// cytof_plot.js builds them. Synthetic flow file: FSC-A, CD3 (FITC-A), CD4 (PE-A).

import { describe, expect, it } from "vitest";
import cytofSrc from "../../vendor/GateLabR/inst/app/www/cytof_plot.js?raw";
import { patchCytofForGateLab } from "./loadPlots";
import { buildPlotGates, keepOpenSides } from "./gatePayload";
import { Sample } from "../engine/sample";
import { UNBOUNDED, isUnbounded, type Gate } from "../engine/models";
import type { FcsFile } from "../engine/fcs";
import { columnsForGate, getGateMask } from "../engine/gates";

function functionSource(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${name} not closed`);
}

const W = 400, H = 400;
type Scale = ((v: number) => number) & { invert: (p: number) => number };
function linear(domain: [number, number], range: [number, number]): Scale {
  const f = ((v: number) => range[0] + ((v - domain[0]) / (domain[1] - domain[0])) * (range[1] - range[0])) as Scale;
  f.invert = (p: number) => domain[0] + ((p - range[0]) / (range[1] - range[0])) * (domain[1] - domain[0]);
  return f;
}

type Edit = { gate_id: string; vertices: [number, number][] };
const patched = patchCytofForGateLab(cytofSrc);
const renderer = new Function("makeScales", `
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
`)((xr: [number, number], yr: [number, number]) => [linear(xr, [0, W]), linear(yr, [H, 0])]) as {
  extend(data: unknown, id: string): { changed: boolean; notified: Edit[] };
  close(data: unknown, ids?: string[]): { changed: boolean; notified: Edit[] };
};

const rect = (id: string, x: string, y: string, x0: number, y0: number, x1: number, y1: number) => ({
  gate_id: id, gate_type: "rectangle", x_channel: x, y_channel: y, vertices: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
});
const rounded = (vs: [number, number][]) => vs.map((v) => v.map((n) => Math.round(n * 1000) / 1000));

describe("Extend to edges and Close gaps: a rectangle's corners in the gate's order", () => {
  it("Extend to edges hands the corners back as [xmin, ymin], [xmax, ymin], [xmax, ymax], [xmin, ymax]", () => {
    const data = { x_label: "A", y_label: "B", x_range: [0, 400], y_range: [0, 400], selected_gate_id: "g", gates: [rect("g", "A", "B", 100, 100, 200, 200)] };
    const out = renderer.extend(data, "g");
    expect(out.changed).toBe(true);
    // Nothing else on the plot: the box grows to the whole plot.
    expect(rounded(out.notified[0].vertices)).toEqual([[0, 0], [400, 0], [400, 400], [0, 400]]);
  });

  it("does the same for a gate drawn with its axes the other way round", () => {
    // The gate's own x is B, on the screen's y; its own y is A, on the screen's x.
    const data = { x_label: "A", y_label: "B", x_range: [0, 400], y_range: [0, 1000], selected_gate_id: "g", gates: [rect("g", "B", "A", 100, 100, 200, 200)] };
    const out = renderer.extend(data, "g");
    expect(out.changed).toBe(true);
    expect(rounded(out.notified[0].vertices)).toEqual([[0, 0], [1000, 0], [1000, 400], [0, 400]]);
  });

  it("reports no change for a rectangle that already fills the plot", () => {
    const data = { x_label: "A", y_label: "B", x_range: [0, 400], y_range: [0, 400], selected_gate_id: "g", gates: [rect("g", "A", "B", 0, 0, 400, 400)] };
    expect(renderer.extend(data, "g")).toEqual({ changed: false, notified: [] });
  });

  it("Close gaps hands each rectangle's corners back in the same order", () => {
    // g2 sits 10 to the right of g1; they meet halfway, at 105.
    const data = { x_label: "A", y_label: "B", x_range: [0, 400], y_range: [0, 400], selected_gate_id: null, gates: [rect("g1", "A", "B", 0, 0, 100, 100), rect("g2", "A", "B", 110, 0, 210, 100)] };
    const out = renderer.close(data);
    expect(out.changed).toBe(true);
    const byId = Object.fromEntries(out.notified.map((e) => [e.gate_id, rounded(e.vertices)]));
    expect(byId.g1).toEqual([[0, 0], [105, 0], [105, 100], [0, 100]]);
    expect(byId.g2).toEqual([[105, 0], [210, 0], [210, 100], [105, 100]]);
  });
});

describe("Extend to edges on an imported rectangle with no upper bound, through App's conversion", () => {
  const N = 200;
  function sample(): Sample {
    const fcs = {
      version: "FCS3.1", nEvents: N, instrument: "flow", keywords: {}, spillover: null,
      channels: [
        { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
        { index: 1, name: "FITC-A", marker: "CD3", bits: 32, range: 262144 },
        { index: 2, name: "PE-A", marker: "CD4", bits: 32, range: 262144 },
      ],
      columns: [
        Float32Array.from({ length: N }, (_, i) => 1000 + i),
        Float32Array.from({ length: N }, (_, i) => 50 * (i % 40)),
        Float32Array.from({ length: N }, (_, i) => 30 * i),
      ],
    } as unknown as FcsFile;
    return new Sample(fcs);
  }

  it("stays open upward and keeps every event it held", () => {
    const s = sample();
    const x = s.channels[1].key;
    const y = s.channels[2].key;
    // CD4_positive: CD3 200 to 1,500, CD4 from 1,200 up with no bound.
    const gate = {
      gate_id: "g", name: "CD4_positive", gate_type: "rectangle", x_channel: x, y_channel: y, space: "raw",
      vertices: [[200, 1200], [1500, 1200], [1500, UNBOUNDED], [200, UNBOUNDED]], color: "#000", label_offset: null,
    } as unknown as Gate;
    const xr = s.displayRange(1) as [number, number];
    const yr = s.displayRange(2) as [number, number];
    const gates = buildPlotGates(s, { g: gate }, ["g"], {}, x, y, null, [xr, yr]);
    const out = renderer.extend({ x_label: x, y_label: y, x_range: xr, y_range: yr, selected_gate_id: "g", gates }, "g");
    expect(out.changed).toBe(true);
    // App.tsx onGateEdit: display to the gate's space per vertex, then keepOpenSides.
    const verts = keepOpenSides(s, gate, out.notified[0].vertices.map(([vx, vy]) => [s.displayToGate(gate, x, vx), s.displayToGate(gate, y, vy)] as [number, number]));
    const ys = verts.map((v) => v[1]);
    expect(isUnbounded(Math.max(...ys))).toBe(true);
    expect(Math.min(...ys)).toBeLessThanOrEqual(1200);

    // Counted from the raw values: CD3 = 50 (i mod 40) within 200 to 1,500, CD4 = 30 i at least 1,200.
    let expected = 0;
    for (let i = 0; i < N; i++) if (50 * (i % 40) >= 200 && 50 * (i % 40) <= 1500 && 30 * i >= 1200) expected++;
    const data = s.gateAssayData();
    const before = getGateMask(gate, columnsForGate(data, gate));
    const edited = { ...gate, vertices: verts } as Gate;
    const after = getGateMask(edited, columnsForGate(data, edited));
    let held = 0, lost = 0;
    for (let i = 0; i < N; i++) { if (before[i]) held++; if (before[i] && !after[i]) lost++; }
    expect(held).toBe(expected);
    expect(lost).toBe(0);
  });
});
