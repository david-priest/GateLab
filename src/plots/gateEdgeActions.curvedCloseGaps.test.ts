// "Close gaps" between two raw-space polygons on logicle axes (second code review, REND-4). Their
// facing edges are laid on one line on the screen, but each edge is straight in raw values, so on
// the plot each bends between its own two ends; with the ends at different places along the line
// the two gates bent apart, leaving events in neither gate and in both. A gate drawn curved now
// takes the other gate's ends on the line as vertices, and both hold the same edge along it.
//
// Chain: buildPlotGates, the patched renderer's _closeGateGaps on d3-like scales (y inverted),
// App's conversion back to raw (displayToGate per vertex), then the polygon masks. Synthetic flow
// file: CD3 (FITC-A), CD4 (PE-A); gates CD4_low and CD4_positive.

import { describe, expect, it } from "vitest";
import cytofSrc from "../../vendor/GateLabR/inst/app/www/cytof_plot.js?raw";
import { patchCytofForGateLab } from "./loadPlots";
import { buildPlotGates } from "./gatePayload";
import { Sample } from "../engine/sample";
import type { Gate } from "../engine/models";
import type { FcsFile } from "../engine/fcs";
import { gateMaskPolygon } from "../engine/gates";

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
const renderer = new Function("makeScales", `
  var _plotData = null, _xBase = true, notified = [];
  var _sx = null, _sy = null;
  var _zx = function () { return _sx; }, _zy = function () { return _sy; };
  function _notifyGateEdit(g) { notified.push({ gate_id: g.gate_id, vertices: g.vertices.map(function (v) { return [v[0], v[1]]; }) }); }
  function _drawGates() {}
  ${functionSource(patchCytofForGateLab(cytofSrc), "_closeGateGaps")}
  return { close: function (data) { _plotData = data; notified = []; var s = makeScales(data.x_range, data.y_range); _sx = s[0]; _sy = s[1]; return { changed: _closeGateGaps(), notified: notified }; } };
`)((xr: [number, number], yr: [number, number]) => [linear(xr, [0, W]), linear(yr, [H, 0])]) as {
  close(data: unknown): { changed: boolean; notified: Edit[] };
};

const N = 2000;
function sample(): Sample {
  // A negative cloud around zero with a spread below it, and a bright tail.
  const col = (k: number) => Float32Array.from({ length: N }, (_, i) => (i % 3 === 0 ? -400 + ((i * 37 + k) % 800) : 20 * ((i * (13 + k)) % 2000)));
  const fcs = {
    version: "FCS3.1", nEvents: N, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "FITC-A", marker: "CD3", bits: 32, range: 262144 },
      { index: 1, name: "PE-A", marker: "CD4", bits: 32, range: 262144 },
    ],
    columns: [col(1), col(5)],
  } as unknown as FcsFile;
  return new Sample(fcs);
}

describe("Close gaps between two raw-space polygons drawn curved", () => {
  it("leaves no event between the gates and none in both along the closed edge", () => {
    const s = sample();
    const x = s.channels[0].key, y = s.channels[1].key;
    const xr = s.displayRange(0) as [number, number];
    const yr = s.displayRange(1) as [number, number];
    const D = (fx: number, fy: number): [number, number] => [xr[0] + fx * (xr[1] - xr[0]), yr[0] + fy * (yr[1] - yr[0])];
    const raw = { space: "raw" } as unknown as Gate;
    const toRaw = ([dx, dy]: [number, number]): [number, number] => [s.displayToGate(raw, x, dx), s.displayToGate(raw, y, dy)];
    // Drawn in display fractions and stored raw; the facing edges slope up and right, 4% apart.
    const gate = (id: string, name: string, vertices: [number, number][]) =>
      ({ gate_id: id, name, gate_type: "polygon", x_channel: x, y_channel: y, space: "raw", vertices, color: "#000", label_offset: null }) as unknown as Gate;
    const gates = {
      A: gate("A", "CD4_low", [D(0.05, 0.15), D(0.25, 0.15), D(0.65, 0.75), D(0.05, 0.75)].map(toRaw)),
      B: gate("B", "CD4_positive", [D(0.33, 0.12), D(0.95, 0.12), D(0.95, 0.9), D(0.8, 0.9)].map(toRaw)),
    };
    const plotGates = buildPlotGates(s, gates, ["A", "B"], {}, x, y, null, [xr, yr]);
    expect(plotGates.every((g) => g.outline), "both gates are drawn curved").toBe(true);
    const out = renderer.close({ x_label: x, y_label: y, x_range: xr, y_range: yr, selected_gate_id: null, gates: plotGates });
    expect(out.changed).toBe(true);
    const shown = Object.fromEntries(out.notified.map((e) => [e.gate_id, e.vertices]));
    const stored = Object.fromEntries(out.notified.map((e) => [e.gate_id, e.vertices.map(toRaw)]));
    expect(Object.keys(stored).sort()).toEqual(["A", "B"]);

    // The stretch both edges cover on the shared line: from B's lower-left corner to A's
    // upper-right one, the two ends of the overlap whatever else the gates hold.
    const p = shown.B.reduce((m, v) => (v[0] < m[0] ? v : m));
    const q = shown.A.reduce((m, v) => (v[0] > m[0] ? v : m));
    const nx = -(q[1] - p[1]), ny = q[0] - p[0], len = Math.hypot(nx, ny);
    const sx = xr[1] - xr[0], sy = yr[1] - yr[0];
    const xs: number[] = [], ys: number[] = [];
    // Events on a fine grid within 2% of the plot either side of the line.
    for (let t = 0.02; t <= 0.98; t += 0.004) {
      for (let k = -0.02; k <= 0.02001; k += 0.001) {
        const [rx, ry] = toRaw([p[0] + (q[0] - p[0]) * t + (nx / len) * k * sx, p[1] + (q[1] - p[1]) * t + (ny / len) * k * sy]);
        xs.push(rx); ys.push(ry);
      }
    }
    const inA = gateMaskPolygon(xs, ys, stored.A);
    const inB = gateMaskPolygon(xs, ys, stored.B);
    let neither = 0, both = 0;
    for (let i = 0; i < xs.length; i++) {
      if (!inA[i] && !inB[i]) neither++;
      if (inA[i] && inB[i]) both++;
    }
    expect({ neither, both }, `of ${xs.length} events straddling the closed edge`).toEqual({ neither: 0, both: 0 });
  });
});
