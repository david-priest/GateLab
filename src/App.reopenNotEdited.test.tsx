// @vitest-environment jsdom
//
// A saved workspace opened with nobody touching it is not edited: the SCE gets no autosave and the
// Save button shows nothing unsaved. The axis ranges an open puts on screen arrive a commit or two
// after it (the saved map, then the first plot's fit) and marked every reopen edited, so GateLabR
// showed a new revision ("autosave") moments after an object was opened. An edit after the open
// is still marked, and autosaved to the SCE. Synthetic samples D1 and D2 (treated, control) and a
// synthetic population CD4_positive; no real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import type { GateLabHostWorkspaceEnvelope } from "./host/workspaceContract";
import type { WorkspaceFile } from "./engine/workspace";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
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
import { GateLabHostProvider } from "./host/HostContext";
import { readWorkspaceEnvelopeFromFile } from "./engine/workspace";

let root: Root;
let container: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
});

async function settle(ms = 30): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}
const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
/** Another plot type than the one shown: an edit of the workspace's display. */
async function changePlotType(): Promise<void> {
  const other = [...container.querySelectorAll<HTMLButtonElement>(".gl-plot-types button")].find((b) => b.getAttribute("aria-pressed") !== "true")!;
  await act(async () => { other.click(); });
  await settle();
}

// ── Reopened from the SCE ─────────────────────────────────────────────────────

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce-first",
  label: "Synthetic SCE",
  instrument: "cytof",
  eventCount: 3,
  channels: [
    { id: "CD3", label: "CD3", pnn: "Nd142Di", pns: "CD3" },
    { id: "CD4", label: "CD4", pnn: "Nd145Di", pns: "CD4" },
  ],
  assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
  defaultAssayId: "counts",
  samples: [
    { id: "sample-0", label: "D1", eventCount: 2, metadata: { condition: "treated" }, assayByteLength: 16, eventIndexEncoding: "uint32-le", eventIndexByteLength: 8 },
    { id: "sample-1", label: "D2", eventCount: 1, metadata: { condition: "control" }, assayByteLength: 8, eventIndexEncoding: "uint32-le", eventIndexByteLength: 4 },
  ],
};

/** A GateLabR workspace with one gate and the population it makes, with or without saved axis ranges. */
function savedEnvelope(ranges: Record<string, [number, number]> | null): GateLabHostWorkspaceEnvelope {
  return {
    contractVersion: 1,
    datasetId: "sce-first",
    sourceFormat: "gatelabr-legacy",
    revision: 42,
    workspaceJson: JSON.stringify({
      gates: {
        "gate-cd4": {
          gate_id: "gate-cd4", name: "CD4 gate", gate_type: "rectangle", x_channel: "CD3", y_channel: "CD4",
          vertices: [[1, 1], [30, 30]], color: "#377eb8", label_offset: null,
        },
      },
      gate_order: "gate-cd4",
      populations: {
        root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: "pop-cd4" },
        "pop-cd4": { population_id: "pop-cd4", name: "CD4_positive", gate_refs: { gate_id: "gate-cd4", include: true }, gate_logic: "and", parent_id: "root", children: [] },
      },
      root_population_id: "root",
      gate_value_space: "display",
      ...(ranges ? { global_scale_ranges: ranges } : {}),
    }),
  };
}

interface Write { reason: string; expectedRevision: number }

function hostWith(envelope: GateLabHostWorkspaceEnvelope): { host: GateLabHostAdapter; writes: Write[] } {
  const writes: Write[] = [];
  const host: GateLabHostAdapter = {
    contractVersion: GATELAB_HOST_CONTRACT_VERSION,
    id: "test-r-host",
    kind: "r-sce",
    label: "Test R host",
    capabilities: {
      dataSources: { fcsFiles: false, singleCellExperiment: true },
      dataModel: { multipleAssays: true, sampleMetadata: true, writeBackColumns: true },
      persistence: { workspaceFiles: false, hostObject: true, fileSystemAccess: false, directoryAccess: false },
      compute: { location: "host" },
    },
    datasets: {
      async listDatasets() { return [dataset]; },
      async readAssay(_datasetId, sampleId) {
        return sampleId === "sample-0" ? bufferOf(new Float32Array([5, 10, 20, 25])) : bufferOf(new Float32Array([15, 30]));
      },
      async readEventIndex(_datasetId, sampleId) {
        return sampleId === "sample-0" ? bufferOf(new Uint32Array([0, 2])) : bufferOf(new Uint32Array([1]));
      },
    },
    workspaces: {
      async readWorkspace() { return envelope; },
      async writeWorkspace(request: Write & { clientRevision: number }) {
        writes.push(request);
        return { revision: request.expectedRevision + 1, clientRevision: request.clientRevision, savedAt: "2026-12-07T00:00:00Z" };
      },
    },
  } as GateLabHostAdapter;
  return { host, writes };
}

const saveToSce = () => buttons().find((b) => b.textContent?.trim().startsWith("Save to SCE"))!;

describe("an SCE reopened with nobody touching it", () => {
  const cases: [string, Record<string, [number, number]> | null][] = [
    ["the saved axis ranges", { CD3: [0, 40], CD4: [0, 40] }],
    ["axis ranges fitted on opening, none saved", null],
  ];
  for (const [what, ranges] of cases) {
    it(`is not edited and sends no autosave, with ${what}; an edit after it is autosaved`, async () => {
      const { host, writes } = hostWith(savedEnvelope(ranges));
      await act(async () => {
        root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      await settle();
      expect(container.textContent).toContain("Restored 1 gate");
      // Past the autosave's delay (1.2 s).
      await settle(1500);
      expect(writes).toEqual([]);
      expect(container.textContent).toContain("workspace revision 42 · saved");
      expect(saveToSce().textContent).not.toContain("●");

      await changePlotType();
      expect(saveToSce().textContent).toContain("●");
      await settle(1500);
      expect(writes.map(({ reason, expectedRevision }) => [reason, expectedRevision])).toEqual([["autosave", 42]]);
      expect(container.textContent).toContain("workspace revision 43 · saved");
    });
  }
});

// ── Opened from a workspace file ──────────────────────────────────────────────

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

/** Two files and one gate; no axis ranges saved, so the first plot is fitted on opening. */
const workspaceFile = {
  format: "gatelab-workspace",
  version: 2,
  workspaceId: "workspace-reopen",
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
} as unknown as WorkspaceFile;

describe("a workspace file opened with nobody touching it", () => {
  it("is not edited; an edit after it is", async () => {
    const file = new File([Uint8Array.from([80, 75])], "analysis.gatelab");
    const handle = { kind: "file", name: "analysis.gatelab", getFile: vi.fn().mockResolvedValue(file) } as unknown as FileSystemFileHandle;
    Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([handle]) });
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
    Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
    vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
      raw: workspaceFile, fcsByPath: { "data/0_D1.fcs": fcsBytes(0), "data/1_D2.fcs": fcsBytes(5) }, storage: "bundle", portableAssays: null,
    });
    act(() => root.render(<App />));
    const open = buttons().find((b) => b.textContent === "Open Workspace…")!;
    await act(async () => { open.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await settle(300);
    expect(container.textContent).toContain("Opened analysis.gatelab");
    const saves = () => buttons().filter((b) => b.textContent?.startsWith("Save") && b.textContent.includes("●"));
    expect(saves()).toEqual([]);
    expect(container.textContent).not.toContain("(unsaved)");

    await changePlotType();
    expect(saves().length).toBeGreaterThan(0);
    expect(container.textContent).toContain("analysis.gatelab (unsaved)");
  });
});
