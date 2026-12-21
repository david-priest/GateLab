// @vitest-environment jsdom
// B1: the app mounted over the REAL gating-plot renderer, driven by pointer events.
//
// Nearly every App test mocks GatingPlot or loadPlots, so none checks the payload App builds
// against what cytof_plot.js expects, the GateLab patches in loadPlots.ts acting together, or the
// path from a D3 event through the plot bus to the store (the gate "snap-back" class). Here the
// patched renderer is evaluated in jsdom exactly as the app evaluates it (loadPlots), gates are
// drawn and dragged with mouse events on its SVG, and after every step two things are asserted
// for every gate:
//
//   committed: the store holds the geometry the renderer last reported for the gate
//              (new_gate, gate_edit, ellipse_edit, gate_quadrant_move on the bus);
//   drawn:     the SVG the renderer shows for the gate is the stored geometry.
//
// Two synthetic FCS files, D1 and D2, are written with GateLab's own writer and read by the real
// reader. Scatter opens linear, so on FSC-A x SSC-A display units are raw units.
//
// What jsdom cannot run, and is therefore not covered: the density canvas (getContext returns a
// context that draws nothing, so the point cloud, contours and colour are not checked), text
// measurement (getBBox and getComputedTextLength return fixed sizes, so label placement is not
// checked), and layout (clientWidth and clientHeight are fixed at 800 and 600 and
// getBoundingClientRect is all zeros, so d3.pointer reads clientX and clientY as coordinates in
// the plot's inner group). Everything the gate layer does in SVG, the bus and the store run as in
// the browser.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFcs } from "./engine/fcsExport";
import type { CoreState } from "./store";
import { loadPlots } from "./plots/loadPlots";
import { PLOT_MOVE_SETTLE_MS } from "./plotMoveSettle";

/** The store as the reducer last left it: read through a pass-through wrapper of coreReducer. */
const latest = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("./store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store")>();
  return {
    ...actual,
    coreReducer: (state: Parameters<typeof actual.coreReducer>[0], action: Parameters<typeof actual.coreReducer>[1]) => {
      const next = actual.coreReducer(state, action);
      latest.state = next;
      return next;
    },
  };
});
import App from "./App";

type Vertex = [number, number];
type Payload = {
  gates: Array<Record<string, unknown> & { gate_id: string; gate_type: string; x_channel: string; y_channel: string; vertices?: Vertex[]; center?: Vertex }>;
  selected_gate_id: string | null;
  x_label: string;
  y_label: string;
  x_range: [number, number];
  y_range: [number, number];
};

let root: Root;
let host: HTMLDivElement;
const descriptors = {
  clientWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
  getContext: Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext"),
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // A canvas context that draws nothing (jsdom has no canvas).
  const noop = new Proxy({}, { get: (_t, key) => (key === "getImageData" || key === "createImageData" ? () => ({ data: new Uint8ClampedArray(4) }) : key === "measureText" ? () => ({ width: 1 }) : () => undefined) });
  HTMLCanvasElement.prototype.getContext = (() => noop) as never;
  const svg = SVGElement.prototype as unknown as Record<string, unknown>;
  svg.getBBox = () => ({ x: 0, y: 0, width: 20, height: 10 });
  svg.getComputedTextLength = () => 20;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const [key, d] of Object.entries(descriptors)) {
    const proto = key === "getContext" ? HTMLCanvasElement.prototype : HTMLElement.prototype;
    if (d) Object.defineProperty(proto, key, d);
  }
  vi.unstubAllGlobals();
});

const settle = async (n = 1) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
/** Past the quiet time after which a burst of moves is gated (plotMoveSettle.ts). */
const settleMoves = () => settle(Math.ceil(PLOT_MOVE_SETTLE_MS / 20) + 5);

/** A synthetic file: FSC-A and SSC-A spread over 1,000 to 200,500, two fluorescence channels. */
function fcsFile(name: string, offset: number): File {
  const n = 400;
  const cols = [0, 1, 2, 3].map((c) => Float32Array.from({ length: n }, (_, i) =>
    c < 2 ? 1000 + ((i * (c ? 37 : 53) + offset) % 400) * 500 : ((i * (c === 2 ? 71 : 29) + offset) % 400) * 25 - 500));
  const bytes = writeFcs(cols, [
    { name: "FSC-A", desc: "" }, { name: "SSC-A", desc: "" }, { name: "FL1-A", desc: "CD4" }, { name: "FL2-A", desc: "CD8" },
  ], { keywords: [["$FIL", name], ["$CYT", "Synthetic cytometer"]] });
  return new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/octet-stream" });
}

