// @vitest-environment jsdom

// The cell inspector shows the new recording's picture of the pinned cell once the file's images
// are replaced (Import > Replace cell images). The inspector asks for the pinned cell in its own
// effect, which React runs before App's effect that hands the new source to the service; it keys
// the file's scale and the picture on the service's per-file source generation, so it asks again
// once the new source is attached.
//
// The real ImageService and worker runtime run in-process (Worker is stubbed with the runtime).
// Recording A's imaged events are 1,024 samples long (13 picture columns at the native hop),
// recording B's 768 (9 columns). The composite canvas is sized from the picture it draws:
// round(cols x 1.2 x 512 / 104) = 77 for A and 53 for B.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import type { ScatterPayload } from "./engine/sample";
import { buildSyntheticCvw, gaussianBlob } from "./imaging/cvwFixture";
import { createCvwWorkerRuntime } from "./imaging/cvwWorkerRuntime";
import { memoryFile } from "./testDirectory";

const plotCapture = vi.hoisted(() => ({ payload: null as ScatterPayload | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: ({ payload }: { payload: ScatterPayload | null }) => {
    plotCapture.payload = payload;
    return <div id="cytof-plot-container"><div className="cytof-overlay" /></div>;
  },
}));

const syntheticFcs: FcsFile = {
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords: {},
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    { index: 2, name: "WaveformPresent", marker: null, bits: 32, range: 2 },
  ],
  columns: [Float32Array.from([100, 200, 300]), Float32Array.from([150, 250, 350]), Uint32Array.from([1, 0, 1])],
  spillover: null,
};

vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => ({ ...syntheticFcs, channels: syntheticFcs.channels.map((c) => ({ ...c })), columns: [...syntheticFcs.columns] }) };
});

vi.mock("./engine/fsAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fsAccess")>();
  return { ...actual, rememberHandle: vi.fn(async () => undefined), recallHandle: vi.fn(async () => null) };
});

import App from "./App";
import { clearPersistedTabState } from "./ui/tabState";

/** The browser's Worker, as the image worker module would run in it: the production runtime, in-process. */
class RuntimeWorker {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private readonly runtime = createCvwWorkerRuntime({
    emit: (response) => { setTimeout(() => this.onmessage?.({ data: response } as MessageEvent<unknown>), 0); },
    yieldToEventLoop: async () => undefined,
    makeBitmap: async () => null,
  });
  postMessage(message: unknown): void { this.runtime.dispatch(message); }
  terminate(): void {}
}

let root: Root;
let host: HTMLDivElement;
let uuid = 0;

const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", RuntimeWorker);
  clearPersistedTabState();
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  plotCapture.payload = null;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("cytof-overlay") || this.classList.contains("gl-plot-area")) return rectOf(100, 50, 400, 400);
    return rectOf(0, 0, 0, 0);
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
  for (const key of ["showOpenFilePicker", "showSaveFilePicker"]) delete (window as unknown as Record<string, unknown>)[key];
});

const blob = gaussianBlob(50, 400, 8, 120);
const cvw = (samples: number, recordingId: string) => buildSyntheticCvw(
  [0, 1, 2].map((i) => (i === 1 ? { noWaveform: true } : { samples, carriers: [{ slot: 4, row: 50, amplitude: (t: number) => blob(50)(t) }] })),
  { recordingId },
);

function handleOf(name: string, bytes: Uint8Array): FileSystemFileHandle {
  return {
    kind: "file", name,
    getFile: vi.fn(async () => memoryFile(name, bytes)),
    queryPermission: vi.fn(async () => "granted"),
    requestPermission: vi.fn(async () => "granted"),
  } as unknown as FileSystemFileHandle;
}

async function settle(rounds = 6, ms = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function click(label: string): Promise<void> {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  expect(button, label).toBeTruthy();
  await act(async () => { button!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  await settle();
}

function pixelOfEvent(eventIndex: number): [number, number] {
  const payload = plotCapture.payload!;
  const plotted = payload.plotted!;
  const k = plotted.indices ? Array.from(plotted.indices).indexOf(eventIndex) : eventIndex;
  const fx = (plotted.xd[k] - payload.x_range[0]) / (payload.x_range[1] - payload.x_range[0]);
  const fy = (payload.y_range[1] - plotted.yd[k]) / (payload.y_range[1] - payload.y_range[0]);
  return [100 + fx * 400, 50 + fy * 400];
}

const pointer = (type: string, clientX: number, clientY: number, buttons = 0) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, buttons, button: 0 });
const plotArea = () => host.querySelector<HTMLElement>(".gl-plot-area")!;
const compositeWidth = () => host.querySelector<HTMLCanvasElement>(".gl-cell-composite canvas")?.width ?? null;

describe("The pinned cell after Replace cell images", () => {
  it("shows recording B's picture of the pinned event once B replaces A", async () => {
    const picker = vi.fn()
      .mockResolvedValueOnce([handleOf("D1.fcs", Uint8Array.from([70, 67, 83])), handleOf("D1.cvw", cvw(1024, "rec-a"))])
      .mockResolvedValueOnce([handleOf("D1-rerun.cvw", cvw(768, "rec-b"))]);
    Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: picker });
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
    act(() => root.render(<App />));
    await click("Add files…");
    for (let i = 0; i < 20 && !host.querySelector(".gl-cell-inspector"); i++) await settle(1, 25);
    expect(host.querySelector(".gl-cell-inspector")).toBeTruthy();

    // Pin event 2 with a click on its dot.
    const [px, py] = pixelOfEvent(2);
    await act(async () => {
      plotArea().dispatchEvent(pointer("pointermove", px, py));
      plotArea().dispatchEvent(pointer("pointerdown", px, py, 1));
      plotArea().dispatchEvent(pointer("pointerup", px, py));
    });
    await settle(10);
    expect(host.textContent).toContain("Pinned");
    expect(host.textContent).toContain("Event 2 of D1.fcs");
    // Control: recording A's 13-column picture.
    expect(compositeWidth()).toBe(77);

    await click("Replace cell images (.cvw)…");
    await settle(15);
    expect(picker).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Cell images attached to D1.fcs: D1-rerun.cvw");
    expect(host.textContent).toContain("Event 2 of D1.fcs");
    // Shown and not waiting for anything: no "Loading the image…", no error.
    expect(host.querySelector(".gl-cell-note")?.textContent).toBe("");
    expect(host.querySelector<HTMLElement>(".gl-cell-composite")?.style.visibility).toBe("visible");
    // The pinned event's picture is recording B's 9 columns (53), not A's 13 (77).
    expect(compositeWidth()).toBe(53);
  });
});
