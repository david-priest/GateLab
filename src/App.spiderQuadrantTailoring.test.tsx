// @vitest-environment jsdom
// A spider quadrant edited on a file whose version of the gate is tailored: an arm dragged on the
// plot and the gate's "Extend to edges" change that file's version, and the file that follows the
// tree keeps its arms and its counts (second code review, REND-3). They were dispatched to the
// tree's gate directly, while every other plot edit goes through prepareGateEdit.
// Synthetic flow files D1 and D2; a spider quadrant on CD3 x CD4.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

// The payload's arms, each sampled from the centre to its end: h right, v up, l left, d down.
type Arms = { h: [number, number][]; v: [number, number][]; l: [number, number][]; d: [number, number][] };
interface QuadPayload { gate_id: string; gate_type: string; arms?: Partial<Arms>; center?: [number, number]; quadrant_counts?: number[] }
interface CapturedPlotProps {
  payload: { x_label: string; y_label: string; x_range: [number, number]; y_range: [number, number]; gates: QuadPayload[] };
  onNewGate: (gate: { gate_type: string; vertices: [number, number][]; x_channel: string; y_channel: string }) => void;
  onQuadrantArm: (e: { gate_id: string; arm: "down" | "right" | "up" | "left"; at: [number, number] }) => void;
  onRangeChange: (e: { x_range: [number, number]; y_range: [number, number] }) => void;
}
const plotHarness = vi.hoisted(() => ({ props: null as CapturedPlotProps | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: CapturedPlotProps & { instance?: number }) => {
    if (!props.instance) plotHarness.props = props;
    return <div data-testid="gating-plot" />;
  },
}));

// 200 events on a 20 x 10 grid: CD3 = 100 (i mod 20) + seed, CD4 = 100 floor(i / 10) + seed.
const N = 200;
function fcs(seed: number): FcsFile {
  return {
    version: "FCS3.1", nEvents: N, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "FITC-A", marker: "CD3", bits: 32, range: 262144 },
      { index: 1, name: "PE-A", marker: "CD4", bits: 32, range: 262144 },
    ],
    columns: [
      Float32Array.from({ length: N }, (_, i) => 100 * (i % 20) + seed),
      Float32Array.from({ length: N }, (_, i) => 100 * Math.floor(i / 10) + seed),
    ],
  } as FcsFile;
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: (b: ArrayBuffer) => fcs(new Uint8Array(b)[0]) };
});

import App from "./App";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  plotHarness.props = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
});

async function settle(ms = 30): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}
function testFile(name: string, seed: number): File {
  const bytes = Uint8Array.from([seed]);
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}
const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((r) => r.textContent?.includes(name))!;
async function view(name: string): Promise<void> {
  act(() => fileRow(name).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
  await settle();
}
const quad = () => plotHarness.props!.payload.gates.find((g) => g.gate_type === "quadrant")!;
const ends = () => {
  const a = quad().arms! as Arms;
  return (["d", "h", "v", "l"] as const).map((k) => a[k][a[k].length - 1]);
};
const counts = () => [...quad().quadrant_counts!];
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** D1 and D2 loaded, a spider quadrant drawn at the plot's centre on D1. */
async function setup(): Promise<void> {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: [testFile("D1.fcs", 1), testFile("D2.fcs", 2)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 100 && host.querySelectorAll(".gl-sample-row").length < 2; i++) await settle();
  expect(host.querySelectorAll(".gl-sample-row")).toHaveLength(2);
  const p = plotHarness.props!.payload;
  const cx = (p.x_range[0] + p.x_range[1]) / 2, cy = (p.y_range[0] + p.y_range[1]) / 2;
  act(() => plotHarness.props!.onNewGate({ gate_type: "quadrant", vertices: [[cx, cy]], x_channel: p.x_label, y_channel: p.y_label }));
  const spider = [...host.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.includes("Spider arms"))!.querySelector("input")!;
  act(() => spider.click());
  act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Create 4 populations")!.click());
  await settle();
  expect(quad().arms?.l, "a spider quadrant on the plot").toBeTruthy();
  // Counts within All Events: the quadrants' counts are of the whole file.
  const allEvents = host.querySelector<HTMLElement>(".pop-row")!;
  expect(allEvents.textContent).toContain("All Events");
  act(() => allEvents.click());
  await settle();
}

/** D2 viewed, with the gate's tailoring switch on: the next edit gives D2 its own version. */
async function tailorD2(): Promise<void> {
  await view("D2.fcs");
  const sw = host.querySelector<HTMLInputElement>(".gate-card .gate-tailor-switch input")!;
  expect(sw, "the gate's tailoring switch").toBeTruthy();
  if (!sw.checked) act(() => sw.click());
  await settle();
  expect(sw.checked).toBe(true);
}

describe("a spider quadrant edited on a tailored file", () => {
  it("an arm dragged on D2 leans D2's arm; D1, which follows the tree, keeps its arms and counts", async () => {
    await setup();
    await view("D1.fcs");
    const d1Ends = ends();
    const d1Counts = counts();
    expect(sum(d1Counts)).toBe(N); // the box holds every event

    await tailorD2();
    const span = plotHarness.props!.payload.x_range[1] - plotHarness.props!.payload.x_range[0];
    const d2Up = ends()[2];
    const d2Counts = counts();
    expect(sum(d2Counts)).toBe(N);
    act(() => plotHarness.props!.onQuadrantArm({ gate_id: quad().gate_id, arm: "up", at: [d2Up[0] + 0.15 * span, d2Up[1]] }));
    await settle();
    expect(ends()[2][0] - d2Up[0]).toBeGreaterThan(0.1 * span);
    // Leaning the up arm right moves events between the upper quadrants, none out of the box.
    expect(sum(counts())).toBe(N);
    expect(counts()).not.toEqual(d2Counts);

    await view("D1.fcs");
    expect(ends()).toEqual(d1Ends);
    expect(counts()).toEqual(d1Counts);
  });

  it("Extend to edges on D2 grows D2's box; D1 keeps its own", async () => {
    await setup();
    await view("D1.fcs");
    const d1Ends = ends();
    const d1Counts = counts();

    await tailorD2();
    const before = ends();
    // Zoomed out, the plot reaches past the box on every side.
    const p = plotHarness.props!.payload;
    const wider = (r: [number, number]): [number, number] => { const w = r[1] - r[0]; return [r[0] - w, r[1] + w]; };
    act(() => plotHarness.props!.onRangeChange({ x_range: wider(p.x_range), y_range: wider(p.y_range) }));
    await settle();
    const extend = [...host.querySelectorAll<HTMLButtonElement>('.gate-card .gate-row-menu [role="menuitem"]')].find((b) => b.textContent === "Extend to edges")!;
    expect(extend).toBeTruthy();
    act(() => extend.click());
    await settle();
    // Every arm end moved out, away from the centre, on D2.
    const after = ends();
    const c = quad().center!;
    after.forEach((e, k) => expect(Math.hypot(e[0] - c[0], e[1] - c[1])).toBeGreaterThan(Math.hypot(before[k][0] - c[0], before[k][1] - c[1])));
    expect(sum(counts())).toBe(N);

    await view("D1.fcs");
    expect(ends()).toEqual(d1Ends);
    expect(counts()).toEqual(d1Counts);
  });
});