// ── The harness: the app, the renderer's calls, and what the bus reported ───────────────────────

interface Harness {
  /** Every render call: the payload and whether it painted (false: deferred during a drag). */
  renders: { payload: Payload; painted: boolean }[];
  /** Per gate, the geometry the renderer last reported for it. */
  committed: Map<string, Committed>;
}
type Committed =
  | { kind: "vertices"; vertices: Vertex[] }
  | { kind: "ellipse"; mean: Vertex; covariance: [[number, number], [number, number]] }
  | { kind: "quadrant"; center: Vertex };

const plot = () => host.querySelector("#cytof-plot-container")!;
const overlay = () => plot().querySelector(".cytof-overlay")!;
const store = () => latest.state as CoreState;
const button = (title: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("title") ?? "").startsWith(title));
const buttonText = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
function mouse(type: string, x: number, y: number, target: EventTarget = overlay()): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "mouseup" || type === "click" ? 0 : 1 });
  // d3.drag listens for the rest of a drag on event.view; jsdom refuses the test's window in the
  // constructor, so it is set on the event.
  Object.defineProperty(event, "view", { value: window });
  target.dispatchEvent(event);
}
function typeInto(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function mountTwoFiles(): Promise<Harness> {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: [fcsFile("D1.fcs", 0), fcsFile("D2.fcs", 7)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 100 && !plot()?.querySelector("svg .cytof-overlay"); i++) await settle();
  await settle(3);
  const { CytofD3, bus } = loadPlots();
  const h: Harness = { renders: [], committed: new Map() };
  const render = CytofD3.render.bind(CytofD3);
  vi.spyOn(CytofD3, "render").mockImplementation((payload: unknown, mode?: string) => {
    const painted = render(payload, mode);
    h.renders.push({ payload: payload as Payload, painted });
    return painted;
  });
  const offs = [
    bus.on("gate_edit", (v: unknown) => {
      // The renderer reports display units; the store keeps a raw gate in raw units.
      const e = v as { gate_id: string; vertices: Vertex[] };
      const ax = axesOf(lastPainted(h)!);
      h.committed.set(e.gate_id, { kind: "vertices", vertices: e.vertices.map(([x, y]) => [ax.x.inv(x), ax.y.inv(y)]) });
    }),
    bus.on("ellipse_edit", (v: unknown) => {
      const e = v as { gate_id: string; mean: Vertex; major: number; minor: number; angle: number };
      h.committed.set(e.gate_id, { kind: "ellipse", ...ellipseCovariance(e.mean, e.major, e.minor, e.angle) });
    }),
    bus.on("gate_quadrant_move", (v: unknown) => {
      const e = v as { gate_id: string; center: Vertex };
      h.committed.set(e.gate_id, { kind: "quadrant", center: [e.center[0], e.center[1]] });
    }),
  ];
  cleanups.push(() => offs.forEach((off) => off()));
  return h;
}
const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function ellipseCovariance(mean: Vertex, major: number, minor: number, angle: number) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const a = major * major, b = minor * minor;
  return { mean: [mean[0], mean[1]] as Vertex, covariance: [[a * c * c + b * s * s, (a - b) * c * s], [(a - b) * c * s, a * s * s + b * c * c]] as [[number, number], [number, number]] };
}

/** Back to All Events, whose plot draws every gate made on it. */
async function showAllEvents(): Promise<void> {
  act(() => [...host.querySelectorAll<HTMLElement>(".pop-row")].find((r) => r.textContent?.includes("All Events"))!.click());
  await settle(2);
}

