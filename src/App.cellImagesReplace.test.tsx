// @vitest-environment jsdom

// Replacing a file's cell images (Import > Replace cell images) drops what was counted in the old
// recording: the per-file object count and every channel written from it (Objects in image, the
// mask area, Single cell class), so neither the plot's colouring, nor a saved workspace, nor the
// restore of a saved count takes recording A's objects for recording B's.
//
// The image service is a stand-in with the real service's contract for this path: attach() with
// another source drops the old one and its count (imageService.ts attach/detach), and classify()
// counts the recording attached. Recording A holds 1 object in event 0 and 2 in event 2; recording
// B holds 2 in event 0 and 1 in event 2; event 1 was imaged in neither (WaveformPresent 0).
// The colouring by objects classes events as 0 none, 1 one, 2 two, 3 more, 4 no image.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { FcsFile } from "./engine/fcs";
import type { ScatterPayload } from "./engine/sample";
import { DERIVED_CELL_CLASS, DERIVED_OBJECT_AREA, DERIVED_OBJECT_COUNT, decodeDerivedChannel, type DerivedChannelRecord } from "./engine/derivedChannels";
import { buildSyntheticCvw } from "./imaging/cvwFixture";
import { memoryFile } from "./testDirectory";

type AxisLabelClick = (e: { axis: "x" | "y"; selected: string }) => void;
const plotCapture = vi.hoisted(() => ({ payload: null as ScatterPayload | null, onAxisLabelClick: null as AxisLabelClick | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: ({ payload, onAxisLabelClick }: { payload: ScatterPayload | null; onAxisLabelClick?: AxisLabelClick }) => {
    plotCapture.payload = payload;
    plotCapture.onAxisLabelClick = onAxisLabelClick ?? null;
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

const fake = vi.hoisted(() => ({
  sources: new Map<string, { recordingId?: string }>(),
  byFile: {} as Record<string, unknown>,
  classified: [] as string[],
  /** A recording whose count does not finish until its source is detached. */
  hold: null as string | null,
  running: new Map<string, (error: Error) => void>(),
}));
vi.mock("./imaging/imageService", () => {
  class RenderCancelled extends Error { name = "RenderCancelled"; }
  const COUNTS: Record<string, number[]> = { "rec-a": [1, 255, 2], "rec-b": [2, 255, 1] };
  const AREAS: Record<string, number[]> = { "rec-a": [100, 0, 180], "rec-b": [210, 0, 90] };
  class ImageService {
    attach(fileKey: string, source: { recordingId?: string }) {
      if (fake.sources.get(fileKey) === source) return;
      this.detach(fileKey);
      fake.sources.set(fileKey, source);
    }
    detach(fileKey: string) {
      fake.sources.delete(fileKey);
      delete fake.byFile[fileKey];
      fake.running.get(fileKey)?.(new RenderCancelled());
      fake.running.delete(fileKey);
    }
    hasSource(fileKey: string) { return fake.sources.has(fileKey); }
    sourceGeneration() { return 0; }
    subscribeSources() { return () => undefined; }
    knownInfo() { return null; }
    info() {
      return Promise.resolve({
        eventCount: 3, imageCount: 2, hasImage: Uint8Array.from([1, 0, 1]),
        scale: { 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 },
        channelNames: { 2: "LightLoss (Imaging)", 3: "FSC", 4: "SSC (Imaging)", 5: "A", 6: "B", 7: "C" },
        pixelAspectRatio: 0.3, recordingId: "r",
      });
    }
    cached() { return null; }
    render() { return { promise: Promise.resolve({ kind: "no-image" as const }), cancel: () => undefined }; }
    suspend() { /* nothing */ }
    resume() { /* nothing */ }
    dispose() { /* nothing */ }
    classify(fileKey: string, onProgress?: (done: number, total: number) => void) {
      const recording = fake.sources.get(fileKey)?.recordingId ?? "";
      fake.classified.push(recording);
      if (recording === fake.hold) {
        onProgress?.(1, 3);
        const promise = new Promise<never>((_, reject) => { fake.running.set(fileKey, reject); });
        promise.catch(() => undefined);
        return { promise, cancel: () => undefined };
      }
      onProgress?.(3, 3);
      const result = { objectCount: Uint8Array.from(COUNTS[recording]), objectArea: Uint32Array.from(AREAS[recording]) };
      fake.byFile[fileKey] = result;
      return { promise: Promise.resolve(result), cancel: () => undefined };
    }
    classification(fileKey: string) { return fake.byFile[fileKey] ?? null; }
  }
  return { ImageService, RenderCancelled, sharedImageService: () => new ImageService(), resetSharedImageService: () => undefined };
});

import App from "./App";
import { clearPersistedTabState } from "./ui/tabState";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearPersistedTabState();
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  fake.sources.clear();
  fake.byFile = {};
  fake.classified.length = 0;
  fake.hold = null;
  fake.running.clear();
  plotCapture.payload = null;
  plotCapture.onAxisLabelClick = null;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
  for (const key of ["showOpenFilePicker", "showSaveFilePicker"]) delete (window as unknown as Record<string, unknown>)[key];
});

const cvw = (recordingId: string) => buildSyntheticCvw([{ samples: 256 }, { noWaveform: true }, { samples: 256 }], { recordingId });

function handleOf(name: string, bytes: Uint8Array): FileSystemFileHandle {
  return {
    kind: "file", name,
    getFile: vi.fn(async () => memoryFile(name, bytes)),
    queryPermission: vi.fn(async () => "granted"),
    requestPermission: vi.fn(async () => "granted"),
  } as unknown as FileSystemFileHandle;
}

function installPickers(): void {
  const picker = vi.fn()
    .mockResolvedValueOnce([handleOf("D1.fcs", Uint8Array.from([70, 67, 83])), handleOf("D1.cvw", cvw("rec-a"))])
    .mockResolvedValueOnce([handleOf("D1-rerun.cvw", cvw("rec-b"))]);
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: picker });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
}

