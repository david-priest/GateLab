// @vitest-environment jsdom
// Gate moves made faster than the plot repaints: every one reaches the store, in order, and the
// renderer's latch on a dragged gate is let go only by a payload that holds the move.
//
// The app is mounted with the real GatingPlot over a stand-in renderer that, like cytof_plot.js,
// defers a render while a drag is active. Repaints wait for requestAnimationFrame, which the test
// runs by hand: that is the slow payload of a large file, whose rebuild the user's next drag beats.
// Before the fix the gate revision was part of the plot's interaction token, so the first move
// made the canvas "stale" until a repaint; a second drag that began before it deferred that
// repaint, and its move was refused, its latch cleared, and the gate snapped back to the first move.
// Synthetic FCS file D1, linear scatter: display coordinates are the raw values.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import { PLOT_MOVE_SETTLE_MS } from "./plotMoveSettle";

type Vertices = [number, number][];
interface PlotGate { gate_id: string; name: string; vertices: Vertices }

const engine = vi.hoisted(() => {
  type Gates = { gate_id: string; vertices: [number, number][] }[];
  const listeners: Record<string, ((value: unknown) => void)[]> = {};
  const state = {
    dragging: false,
    /** The renderer's latch: dropped geometry held over any payload until released. */
    pending: new Map<string, { seq: number; vertices: [number, number][] }>(),
    deferred: null as Record<string, unknown> | null,
    /** Every call, in order: each render (the payload's gates and the gates drawn) and each release. */
    calls: [] as ({ kind: "render"; painted: boolean; gates: Gates; drawn: Gates } | { kind: "clear"; gateId: string; seq?: number })[],
  };
  const copy = (gates: Gates): Gates => gates.map((g) => ({ gate_id: g.gate_id, vertices: g.vertices?.map(([x, y]) => [x, y] as [number, number]) }));
  const api = {
    // As cytof_plot.js: deferred while a drag is active, and latched geometry drawn over the payload.
    render: (payload: Record<string, unknown>): boolean => {
      const gates = copy((payload.gates as Gates | undefined) ?? []);
      const drawn = gates.map((g) => (state.pending.has(g.gate_id) ? { ...g, vertices: copy([{ gate_id: g.gate_id, vertices: state.pending.get(g.gate_id)!.vertices }])[0].vertices } : g));
      state.calls.push({ kind: "render", painted: !state.dragging, gates, drawn });
      if (state.dragging) { state.deferred = payload; return false; }
      const container = document.getElementById("cytof-plot-container");
      if (container && !container.querySelector("canvas")) {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 480;
        container.appendChild(canvas);
      }
      return true;
    },
    setMode: () => undefined,
    clear: () => { state.pending.clear(); state.deferred = null; },
    clearPendingEdit: (gateId: string, seq?: number) => {
      state.calls.push({ kind: "clear", gateId, seq });
      const latch = state.pending.get(gateId);
      if (latch && (seq == null || latch.seq <= seq)) state.pending.delete(gateId);
      api.flushDeferred();
    },
    flushDeferred: () => {
      if (state.dragging || !state.deferred) return;
      const next = state.deferred;
      state.deferred = null;
      api.render(next);
    },
    cancelPolygonDraft: () => false,
    undoPolygonVertex: () => false,
  };
  const bus = {
    on: (name: string, callback: (value: unknown) => void) => {
      (listeners[name] ||= []).push(callback);
      return () => { listeners[name] = (listeners[name] || []).filter((item) => item !== callback); };
    },
    emit: (name: string, value: unknown) => { for (const callback of listeners[name] || []) callback(value); },
  };
  /** A drag's end as cytof_plot.js ends it: latch, report, then draw any render it deferred. */
  const endDrag = (gateId: string, vertices: [number, number][], seq: number) => {
    state.dragging = false;
    state.pending.set(gateId, { seq, vertices });
    bus.emit("gate_edit", { gate_id: gateId, vertices, seq });
    api.flushDeferred();
  };
  return { state, api, bus, endDrag };
});

vi.mock("./plots/loadPlots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./plots/loadPlots")>();
  return {
    ...actual,
    loadPlots: () => ({ CytofD3: engine.api, bus: engine.bus }),
    loadPlotInstance: () => ({ CytofD3: engine.api, bus: engine.bus }),
  };
});