/** Draw a gate with the tool, name it and create it; returns the new gate's id. */
async function draw(h: Harness, tool: string, gesture: () => void, name: string): Promise<string> {
  const before = new Set(Object.keys(store()?.gates ?? {}));
  let emitted: { gate_type: string; vertices: Vertex[] } | null = null;
  const off = loadPlots().bus.on("new_gate", (v: unknown) => { emitted = v as typeof emitted; });
  act(() => button(tool)!.click());
  await settle();
  act(gesture);
  await settle(2);
  off();
  expect(emitted, `${name}: the renderer reported a new gate`).not.toBeNull();
  const nameInput = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))?.querySelector("input");
  if (nameInput) {
    act(() => typeInto(nameInput, name));
    // "Also create a population from this gate", so the population switch below has one to show.
    const withPopulation = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Also create a population"))?.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(withPopulation, `${name}: the dialog offers a population`).toBeTruthy();
    if (!withPopulation!.checked) act(() => withPopulation!.click());
    act(() => buttonText("Create")!.click());
  } else {
    act(() => buttonText("Create 4 populations")!.click());
  }
  await settle(3);
  const id = Object.keys(store().gates).find((g) => !before.has(g));
  expect(id, `${name}: the store holds a new gate`).toBeTruthy();
  const e = emitted!;
  if (e.gate_type === "ellipse") {
    const [[x0, y0], [x1, y1]] = e.vertices;
    const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    h.committed.set(id!, { kind: "ellipse", mean: [(x0 + x1) / 2, (y0 + y1) / 2], covariance: [[rx * rx, 0], [0, ry * ry]] });
  } else if (e.gate_type === "quadrant") {
    h.committed.set(id!, { kind: "quadrant", center: [e.vertices[0][0], e.vertices[0][1]] });
  } else {
    h.committed.set(id!, { kind: "vertices", vertices: e.vertices.map(([x, y]) => [x, y]) });
  }
  act(() => button("Navigate")?.click());
  await showAllEvents();
  return id!;
}

// ── Reading what is drawn ────────────────────────────────────────────────────────────────────

interface Axis { name: string; f: (raw: number) => number; inv: (display: number) => number }
/** The display transform of each axis, from the payload's bindings ("[...,[\"asinh\",150]]"). */
function axesOf(p: Payload): { x: Axis; y: Axis } {
  const one = (binding: unknown): Axis => {
    const spec = (JSON.parse(String(binding)) as unknown[]).at(-1) as [string, number?];
    if (spec[0] === "identity") return { name: "identity", f: (v) => v, inv: (v) => v };
    if (spec[0] === "asinh") { const c = Number(spec[1]); return { name: `asinh(${c})`, f: (v) => Math.asinh(v / c), inv: (v) => c * Math.sinh(v) }; }
    throw new Error(`the test reads identity and arcsinh axes only, not ${JSON.stringify(spec)}`);
  };
  const raw = p as unknown as Record<string, unknown>;
  return { x: one(raw.x_binding), y: one(raw.y_binding) };
}

const lastPainted = (h: Harness) => [...h.renders].reverse().find((r) => r.painted)?.payload;

/** The plot's inner size, from the overlay the renderer sizes. */
function plotSize(): { W: number; H: number } {
  return { W: Number(overlay().getAttribute("width")), H: Number(overlay().getAttribute("height")) };
}

/** Pixel to display units on a linear axis, from the payload's ranges. */
function toDisplay(p: Payload, [px, py]: Vertex): Vertex {
  const { W, H } = plotSize();
  return [p.x_range[0] + (px / W) * (p.x_range[1] - p.x_range[0]), p.y_range[1] - (py / H) * (p.y_range[1] - p.y_range[0])];
}

