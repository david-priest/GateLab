// @vitest-environment jsdom

// Reopening a workspace that linked a folder of extracted TIFFs attaches the folder remembered for
// the FCS's name only when it is the folder the workspace linked: the same folder name, and files
// named as the workspace recorded. The handle is remembered by the FCS's name alone ("tiff:D1.fcs"),
// so it can be another experiment's folder for its own D1.fcs. The .cvw path checks the same by
// file name and recording (App.cellImagesRelink.test.tsx).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import type { WorkspaceFile } from "./engine/workspace";
import { writeTiffPages } from "./imaging/tiff";
import { memoryFile } from "./testDirectory";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const syntheticFcs: FcsFile = {
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords: {},
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([100, 200, 300]), Float32Array.from([150, 250, 350])],
  spillover: null,
};

vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs, readFcsFileKeywords: async () => null };
});

vi.mock("./engine/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspace")>();
  return { ...actual, readWorkspaceEnvelopeFromFile: vi.fn() };
});

const remembered = vi.hoisted(() => ({ dirs: new Map<string, FileSystemDirectoryHandle>() }));
vi.mock("./engine/fsAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fsAccess")>();
  return {
    ...actual,
    rememberHandle: vi.fn(async () => undefined),
    recallHandle: vi.fn(async () => null),
    rememberDirectoryHandle: vi.fn(async (key: string, handle: FileSystemDirectoryHandle) => { remembered.dirs.set(key, handle); }),
    recallDirectoryHandle: vi.fn(async (key: string) => remembered.dirs.get(key) ?? null),
    readFromHandleIfPermitted: vi.fn(async () => null),
  };
});

import App from "./App";
import { readWorkspaceEnvelopeFromFile } from "./engine/workspace";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  remembered.dirs.clear();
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

/** A flat folder of extracted TIFFs: one page named `channel` per file. */
function tiffFolder(folderName: string, fileNames: readonly string[], channel: string): FileSystemDirectoryHandle {
  const bytes = writeTiffPages([{ width: 4, height: 3, name: channel, data: new Float32Array(12) }]);
  const files = fileNames.map((name) => ({
    kind: "file", name,
    getFile: async () => memoryFile(name, bytes),
  }) as unknown as FileSystemFileHandle);
  return {
    kind: "directory",
    name: folderName,
    async *values() { for (const f of files) yield f; },
    getFileHandle: async (name: string) => { const f = files.find((h) => h.name === name); if (!f) throw new Error("NotFound"); return f; },
    getDirectoryHandle: async () => { throw new Error("NotFound"); },
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
  } as unknown as FileSystemDirectoryHandle;
}

function workspaceLinkingTiffs(): WorkspaceFile {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "workspace-exp1",
    savedAt: "2026-12-01T00:00:00.000Z",
    app: "GateLab",
    samples: [{
      fileName: "D1.fcs",
      dataPath: "data/0_D1.fcs",
      logicleW: {},
      compensationOn: false,
      // Experiment 1 linked the folder "exp1_D1_images" of files D1_00000000.tiff ...
      images: [{ kind: "tiff-folder", fileName: "exp1_D1_images", eventCount: 3, naming: { prefix: "D1_", digits: 8, suffix: ".tiff", layout: "flat" } }],
    }],
    activeSample: 0,
    gating: {
      gates: {},
      gate_order: [],
      populations: {
        root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: [], event_count: null, percent_of_parent: 100 },
      },
      root_population_id: "root",
      active_population_id: "root",
      selected_gate_id: null,
    },
    scales: { globalScales: {} },
    display: { xChannel: "FSC-A", yChannel: "SSC-A", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
  };
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

async function click(label: string): Promise<void> {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  expect(button, label).toBeTruthy();
  await act(async () => { button!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  for (let i = 0; i < 4; i++) await settle();
}

const imagesBadge = () => host.querySelector<HTMLElement>(".gl-sample-images");

async function reopenWith(folder: FileSystemDirectoryHandle): Promise<void> {
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
    raw: workspaceLinkingTiffs(), fcsByPath: { "data/0_D1.fcs": Uint8Array.from([70, 67, 83]) }, storage: "bundle", portableAssays: null,
  });
  remembered.dirs.set("tiff:D1.fcs", folder);
  const workspaceHandle = { kind: "file", name: "exp1.gatelab", getFile: vi.fn(async () => new File([], "exp1.gatelab")) } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([workspaceHandle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  act(() => root.render(<App />));
  await click("Open Workspace…");
  expect(host.querySelectorAll('[role="option"]').length).toBe(1);
}

describe("reopening a workspace whose TIFF folder is remembered by the FCS's name", () => {
  it("attaches the folder the workspace linked", async () => {
    // Control: the workspace's own folder, exp1_D1_images, files D1_00000000.tiff ...
    await reopenWith(tiffFolder("exp1_D1_images", ["D1_00000000.tiff", "D1_00000002.tiff"], "CD4"));
    expect(imagesBadge()).toBeTruthy();
    expect(host.textContent).not.toContain("were not found");
  });

  it("does not attach another experiment's folder remembered for a same-named FCS", async () => {
    // Last attached in this browser: experiment 2's D1.fcs, with its own folder of another tube.
    await reopenWith(tiffFolder("exp2_D1_images", ["B2_00000000.tiff", "B2_00000002.tiff"], "CD8"));
    expect(imagesBadge()).toBeNull();
    expect(host.textContent).toContain("cell images for D1.fcs (exp1_D1_images) were not found; attach them again from Import");
  });

  it("refuses a folder of the linked name whose files are named for another tube", async () => {
    await reopenWith(tiffFolder("exp1_D1_images", ["B2_00000000.tiff", "B2_00000002.tiff"], "CD8"));
    expect(imagesBadge()).toBeNull();
    expect(host.textContent).toContain("cell images not attached to D1.fcs: exp1_D1_images holds other files than the folder this workspace linked");
  });
});
