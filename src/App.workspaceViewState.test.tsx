// @vitest-environment jsdom
// A workspace file reopens on the view it was saved with: the tab, the pooled or single view and
// the selected files, the colour-by, the control beneath the plot, the size-by, and the Gating
// tab's further plots. Two synthetic files D1 and D2 and a synthetic population CD4_positive.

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

const plotView = (populationId: string, xKey: string, yKey: string, histogram = false) =>
  ({ populationId, selectedPopulationIds: [], xKey, yKey, histogram, selectedGateId: null, selectedGateIds: [] });

function workspace(viewState?: unknown): WorkspaceFile {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "workspace-view-state",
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
  } as WorkspaceFile;
}

async function openWorkspace(viewState?: unknown): Promise<void> {
  const file = new File([Uint8Array.from([80, 75])], "analysis.gatelab");
  const handle = { kind: "file", name: "analysis.gatelab", getFile: vi.fn().mockResolvedValue(file) } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([handle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
    raw: workspace(viewState), fcsByPath: { "data/0_D1.fcs": fcsBytes(0), "data/1_D2.fcs": fcsBytes(5) }, storage: "bundle", portableAssays: null,
  });
  act(() => root.render(<App />));
  const open = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Open Workspace…")!;
  await act(async () => { open.click(); await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}
const tab = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === label)!;
async function openTab(label: string): Promise<void> {
  await act(async () => { tab(label).click(); await new Promise((r) => setTimeout(r, 20)); });
}

describe("a workspace file saved with its view", () => {
  it("reopens on the tab, the pooled view of the selected files, the colour-by and the Gating plots", async () => {
    await openWorkspace({
      activeTab: "statistics",
      pooled: true,
      selectedSampleIds: ["file-d1", "file-d2"],
      colourBy: { by: "sample", palette: "set2", markerPalette: "viridis", markerPower: 1 },
      gatingPlots: { views: [plotView("root", "CD3", "CD4"), plotView("p1", "CD4", "CD3")], selected: 0, side: null },
    });
    expect(host.textContent).toContain("Opened analysis.gatelab");
    expect(tab("Statistics").getAttribute("aria-selected")).toBe("true");
    await openTab("Gating");
    expect(host.textContent).toContain("Pooled view · 2 files");
    expect(host.querySelectorAll(".gl-plot-peer-cell")).toHaveLength(1);
    expect(host.querySelector('button[aria-label="Colour by"]')?.textContent).toContain("Sample");
  });

  it("reopens with the control beneath the plot at its opacity, and the points sized by the channel", async () => {
    await openWorkspace({ control: { sampleId: "file-d1", opacity: 0.6 }, sizeBy: { channel: "CD4", class: "all" } });
    expect(host.textContent).toContain("Opened analysis.gatelab");
    // D2 is shown; D1 is drawn beneath it.
    expect(host.textContent).toContain("Control in grey: D1.fcs, 4 events");
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Control beneath"]')?.value).toBe("file-d1");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Control opacity"]')?.value).toBe("0.6");
    expect(typeof drawn.payload?.size_b64).toBe("string");
  });

  it("draws no control and sizes no points when they name a file or a channel the workspace does not have", async () => {
    await openWorkspace({ control: { sampleId: "file-gone", opacity: 0.6 }, sizeBy: { channel: "CD9", class: "all" } });
    expect(host.textContent).toContain("Opened analysis.gatelab");
    expect(host.textContent).not.toContain("Control in grey");
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Control beneath"]')?.value).toBe("");
    expect(drawn.payload).not.toBeNull();
    expect(drawn.payload?.size_b64).toBeUndefined();
  });

  it("opens on one file and the Gating tab when the workspace has no view", async () => {
    await openWorkspace();
    expect(host.textContent).toContain("Opened analysis.gatelab");
    expect(tab("Gating").getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).not.toContain("Pooled view");
    expect(host.querySelectorAll(".gl-plot-peer-cell")).toHaveLength(0);
    expect(host.querySelector('button[aria-label="Colour by"]')?.textContent).toContain("None");
  });
});