function pathPoints(d: string): Vertex[] {
  return [...d.matchAll(/[ML]\s*(-?[\d.e+-]+)[ ,](-?[\d.e+-]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

/**
 * Each gate the renderer drew, by id: the renderer draws the payload's gates on these axes in
 * payload order with the selected gate last (cytof_plot.js _drawGates), one `.saved-gate` group
 * each, a quadrant as `.saved-gate.quadrant-gate`. The groups carry no id, so they are matched
 * to the payload by that order.
 */
function drawnGates(p: Payload): Map<string, { kind: "path"; points: Vertex[] } | { kind: "quadrant"; center: Vertex }> {
  const onAxes = p.gates.filter((g) => (g.x_channel === p.x_label && g.y_channel === p.y_label) || (g.x_channel === p.y_label && g.y_channel === p.x_label));
  const ordered = p.selected_gate_id ? [...onAxes.filter((g) => g.gate_id !== p.selected_gate_id), ...onAxes.filter((g) => g.gate_id === p.selected_gate_id)] : onAxes;
  const groups = [...plot().querySelectorAll<SVGGElement>(".gate-layer > .saved-gate")];
  expect(groups.length, "one drawn group per gate on these axes").toBe(ordered.length);
  const out = new Map<string, { kind: "path"; points: Vertex[] } | { kind: "quadrant"; center: Vertex }>();
  ordered.forEach((g, i) => {
    const el = groups[i];
    if (el.classList.contains("quadrant-gate")) {
      const v = el.querySelector(".q-vline")!, hl = el.querySelector(".q-hline")!;
      out.set(g.gate_id, { kind: "quadrant", center: toDisplay(p, [Number(v.getAttribute("x1")), Number(hl.getAttribute("y1"))]) });
    } else {
      out.set(g.gate_id, { kind: "path", points: pathPoints(el.querySelector(".gate-outline")!.getAttribute("d")!).map((px) => toDisplay(p, px)) });
    }
  });
  return out;
}

/** A tenth of a pixel in display units on each axis. */
function tolerance(p: Payload): Vertex {
  const { W, H } = plotSize();
  return [0.1 * (p.x_range[1] - p.x_range[0]) / W, 0.1 * (p.y_range[1] - p.y_range[0]) / H];
}

function near(a: readonly Vertex[], b: readonly Vertex[], tol: Vertex): boolean {
  return a.length === b.length && a.every((v, i) => Math.abs(v[0] - b[i][0]) <= tol[0] && Math.abs(v[1] - b[i][1]) <= tol[1]);
}

/** Equal, or within a part in 10^12 when a transform stood between them. */
function sameNumber(a: number, b: number): boolean {
  return a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
}

/** After a step: every gate's stored geometry is what was committed, and what is drawn is what is stored. */
function expectCommittedAndDrawn(h: Harness, step: string): void {
  const p = lastPainted(h);
  expect(p, `${step}: a payload was painted`).toBeTruthy();
  const drawn = drawnGates(p!);
  const tol = tolerance(p!);
  const ax = axesOf(p!);
  const shown = (v: Vertex): Vertex => [ax.x.f(v[0]), ax.y.f(v[1])];
  for (const [id, committed] of h.committed) {
    const g = store().gates[id] as unknown as Record<string, unknown>;
    expect(g, `${step}: gate ${id} is in the store`).toBeTruthy();
    const name = String(g.name);
    const onPlot = drawn.get(id);
    expect(onPlot, `${step}: ${name} is drawn`).toBeTruthy();
    if (committed.kind === "vertices") {
      const stored = g.vertices as Vertex[];
      const same = stored.length === committed.vertices.length && stored.every((v, i) => sameNumber(v[0], committed.vertices[i][0]) && sameNumber(v[1], committed.vertices[i][1]));
      expect(same, `${step}: ${name} stored ${JSON.stringify(stored)} where the renderer committed ${JSON.stringify(committed.vertices)}`).toBe(true);
      const pts = (onPlot as { points: Vertex[] }).points;
      const want = stored.map(shown);
      // On a transformed axis a raw polygon's edges are curves and may be drawn with more points;
      // every stored vertex is then among them.
      const ok = pts.length === want.length ? near(pts, want, tol) : want.every((w) => pts.some((q) => near([q], [w], tol)));
      expect(ok, `${step}: ${name} drawn ${JSON.stringify(pts)} where stored ${JSON.stringify(want)} (display units)`).toBe(true);
    } else if (committed.kind === "ellipse") {
      expect(g.mean, `${step}: ${name} centre stored as committed`).toEqual(committed.mean);
      const cov = g.covariance as number[][];
      committed.covariance.flat().forEach((v, k) => expect(cov.flat()[k], `${step}: ${name} covariance stored as committed`).toBeCloseTo(v, 0));
      // Every drawn outline point lies on the stored ellipse: (p - m)' S^-1 (p - m) = distance_square,
      // in the ellipse's own space (identity on both axes here, so raw units).
      expect(g.transforms, `${step}: ${name} is drawn in identity space`).toEqual({ "FSC-A": { kind: "identity" }, "SSC-A": { kind: "identity" } });
      const [[a, b], [, d]] = cov;
      const det = a * d - b * b;
      const m = g.mean as Vertex;
      const r2 = Number(g.distance_square ?? 1);
      for (const [x, y] of (onPlot as { points: Vertex[] }).points.map(([x, y]) => [ax.x.inv(x), ax.y.inv(y)])) {
        const dx = x - m[0], dy = y - m[1];
        const q = (d * dx * dx - 2 * b * dx * dy + a * dy * dy) / det;
        expect(Math.abs(q - r2), `${step}: ${name} drawn point (${x}, ${y}) is off the stored ellipse (${q} for ${r2})`).toBeLessThan(0.01);
      }
    } else {
      expect(g.center, `${step}: ${name} stored as committed`).toEqual(committed.center);
      const c = (onPlot as { center: Vertex }).center;
      expect(near([c], [shown(committed.center)], tol), `${step}: ${name} drawn at ${JSON.stringify(c)} where stored ${JSON.stringify(shown(committed.center))} (display units)`).toBe(true);
    }
  }
}

// ── The test ───────────────────────────────────────────────────────────────────────────────

describe("the app over the real renderer: drawn, dragged and repainted gates stay as committed", () => {
  it("rectangle, polygon, ellipse and quadrant: drawn, a gate and a vertex dragged, repainted by a population switch, a transform change and a pooled view", async () => {
    const h = await mountTwoFiles();

    const rect = await draw(h, "Rectangle gate", () => { mouse("mousedown", 60, 60); mouse("mousemove", 160, 200, window); mouse("mouseup", 160, 200, window); }, "Box_A");
    expectCommittedAndDrawn(h, "rectangle drawn");

    const poly = await draw(h, "Polygon gate", () => {
      for (const [x, y] of [[300, 300], [400, 310], [380, 420], [310, 400]] as Vertex[]) { mouse("mousedown", x, y); mouse("mouseup", x, y); mouse("click", x, y); }
      mouse("mousedown", 301, 301);
    }, "Poly_B");
    expectCommittedAndDrawn(h, "polygon drawn");

    const ell = await draw(h, "Ellipse gate", () => { mouse("mousedown", 450, 150); mouse("mousemove", 500, 180, window); mouse("mouseup", 500, 180, window); }, "Ell_C");
    expectCommittedAndDrawn(h, "ellipse drawn");

    const quad = await draw(h, "Quadrant gate", () => { mouse("mousedown", 250, 470); }, "Quad_D");
    expectCommittedAndDrawn(h, "quadrant drawn");

    // Drag the rectangle by its body.
    const groupOf = (id: string) => {
      const p = lastPainted(h)!;
      const ids = [...drawnGates(p).keys()];
      return plot().querySelectorAll<SVGGElement>(".gate-layer > .saved-gate")[ids.indexOf(id)];
    };
    const beforeDrag = (h.committed.get(rect) as { vertices: Vertex[] }).vertices;
    const fill = groupOf(rect).querySelector(".gate-fill")!;
    act(() => { mouse("mousedown", 100, 120, fill); mouse("mousemove", 110, 125, window); mouse("mousemove", 130, 140, window); mouse("mouseup", 130, 140, window); });
    await settleMoves();
    expect((h.committed.get(rect) as { vertices: Vertex[] }).vertices, "the drag reported the rectangle moved").not.toEqual(beforeDrag);
    expectCommittedAndDrawn(h, "rectangle dragged");

    // A repaint arrives while a drag is held: the app's last payload, drawn again as any state
    // change would draw it. The renderer defers it; when the drag ends the gate must stay where
    // it was dropped, not where the deferred payload had it.
    const beforeHeld = (h.committed.get(rect) as { vertices: Vertex[] }).vertices;
    const [rx, ry] = pathPoints(groupOf(rect).querySelector(".gate-outline")!.getAttribute("d")!)[0];
    const heldFill = groupOf(rect).querySelector(".gate-fill")!;
    const painted = lastPainted(h)!;
    act(() => { mouse("mousedown", rx + 5, ry - 5, heldFill); mouse("mousemove", rx + 15, ry - 5, window); });
    let deferred = true;
    act(() => { deferred = !loadPlots().CytofD3.render(painted, "navigate"); });
    expect(deferred, "the renderer defers a payload that arrives during a drag").toBe(true);
    act(() => { mouse("mousemove", rx + 35, ry - 5, window); mouse("mouseup", rx + 35, ry - 5, window); });
    await settleMoves();
    expect((h.committed.get(rect) as { vertices: Vertex[] }).vertices, "the held drag moved the rectangle").not.toEqual(beforeHeld);
    expectCommittedAndDrawn(h, "rectangle dragged while a repaint was deferred");

    // Select the polygon and drag one of its vertices.
    act(() => { mouse("mousedown", 350, 350, groupOf(poly).querySelector(".gate-fill")!); mouse("mouseup", 350, 350, window); mouse("click", 350, 350, groupOf(poly).querySelector(".gate-fill")!); });
    await settle(3);
    const handle = groupOf(poly).querySelectorAll(".vh")[1];
    expect(handle, "the selected polygon shows vertex handles").toBeTruthy();
    const cx = Number(handle.getAttribute("cx")), cy = Number(handle.getAttribute("cy"));
    act(() => { mouse("mousedown", cx, cy, handle); mouse("mousemove", cx + 5, cy + 3, window); mouse("mousemove", cx + 20, cy + 10, window); mouse("mouseup", cx + 20, cy + 10, window); });
    await settleMoves();
    expectCommittedAndDrawn(h, "polygon vertex dragged");

    // Select the ellipse and pull its first axis handle outward.
    act(() => { const f = groupOf(ell).querySelector(".gate-fill")!; mouse("mousedown", 450, 150, f); mouse("mouseup", 450, 150, window); mouse("click", 450, 150, f); });
    await settle(3);
    const axisHandle = groupOf(ell).querySelector(".eh");
    expect(axisHandle, "the selected ellipse shows its axis handles").toBeTruthy();
    const ex = Number(axisHandle!.getAttribute("cx")), ey = Number(axisHandle!.getAttribute("cy"));
    const beforeEllipse = JSON.stringify(h.committed.get(ell));
    act(() => { mouse("mousedown", ex, ey, axisHandle!); mouse("mousemove", ex + 6, ey - 2, window); mouse("mousemove", ex + 18, ey - 6, window); mouse("mouseup", ex + 18, ey - 6, window); });
    await settleMoves();
    expect(JSON.stringify(h.committed.get(ell)), "the handle drag reported a new ellipse").not.toBe(beforeEllipse);
    expectCommittedAndDrawn(h, "ellipse axis handle dragged");

    // Select the quadrant by its crosshair and drag its centre.
    const quadGroup = () => groupOf(quad);
    const vline = quadGroup().querySelector(".q-vline")!;
    const qx = Number(vline.getAttribute("x1"));
    const hitLine = [...quadGroup().querySelectorAll("line")].find((l) => !l.classList.contains("q-vline") && !l.classList.contains("q-hline") && l.getAttribute("x1") === l.getAttribute("x2"))!;
    act(() => { mouse("click", qx, 30, hitLine); });
    await settle(3);
    const centre = quadGroup().querySelector(".vh");
    expect(centre, "the selected quadrant shows its centre handle").toBeTruthy();
    const qcx = Number(centre!.getAttribute("cx")), qcy = Number(centre!.getAttribute("cy"));
    const beforeQuad = JSON.stringify(h.committed.get(quad));
    act(() => { mouse("mousedown", qcx, qcy, centre!); mouse("mousemove", qcx + 4, qcy - 3, window); mouse("mousemove", qcx + 22, qcy - 17, window); mouse("mouseup", qcx + 22, qcy - 17, window); });
    await settleMoves();
    expect(JSON.stringify(h.committed.get(quad)), "the centre drag reported a new centre").not.toBe(beforeQuad);
    expectCommittedAndDrawn(h, "quadrant centre dragged");

    // Repaint by a population switch: into the rectangle's population and back.
    const boxPop = Object.values(store().populations).find((q) => q.name === "Box_A")!;
    for (let i = 0; i < 3 && !host.querySelector(`.pop-row[data-pop-id="${boxPop.population_id}"]`); i++) {
      const closed = host.querySelector<HTMLElement>('.pop-row .pop-row-disclosure[aria-expanded="false"]');
      if (closed) act(() => closed.click());
      await settle();
    }
    const boxRow = host.querySelector<HTMLElement>(`.pop-row[data-pop-id="${boxPop.population_id}"]`);
    expect(boxRow, "Box_A's row in the population tree").toBeTruthy();
    act(() => boxRow!.click());
    await settle(3);
    await showAllEvents();
    expectCommittedAndDrawn(h, "after a population switch");

    // Repaint by a pooled view of both files, and back to one.
    const pooled = host.querySelector<HTMLButtonElement>(".gl-pool-pooled");
    expect(pooled, "the Pooled toggle").toBeTruthy();
    act(() => pooled!.click());
    await settle(4);
    expect((lastPainted(h) as unknown as Record<string, unknown>).sample_contributor_count, "the plot pools both files").toBe(2);
    expectCommittedAndDrawn(h, "pooled view of D1 and D2");
    act(() => host.querySelector<HTMLButtonElement>(".gl-pool-single")!.click());
    await settle(4);
    expectCommittedAndDrawn(h, "back to one file");

    // Repaint by a transform change: FSC-A to arcsinh and back to linear. Gates live in raw space,
    // so the store must not move; on the way back the drawing must be where it was.
    const scale = host.querySelector<HTMLSelectElement>('select.gl-scatter-scale');
    expect(scale, "a scatter scale control").toBeTruthy();
    const setScale = async (value: string) => {
      act(() => { scale!.value = value; scale!.dispatchEvent(new Event("change", { bubbles: true })); });
      await settle(4);
    };
    const storedBefore = JSON.stringify(Object.fromEntries([...h.committed.keys()].map((id) => [id, store().gates[id]])));
    await setScale("arcsinh");
    expect(axesOf(lastPainted(h)!).x.name, "FSC-A is drawn on arcsinh").toBe("asinh(150)");
    expect(JSON.stringify(Object.fromEntries([...h.committed.keys()].map((id) => [id, store().gates[id]]))), "a transform change leaves every stored gate as it was").toBe(storedBefore);
    expectCommittedAndDrawn(h, "FSC-A on arcsinh");

    // Drag on the arcsinh axis: the renderer reports display units, the store keeps raw ones, and
    // the next payload carries them back to display units.
    const beforeAsinhDrag = (h.committed.get(rect) as { vertices: Vertex[] }).vertices;
    const fillAsinh = groupOf(rect).querySelector(".gate-fill")!;
    const [fx, fy] = pathPoints(groupOf(rect).querySelector(".gate-outline")!.getAttribute("d")!)[0];
    act(() => { mouse("mousedown", fx + 5, fy - 5, fillAsinh); mouse("mousemove", fx + 12, fy - 9, window); mouse("mousemove", fx + 25, fy - 15, window); mouse("mouseup", fx + 25, fy - 15, window); });
    await settleMoves();
    expect((h.committed.get(rect) as { vertices: Vertex[] }).vertices, "the drag on arcsinh moved the rectangle").not.toEqual(beforeAsinhDrag);
    expectCommittedAndDrawn(h, "rectangle dragged on arcsinh");

    act(() => { const f = groupOf(poly).querySelector(".gate-fill")!; const [qx, qy] = pathPoints(groupOf(poly).querySelector(".gate-outline")!.getAttribute("d")!)[0]; mouse("mousedown", qx + 3, qy + 3, f); mouse("mouseup", qx + 3, qy + 3, window); mouse("click", qx + 3, qy + 3, f); });
    await settle(3);
    const handleAsinh = groupOf(poly).querySelectorAll(".vh")[2];
    expect(handleAsinh, "the selected polygon shows vertex handles on arcsinh").toBeTruthy();
    const hx = Number(handleAsinh.getAttribute("cx")), hy = Number(handleAsinh.getAttribute("cy"));
    act(() => { mouse("mousedown", hx, hy, handleAsinh); mouse("mousemove", hx - 4, hy + 2, window); mouse("mousemove", hx - 15, hy + 8, window); mouse("mouseup", hx - 15, hy + 8, window); });
    await settleMoves();
    expectCommittedAndDrawn(h, "polygon vertex dragged on arcsinh");

    await setScale("linear");
    expect(axesOf(lastPainted(h)!).x.name, "FSC-A is drawn linear again").toBe("identity");
    expectCommittedAndDrawn(h, "after FSC-A back to linear");
  }, 60_000);
});
