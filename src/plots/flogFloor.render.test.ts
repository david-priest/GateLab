// @vitest-environment jsdom
// A gate on Gating-ML 2.0's standard flog, as the renderer draws it (loadPlots.ts patchFlogFloor):
// the payload's flog_floor (the display place of raw 0) clips a polygon's or rectangle's paths and
// not its vertex handles, and stops a straight quadrant's lines, drawing the box they span dashed.
// The patched cytof renderer is run in jsdom with a canvas context that draws nothing, and the
// SVG is read. Synthetic gates on channels A and B, both ranges 0 to 100; the plot's pixel scales
// are read off a selected reference polygon's vertex handles.

import { beforeAll, describe, expect, it, vi } from "vitest";
import cytofSrc from "../../vendor/GateLabR/inst/app/www/cytof_plot.js?raw";
import { loadPlots, patchCytofForGateLab, patchFlogFloor } from "./loadPlots";

type Api = ReturnType<typeof loadPlots>["CytofD3"];
let api: Api;

const b64 = (values: number[]) => btoa(String.fromCharCode(...new Uint8Array(Float32Array.from(values).buffer)));
const gate = (id: string, type: string, extra: Record<string, unknown>) => ({
  gate_id: id, name: id, gate_type: type, x_channel: "A", y_channel: "B", color: "#e41a1c", ...extra,
});
function render(gates: unknown[], selected: string | null = null, xLabel = "A", yLabel = "B") {
  return api.render({
    x_b64: b64([10, 50, 90]), y_b64: b64([10, 50, 90]), n_events: 3,
    x_label: xLabel, y_label: yLabel, x_range: [0, 100], y_range: [0, 100], channels: ["A", "B"],
    display_mode: "dots", point_alpha: 1, point_size: 1, selected_gate_id: selected, gates,
  }, "navigate");
}
const svg = () => document.querySelector("#cytof-plot-container svg")!;
/** The clip rect a gate's paths use: [x, y, width, height]. */
function clipOf(el: Element): number[] {
  const id = /url\(#(.+)\)/.exec(el.getAttribute("clip-path") ?? "")?.[1];
  const rect = id ? svg().querySelector(`clipPath#${id} rect`) : null;
  if (!rect) throw new Error("no clip");
  return ["x", "y", "width", "height"].map((a) => Number(rect.getAttribute(a)));
}

/** The plot's pixel scales, data -> px, for both axes (both ranges are 0 to 100). */
let zx: (v: number) => number;
let zy: (v: number) => number;

beforeAll(() => {
  const noop = new Proxy({}, { get: (_t, key) => (key === "getImageData" || key === "createImageData" ? () => ({ data: new Uint8ClampedArray(4) }) : key === "measureText" ? () => ({ width: 10 }) : () => undefined) });
  HTMLCanvasElement.prototype.getContext = (() => noop) as never;
  const proto = SVGElement.prototype as unknown as Record<string, unknown>;
  proto.getBBox = () => ({ x: 0, y: 0, width: 20, height: 10 });
  proto.getComputedTextLength = () => 20;
  const container = document.createElement("div");
  container.id = "cytof-plot-container";
  Object.defineProperty(container, "clientWidth", { value: 400 });
  Object.defineProperty(container, "clientHeight", { value: 400 });
  document.body.appendChild(container);
  api = loadPlots().CytofD3;
  // A selected polygon's handles sit at its vertices: (20, 20), (60, 20), (60, 60).
  render([gate("ref", "polygon", { vertices: [[20, 20], [60, 20], [60, 60]] })], "ref");
  const h = [...svg().querySelectorAll("circle.vh")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]);
  const lin = (p20: number, p60: number) => (v: number) => p20 + ((v - 20) * (p60 - p20)) / 40;
  zx = lin(h[0][0], h[1][0]);
  zy = lin(h[1][1], h[2][1]);
});