function syntheticFcs(): FcsFile {
  const values = Array.from({ length: 40 }, (_, i) => 10 + i * 5);
  return {
    version: "FCS3.1",
    nEvents: values.length,
    instrument: "flow",
    keywords: {},
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(values), Float32Array.from(values)],
    spillover: null,
  };
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs() };
});
// Every gating the app derives, with the tree it was derived from (the moves' test below).
const gatings = vi.hoisted(() => ({ calls: [] as { gates: Record<string, { vertices?: [number, number][] }>; inside: Record<string, number> }[] }));
vi.mock("./store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store")>();
  return {
    ...actual,
    recomputeGating: (...args: Parameters<typeof actual.recomputeGating>) => {
      const result = actual.recomputeGating(...args);
      const inside = Object.fromEntries(Object.entries(result.gateMasks).map(([id, mask]) => [id, mask.reduce((n, bit) => n + bit, 0)]));
      gatings.calls.push({ gates: args[1].gates as unknown as (typeof gatings.calls)[number]["gates"], inside });
      return result;
    },
  };
});
import App from "./App";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
let frames: FrameRequestCallback[] = [];
const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // Animation frames run only when the test says: the repaint after a move is as slow as it likes.
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames[id - 1] = () => undefined; });
  // jsdom lays nothing out; the plot paints only into an area with a width.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  engine.state.dragging = false;
  engine.state.pending.clear();
  engine.state.deferred = null;
  engine.state.calls = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
});

/** Runs the animation frames queued so far (and any they queue), as the browser's next frames. */
function runFrames(): void {
  for (let round = 0; round < 5 && frames.length; round++) {
    const queued = frames;
    frames = [];
    act(() => { for (const callback of queued) callback(performance.now()); });
  }
}
async function settle(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
/** Past the quiet time after which the moves' gating is derived (plotMoveSettle.ts). */
const settleMoves = () => settle(Math.ceil(PLOT_MOVE_SETTLE_MS / 20) + 5);
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")].find((b) => b.textContent?.trim() === label);
const lastPainted = () => [...engine.state.calls].reverse().find((c) => c.kind === "render" && c.painted) as Extract<(typeof engine.state.calls)[number], { kind: "render" }> | undefined;
const shift = (vertices: Vertices, dx: number, dy: number): Vertices => vertices.map(([x, y]) => [x + dx, y + dy]);

/** D1 loaded and a rectangle drawn on FSC-A x SSC-A, painted; returns the gate as drawn. */
async function drawnRectangle(): Promise<PlotGate> {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  const bytes = Uint8Array.from([1]);
  const file = new File([bytes], "D1.fcs", { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 100 && !host.querySelector("#cytof-plot-container"); i++) await settle();
  runFrames();
  act(() => engine.bus.emit("new_gate", { gate_type: "rectangle", vertices: [[40, 40], [120, 120]], x_channel: "FSC-A", y_channel: "SSC-A" }));
  await settle();
  const nameInput = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))!.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Box_A");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("Create")!.click());
  await settle();
  // All Events, so the plot draws the gate rather than the new population's branch.
  act(() => [...host.querySelectorAll<HTMLElement>(".pop-row")].find((r) => r.textContent?.includes("All Events"))!.click());
  await settle();
  runFrames();
  const gate = lastPainted()?.gates.find((g) => g.gate_id) as PlotGate | undefined;
  expect(gate, "the rectangle is painted").toBeTruthy();
  return gate!;
}

type Render = Extract<(typeof engine.state.calls)[number], { kind: "render" }>;
const renders = (from = 0) => engine.state.calls.slice(from).filter((c): c is Render => c.kind === "render");
const drawnIn = (render: Render | undefined, gateId: string) => render?.drawn.find((g) => g.gate_id === gateId)?.vertices;
const storedIn = (render: Render | undefined, gateId: string) => render?.gates.find((g) => g.gate_id === gateId)?.vertices;

