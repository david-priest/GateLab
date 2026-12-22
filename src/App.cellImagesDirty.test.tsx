// @vitest-environment jsdom
// Attaching, replacing and detaching a sample's cell images (.cvw) changes the saved workspace
// (workspaceRecords.ts records the attachment by name and identity), so each marks the workspace
// unsaved (review finding U6, 2026-12-10), a user's choice and nothing the open does. The setup is App.cellImagesAttach.test.tsx's.
// Synthetic file D1.fcs and a synthetic .cvw only.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import { buildSyntheticCvw } from "./imaging/cvwFixture";
import { memoryFile } from "./testDirectory";

const plotHarness = vi.hoisted(() => ({ payload: null as null | { display_mode?: string; overlay_mode?: boolean; color_b64?: string } }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: { payload: typeof plotHarness.payload }) => {
    plotHarness.payload = props.payload;
    return <div data-testid="gating-plot" />;
  },
}));

const syntheticFcs: FcsFile = {
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords: {
    BD_IMAGEWALL_SETTINGS: JSON.stringify({ ChannelSettings: [{ ChannelNumber: 2, Enabled: true, Color: 12434877 }] }),
  },
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([100, 200, 300]), Float32Array.from([150, 250, 350])],
  spillover: null,
};

vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs };
});

const remembered = vi.hoisted(() => ({ calls: [] as [string, FileSystemFileHandle][] }));
vi.mock("./engine/fsAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fsAccess")>();
  return {
    ...actual,
    rememberHandle: vi.fn(async (key: string, handle: FileSystemFileHandle) => { remembered.calls.push([key, handle]); }),
    recallHandle: vi.fn(async () => null),
  };
});

import App from "./App";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  remembered.calls.length = 0;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
  for (const key of ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"]) {
    delete (window as unknown as Record<string, unknown>)[key];
  }
});

const cvwBytes = (events: number, recordingId = "rec-a") =>
  buildSyntheticCvw(Array.from({ length: events }, (_, i) => (i === 1 ? { noWaveform: true } : { samples: 256 })), { recordingId });

function handleOf(name: string, bytes: Uint8Array): FileSystemFileHandle {
  return {
    kind: "file",
    name,
    getFile: vi.fn(async () => memoryFile(name, bytes)),
    queryPermission: vi.fn(async () => "granted"),
    requestPermission: vi.fn(async () => "granted"),
  } as unknown as FileSystemFileHandle;
}

const fcsHandle = (name: string) => handleOf(name, Uint8Array.from([70, 67, 83]));

function installPickers(open: FileSystemFileHandle[][]) {
  const showOpenFilePicker = vi.fn();
  for (const batch of open) showOpenFilePicker.mockResolvedValueOnce(batch);
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: showOpenFilePicker });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  return showOpenFilePicker;
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

async function click(label: string): Promise<void> {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  expect(button, label).toBeTruthy();
  await act(async () => { button!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  for (let i = 0; i < 3; i++) await settle();
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const badgeIn = (row: HTMLElement) => row.querySelector<HTMLElement>(".gl-sample-images");

const status = () => [...host.querySelectorAll(".gl-side-status-row .gl-hint")].map((e) => e.textContent).join(" ");

describe("U6: cell images and the unsaved mark", () => {
  it("detaching cell images from a saved workspace marks it unsaved [U6]", async () => {
    // Steps: add D1.fcs with D1.cvw; save the workspace; Import → Detach cell images. The saved
    // workspace still records D1.cvw, but the workspace reads saved: detachImagesFromActive
    // (App.tsx) does not mark it, and the sample revision key the dirty effect watches does not
    // change with a sidecar. Reopening the saved file brings the images back.
    installPickers([[fcsHandle("D1.fcs"), handleOf("D1.cvw", cvwBytes(3))]]);
    const written: unknown[] = [];
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: vi.fn(async () => ({
        kind: "file", name: "images.gatelab",
        getFile: async () => new File([], "images.gatelab"),
        createWritable: async () => ({ write: async (chunk: unknown) => { written.push(chunk); }, close: async () => undefined, abort: async () => undefined }),
        queryPermission: async () => "granted", requestPermission: async () => "granted", isSameEntry: async () => false,
      })),
    });
    act(() => root.render(<App />));
    await click("Add files…");
    expect(badgeIn(rows()[0])!.title).toBe("Cell images attached: D1.cvw");
    const save = host.querySelector<HTMLButtonElement>("button.gl-side-save")!;
    await act(async () => { save.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    for (let i = 0; i < 4; i++) await settle();
    expect(written.length).toBeGreaterThan(0);
    expect(status()).toBe("images.gatelab");
    await click("Detach cell images");
    expect(badgeIn(rows()[0])).toBeNull();
    expect(status(), "the workspace is marked unsaved").toContain("unsaved");
  });
  it("attaching cell images to a file of a saved workspace marks it unsaved (guard: held on master through the plot-mode change, now marked directly) [U6]", async () => {
    // Steps: add D1.fcs alone; save; Import → Attach cell images (.cvw)… → D1.cvw.
    installPickers([[fcsHandle("D1.fcs")], [handleOf("D1.cvw", cvwBytes(3))]]);
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: vi.fn(async () => ({
        kind: "file", name: "images.gatelab",
        getFile: async () => new File([], "images.gatelab"),
        createWritable: async () => ({ write: async () => undefined, close: async () => undefined, abort: async () => undefined }),
        queryPermission: async () => "granted", requestPermission: async () => "granted", isSameEntry: async () => false,
      })),
    });
    act(() => root.render(<App />));
    await click("Add files…");
    expect(badgeIn(rows()[0])).toBeNull();
    const save = host.querySelector<HTMLButtonElement>("button.gl-side-save")!;
    await act(async () => { save.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    for (let i = 0; i < 4; i++) await settle();
    expect(status()).toBe("images.gatelab");
    await click("Attach cell images (.cvw)…");
    expect(badgeIn(rows()[0])).toBeTruthy();
    expect(status(), "the workspace is marked unsaved").toContain("unsaved");
  });

});