async function settle(ms = 30): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function click(label: string): Promise<void> {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  expect(button, label).toBeTruthy();
  await act(async () => { button!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  for (let i = 0; i < 6; i++) await settle(40);
}

async function colourBy(value: string): Promise<void> {
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Colour by"]')!.click(); });
  const list = host.querySelector<HTMLSelectElement>(".gl-searchable-select-panel select")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(list, value);
    list.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
  });
  for (let i = 0; i < 4; i++) await settle(40);
}

const colours = () => {
  const payload = plotCapture.payload as (ScatterPayload & { color_b64?: string }) | null;
  return payload?.color_b64 ? Array.from(Uint8Array.from(atob(payload.color_b64), (c) => c.charCodeAt(0))) : null;
};

/** Save a portable copy and read back the first sample's images record and derived channels. */
async function savedSample(): Promise<{ images: unknown; derived: Record<string, number[]> }> {
  const written: Uint8Array[] = [];
  const saveHandle = {
    kind: "file",
    name: "D1-bundle.gatelab",
    createWritable: async () => ({
      write: async (chunk: unknown) => { written.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer)); },
      close: async () => undefined,
    }),
    getFile: async () => new File([], "D1-bundle.gatelab"),
  } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn(async () => saveHandle) });
  await click("Save Portable Copy…");
  const bytes = new Uint8Array(written.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const chunk of written) { bytes.set(chunk, at); at += chunk.byteLength; }
  const files = unzipSync(bytes);
  const workspace = JSON.parse(strFromU8(files["workspace.json"])) as { samples: { images?: unknown; derived?: DerivedChannelRecord[] }[] };
  const sample = workspace.samples[0];
  const derived: Record<string, number[]> = {};
  for (const record of sample.derived ?? []) derived[record.name] = Array.from(decodeDerivedChannel(record, 3).values);
  return { images: sample.images, derived };
}

describe("Replace cell images drops what was counted in the old recording", () => {
  it("counts the new recording for the plot's colouring", async () => {
    installPickers();
    act(() => root.render(<App />));
    await click("Add files…");
    await colourBy("objects");
    // Recording A: one object, no image, two objects.
    expect(fake.classified).toEqual(["rec-a"]);
    expect(colours()).toEqual([1, 4, 2]);

    await click("Replace cell images (.cvw)…");
    expect(host.textContent).toContain("Cell images attached to D1.fcs: D1-rerun.cvw");
    // Recording B: two objects, no image, one object.
    expect(fake.classified).toEqual(["rec-a", "rec-b"]);
    expect(colours()).toEqual([2, 4, 1]);
  });

  it("drops the count's channels, so a saved workspace and a later colouring hold only the new recording's", async () => {
    installPickers();
    act(() => root.render(<App />));
    await click("Add files…");
    await colourBy("objects");
    expect(colours()).toEqual([1, 4, 2]);
    // Control: recording A's count is written as channels (no image written as 0) and saved.
    const before = await savedSample();
    expect(before.derived[DERIVED_OBJECT_COUNT]).toEqual([1, 0, 2]);
    expect(before.derived[DERIVED_OBJECT_AREA]).toEqual([100, 0, 180]);
    expect(before.derived[DERIVED_CELL_CLASS]?.[1]).toBe(4);
    // The count plotted on X: the axis falls back to the file's default once the channel is dropped.
    await act(async () => { plotCapture.onAxisLabelClick!({ axis: "x", selected: DERIVED_OBJECT_COUNT }); });
    await settle();
    expect([plotCapture.payload?.x_label, plotCapture.payload?.y_label]).toEqual([DERIVED_OBJECT_COUNT, "SSC-A"]);

    // A colouring that needs no count, so nothing counts recording B on its own.
    await colourBy("image");
    await click("Replace cell images (.cvw)…");
    expect(host.textContent).toContain("Cell images attached to D1.fcs: D1-rerun.cvw");
    expect(fake.classified).toEqual(["rec-a"]);
    expect([plotCapture.payload?.x_label, plotCapture.payload?.y_label]).toEqual(["FSC-A", "SSC-A"]);
    const after = await savedSample();
    expect(after.images).toEqual([{ kind: "cvw", fileName: "D1-rerun.cvw", eventCount: 3, recordingId: "rec-b" }]);
    expect(Object.keys(after.derived)).toEqual([]);

    // Colouring by objects again counts recording B, not A's count read back from the channels.
    await colourBy("objects");
    expect(fake.classified).toEqual(["rec-a", "rec-b"]);
    expect(colours()).toEqual([2, 4, 1]);
    const recounted = await savedSample();
    expect(recounted.derived[DERIVED_OBJECT_COUNT]).toEqual([2, 0, 1]);
    expect(recounted.derived[DERIVED_OBJECT_AREA]).toEqual([210, 0, 90]);
  });

  it("counts the new recording when the old one's count was still running", async () => {
    fake.hold = "rec-a";
    installPickers();
    act(() => root.render(<App />));
    await click("Add files…");
    await colourBy("objects");
    // Recording A's count has started and not finished.
    expect(fake.classified).toEqual(["rec-a"]);
    expect(colours()).not.toEqual([1, 4, 2]);

    await click("Replace cell images (.cvw)…");
    expect(host.textContent).toContain("Cell images attached to D1.fcs: D1-rerun.cvw");
    // The replacement stopped A's count; B is counted in its place.
    expect(fake.classified).toEqual(["rec-a", "rec-b"]);
    expect(colours()).toEqual([2, 4, 1]);
  });
});
