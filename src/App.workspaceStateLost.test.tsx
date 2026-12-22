// @vitest-environment jsdom
// State a user would expect kept: Undo after Clear gates and populations brings back the
// population annotations with the populations (U5), and a workspace saved with no files checked
// reopens with none checked (U4). Mounted App over the setup of App.workspaceViewState.test.tsx (the
// renderer mocked). Synthetic files D1 and D2 and population CD4_positive.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFile } from "./engine/workspace";

const drawn = vi.hoisted(() => ({ payload: null as Record<string, unknown> | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: { payload: Record<string, unknown> | null }) => {
    drawn.payload = props.payload;
    return <div data-testid="gating-plot" />;
  },
}));
vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));
vi.mock("./engine/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspace")>();
  return { ...actual, readWorkspaceEnvelopeFromFile: vi.fn() };
});
vi.mock("./engine/workspaceHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspaceHistory")>();
  return {
    ...actual,
    listWorkspaceCheckpoints: vi.fn(async () => []),
    saveWorkspaceCheckpoint: vi.fn(async () => "saved"),
    requestPersistentWorkspaceHistory: vi.fn(async () => null),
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
  drawn.payload = null;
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
  rendered = false;
});

/** FSC-A, CD3 (FITC-A) and CD4 (PE-A): four events. */
function fcsBytes(offset: number): Uint8Array {
  const rows = [[100, 10, 20], [200, 500, 40], [300, 600, 900], [400, 700, 1000]].map((row) => row.map((v) => v + offset));
  const data = new Uint8Array(rows.length * 12);
  const dv = new DataView(data.buffer);
  rows.forEach((row, e) => row.forEach((v, c) => dv.setFloat32(e * 12 + c * 4, v, true)));
  const textStart = 64;
  let begin = 0;
  let text = new Uint8Array(0);
  for (let i = 0; i < 4; i++) {
    text = new TextEncoder().encode(
      `/$BYTEORD/1,2,3,4/$DATATYPE/F/$MODE/L/$NEXTDATA/0/$PAR/3/$TOT/${rows.length}` +
      "/$P1N/FSC-A/$P1B/32/$P1E/0,0/$P1R/1024" +
      "/$P2N/FITC-A/$P2S/CD3/$P2B/32/$P2E/0,0/$P2R/1024" +
      "/$P3N/PE-A/$P3S/CD4/$P3B/32/$P3E/0,0/$P3R/1024" +
      `/$BEGINDATA/${begin}/$ENDDATA/${begin + data.length - 1}/`);
    begin = textStart + text.length;
  }
  const out = new Uint8Array(begin + data.length);
  const head = "FCS3.1    " + [textStart, textStart + text.length - 1, begin, begin + data.length - 1, 0, 0]
    .map((n) => String(n).padStart(8)).join("");
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(text, textStart);
  out.set(data, begin);
  return out;
}

function workspace(viewState?: unknown, workspaceId = "workspace-a", extra: Record<string, unknown> = {}): WorkspaceFile {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId,
    savedAt: "2026-12-07T00:00:00.000Z",
    app: "GateLab",
    samples: [
      { sampleId: "file-d1", fileName: "D1.fcs", dataPath: "data/0_D1.fcs", logicleW: {}, compensationOn: false, metadata: { condition: "treated" } },
      { sampleId: "file-d2", fileName: "D2.fcs", dataPath: "data/1_D2.fcs", logicleW: {}, compensationOn: false, metadata: { condition: "control" } },
    ],
    activeSample: 1,
    gating: {
      gates: {
        g1: { gate_id: "g1", name: "CD4_positive", gate_type: "rectangle", x_channel: "CD3", y_channel: "CD4", vertices: [[0, 500], [1100, 1100]], color: "#000000", label_offset: null },
      },
      gate_order: ["g1"],
      populations: {
        root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["p1"], event_count: null, percent_of_parent: 100 },
        p1: { population_id: "p1", name: "CD4_positive", gate_refs: [{ gate_id: "g1", include: true }], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
      },
      root_population_id: "root",
      active_population_id: "root",
      selected_gate_id: null,
    },
    scales: { globalScales: {} },
    display: { xChannel: "CD3", yChannel: "CD4", mode: "dots", maxEvents: 50000, contourThreshold: 5 },
    ...(viewState === undefined ? {} : { viewState }),
    ...extra,
  } as WorkspaceFile;
}

let rendered = false;
/** Opens a workspace through Open Workspace…, rendering App the first time. */
async function openWorkspace(viewState?: unknown, workspaceId = "workspace-a", extra: Record<string, unknown> = {}): Promise<void> {
  const file = new File([Uint8Array.from([80, 75])], `${workspaceId}.gatelab`);
  const handle = { kind: "file", name: `${workspaceId}.gatelab`, getFile: vi.fn().mockResolvedValue(file) } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([handle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
    raw: workspace(viewState, workspaceId, extra), fcsByPath: { "data/0_D1.fcs": fcsBytes(0), "data/1_D2.fcs": fcsBytes(5) }, storage: "bundle", portableAssays: null,
  });
  if (!rendered) act(() => root.render(<App />));
  rendered = true;
  const open = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Open Workspace…")!;
  await act(async () => { open.click(); await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}
const tab = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === label)!;
async function openTab(label: string): Promise<void> {
  await act(async () => { tab(label).click(); await new Promise((r) => setTimeout(r, 20)); });
}


const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const settle = (ms = 20) => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, ms)); });
const included = () => [...host.querySelectorAll(".gl-sample-row")].map((row) => row.classList.contains("included"));
const populationCells = () => [...host.querySelectorAll<HTMLInputElement>("input.gl-meta-input")].map((input) => input.value);


describe("state kept through Undo and reopening", () => {
  it("a workspace saved with no files checked reopens with none checked [U4]", async () => {
    // Steps: check None, save, open the file in a new tab. The saved list is [] and the restore
    // ignores an empty list (App.tsx restoreWorkspaceViewState, `if (known?.length)`), so both files
    // are checked, and "checked" scopes exports and batch actions.
    await openWorkspace({ selectedSampleIds: [] }, "workspace-a");
    expect(host.querySelectorAll(".gl-sample-row")).toHaveLength(2);
    expect(included()).toEqual([false, false]);
  });
  it("Clear gates and populations followed by Undo brings the populations back with their annotations [U5]", async () => {
    // Steps: annotate CD4_positive in Metadata (lineage T_helper); Gating → Clear gates and
    // populations…; Undo. The population is back, its annotation is not (the map is cleared outside
    // the undo history, App.tsx clearGating), though the message says Undo brings them back; Save
    // then writes the workspace without it, and a barcode file_name annotation is lost to FCS export.
    await openWorkspace(undefined, "workspace-a", { populationMetadata: { p1: { lineage: "T_helper" } }, populationMetaColumns: [{ name: "lineage" }] });
    await openTab("Metadata");
    expect(populationCells()).toContain("T_helper");
    await openTab("Gating");
    act(() => button("Clear gates and populations…")!.click());
    act(() => button("Clear")!.click());
    await settle();
    expect(host.querySelectorAll(".pop-row")).toHaveLength(1);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true })); });
    await settle();
    expect(host.querySelectorAll(".pop-row")).toHaveLength(2);
    await openTab("Metadata");
    expect(populationCells(), "CD4_positive's annotation after Undo").toContain("T_helper");
  });});