describe("gate moves faster than the plot repaints", () => {
  it("keeps a second drag that ends before the first move is repainted, and never draws the gate back", async () => {
    const gate = await drawnRectangle();
    const first = shift(gate.vertices, 10, 0);
    const second = shift(first, 0, 10);
    engine.state.calls = [];

    // Drag 1 ends: the renderer latches the dropped geometry and reports it.
    act(() => engine.endDrag(gate.gate_id, first, 1));
    // The repaint holding move 1 has not run yet (slow payload) when drag 2 begins: the frame that
    // would paint it comes during drag 2, and the renderer defers it.
    engine.state.dragging = true;
    runFrames();
    // Drag 2 ends.
    const afterSecond = engine.state.calls.length;
    act(() => engine.endDrag(gate.gate_id, second, 2));
    await settleMoves();
    runFrames();

    // Both moves reached the store, in order: the last payload holds the second.
    const painted = renders().filter((r) => r.painted);
    expect(storedIn(painted.at(-1), gate.gate_id)).toEqual(second);
    // From the second drag's end on, the gate is never drawn anywhere but where it was dropped.
    const drawnAfter = renders(afterSecond).filter((r) => r.painted).map((r) => drawnIn(r, gate.gate_id));
    expect(drawnAfter.length).toBeGreaterThan(0);
    for (const drawn of drawnAfter) expect(drawn).toEqual(second);
  });

  it("keeps every one of five quick moves of a gate, each ending before the last is repainted", async () => {
    const gate = await drawnRectangle();
    let at = gate.vertices;
    const dropped: Vertices[] = [];
    for (let i = 1; i <= 5; i++) {
      at = shift(at, i % 2 ? 7 : 0, i % 2 ? 0 : -6);
      dropped.push(at);
      engine.state.dragging = true;
      runFrames();
      const end = engine.state.calls.length;
      act(() => engine.endDrag(gate.gate_id, at, 10 + i));
      // Nothing drawn at this drag's end shows the gate anywhere but where it was dropped.
      for (const r of renders(end).filter((x) => x.painted)) expect(drawnIn(r, gate.gate_id)).toEqual(at);
    }
    await settleMoves();
    runFrames();
    expect(storedIn(renders().filter((r) => r.painted).at(-1), gate.gate_id)).toEqual(at);
  });
});

describe("a burst of gate moves", () => {
  it("reaches the store move by move and is gated once, for the last move, when the moves stop", async () => {
    const gate = await drawnRectangle();
    let at = gate.vertices;
    const dropped: Vertices[] = [];
    gatings.calls = [];
    for (const [dx, dy] of [[7, 0], [0, -6], [7, 0], [0, -6], [7, 0]] as const) {
      at = shift(at, dx, dy);
      dropped.push(at);
      engine.state.dragging = true;
      runFrames();
      const end = engine.state.calls.length;
      act(() => engine.endDrag(gate.gate_id, at, 20 + dropped.length));
      runFrames();
      // Nothing is painted while the moves go on, so nothing draws the gate back.
      for (const r of renders(end).filter((x) => x.painted)) expect(drawnIn(r, gate.gate_id)).toEqual(at);
    }
    // No gating while the moves are made: none of them waited for one.
    expect(gatings.calls).toHaveLength(0);

    await settleMoves();
    runFrames();
    // Once the moves stop, one gating, of the last move's gate.
    const ofTheGate = gatings.calls.filter((c) => c.gates[gate.gate_id]);
    expect(ofTheGate.length).toBeGreaterThan(0);
    for (const c of ofTheGate) expect(c.gates[gate.gate_id].vertices?.map(([x, y]) => [Math.round(x), Math.round(y)])).toEqual(at.map(([x, y]) => [Math.round(x), Math.round(y)]));
    expect(new Set(ofTheGate.map((c) => c.gates)).size).toBe(1);
    // Counted: events v = 10, 15, ..., 205 on both axes, inside x in [61, 141] and y in [28, 108]
    // (the rectangle 40-120 moved by 21 and -12): v = 65 ... 105, nine events.
    expect(ofTheGate.at(-1)!.inside[gate.gate_id]).toBe(9);
    // The plot draws the last move, from a payload holding it.
    const painted = renders().filter((r) => r.painted).at(-1);
    expect(storedIn(painted, gate.gate_id)).toEqual(at);
    expect(drawnIn(painted, gate.gate_id)).toEqual(at);
    // Every move is in the store, in order: undoing steps back through them.
    for (let i = dropped.length - 2; i >= 0; i--) {
      act(() => button("Undo")?.click() ?? window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, metaKey: true })));
      await settle(2);
      runFrames();
      expect(storedIn(renders().filter((r) => r.painted).at(-1), gate.gate_id)).toEqual(dropped[i]);
    }
  });

  it("waits while a press is held on the plot", async () => {
    const gate = await drawnRectangle();
    gatings.calls = [];
    act(() => engine.endDrag(gate.gate_id, shift(gate.vertices, 7, 0), 40));
    // The next press, held: the gating waits for it.
    const plot = host.querySelector("#cytof-plot-container")!;
    act(() => { plot.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    await settleMoves();
    expect(gatings.calls).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event("pointerup")); });
    await settleMoves();
    expect(gatings.calls.filter((c) => c.gates[gate.gate_id]).length).toBeGreaterThan(0);
  });
});