describe("a gate on a standard flog axis in the renderer", () => {
  it("patches every site with no warning, once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = patchCytofForGateLab(cytofSrc);
    expect(warn.mock.calls.filter((c) => /flog/i.test(String(c[0])))).toEqual([]);
    warn.mockRestore();
    expect(out).toContain("_flogQuadrantBox(gg, gate, vline, hline");
    expect(out).toContain("gg.attr('data-flog-clip', _flc)");
    expect(patchFlogFloor(out)).toBe(out);
  });

  it("clips a polygon's paths at the floor and leaves its vertex handles alone", () => {
    expect(render([gate("p", "polygon", { vertices: [[30, 30], [80, -50], [80, 80], [30, 80]], flog_floor: [20, 25] })], "p")).toBe(true);
    const gg = svg().querySelector(".saved-gate[data-flog-clip]")!;
    const outline = gg.querySelector(".gate-outline")!;
    // The half-planes right of x 20 and above y 25 (pixel y grows downward).
    const [x, y, w, h] = clipOf(outline);
    expect(x).toBeCloseTo(zx(20), 6);
    expect(y + h).toBeCloseTo(zy(25), 6);
    expect(y).toBeLessThan(0);
    expect(x + w).toBeGreaterThan(zx(100));
    for (const cls of [".gate-hit", ".gate-fill"]) expect(gg.querySelector(cls)!.getAttribute("clip-path")).toBe(outline.getAttribute("clip-path"));
    const handles = [...gg.querySelectorAll("circle.vh")];
    expect(handles.length).toBe(4);
    for (const c of handles) expect(c.getAttribute("clip-path")).toBeNull();
  });

  it("clips a rectangle's paths too, within the plot clip an open side already has, and strokes its side on the floor", () => {
    render([gate("r", "rectangle", { vertices: [[-1e6, 30], [70, 30], [70, 80], [-1e6, 80]], unbounded: { x: [true, false], y: [false, false] }, flog_floor: [20, null] })]);
    const gg = svg().querySelector(".saved-gate[data-flog-clip]")!;
    expect(gg.getAttribute("clip-path")).toBe("url(#cytof-clip)");
    expect(clipOf(gg.querySelector(".gate-outline")!)[0]).toBeCloseTo(zx(20), 6);
    const sides = [...gg.querySelectorAll("line.gate-flog-side")];
    expect(sides.length).toBe(1);
    const at = (a: string) => Number(sides[0].getAttribute(a));
    expect([at("x1"), at("x2")].map((v) => v - zx(20)).every((d) => Math.abs(d) < 1e-6)).toBe(true);
    expect(Math.min(at("y1"), at("y2"))).toBeCloseTo(zy(80), 6);
    expect(Math.max(at("y1"), at("y2"))).toBeCloseTo(zy(30), 6);
    expect(sides[0].getAttribute("stroke")).toBe(gg.querySelector(".gate-outline")!.getAttribute("stroke"));
    // A polygon gets no such side; its outline is cut in the payload.
    render([gate("p", "polygon", { vertices: [[30, 30], [80, -50], [80, 80]], flog_floor: [20, 25] })]);
    expect(svg().querySelectorAll("line.gate-flog-side").length).toBe(0);
  });

  it("leaves a gate with no floor unclipped", () => {
    render([gate("p", "polygon", { vertices: [[30, 30], [80, 30], [80, 80]] })]);
    expect(svg().querySelector(".gate-outline")!.getAttribute("clip-path")).toBeNull();
    expect(svg().querySelectorAll("clipPath.flog-floor-clip").length).toBe(0);
  });

  it("stops a straight quadrant's lines at the floor and draws the box they span", () => {
    render([gate("q", "quadrant", { center: [50, 50], flog_floor: [20, 25] })]);
    const q = svg().querySelector(".quadrant-gate")!;
    expect(Number(q.querySelector(".q-vline")!.getAttribute("y2"))).toBeCloseTo(zy(25), 6);
    expect(Number(q.querySelector(".q-hline")!.getAttribute("x1"))).toBeCloseTo(zx(20), 6);
    const box = q.querySelector("rect.q-spider-box.q-flog-box")!;
    expect(box).not.toBeNull();
    // Lower-left corner at the floor; top and right edges past the frame, cut by the plot clip.
    expect(Number(box.getAttribute("x"))).toBeCloseTo(zx(20), 6);
    expect(Number(box.getAttribute("y")) + Number(box.getAttribute("height"))).toBeCloseTo(zy(25), 6);
    expect(Number(box.getAttribute("y"))).toBeLessThan(zy(100));
    expect(Number(box.getAttribute("x")) + Number(box.getAttribute("width"))).toBeGreaterThan(zx(100));
    expect(box.getAttribute("clip-path")).toBe("url(#cytof-clip)");
    expect(box.getAttribute("stroke-dasharray")).toBe("4,3");
  });

  it("puts a flipped quadrant's floors on the other axes, and draws no box without a floor", () => {
    // Drawn on B x A: the gate's x floor (A 20) is on the plot's y axis, and it has none on B.
    render([gate("q", "quadrant", { center: [50, 50], flog_floor: [20, null] })], null, "B", "A");
    const q = svg().querySelector(".quadrant-gate")!;
    expect(Number(q.querySelector(".q-vline")!.getAttribute("y2"))).toBeCloseTo(zy(20), 6);
    expect(Number(q.querySelector(".q-hline")!.getAttribute("x1"))).toBe(0);
    render([gate("q", "quadrant", { center: [50, 50] })]);
    expect(svg().querySelector(".q-flog-box")).toBeNull();
    expect(Number(svg().querySelector(".q-vline")!.getAttribute("y2"))).toBeCloseTo(zy(0), 6);
  });
});
