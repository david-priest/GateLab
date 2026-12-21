// @vitest-environment jsdom
//
// Pattern 7 for settings (#1021): the settings App's dirty effect now takes from the session record
// (workflows/workspaceSession.ts savedSettings) mark the workspace changed when the user changes
// them in the app, where several did not before. The unit test (workflows/sessionDirty.test.ts)
// checks the record; this one mounts App, reopens a saved workspace from a host with nobody touching
// it (not edited, no autosave), changes one setting through its own control, and sees the workspace
// marked changed (the Save button's dot) and autosaved to the SCE. The setup is
// App.reopenNotEdited.test.tsx's. Synthetic samples D1 and D2 (treated, control) and a synthetic
// population CD4_positive; no real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import type { GateLabHostWorkspaceEnvelope } from "./host/workspaceContract";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));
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


/** A range input set to a value, as the browser does when it is dragged. */
function setRange(input: HTMLInputElement, value: number): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(value));
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Each newly covered setting, by the control the app changes it with, and how it is changed. */
const SETTINGS: { setting: string; change: (root: HTMLElement) => void }[] = [
  { setting: "colouredGates", change: (root) => root.querySelector<HTMLInputElement>("input.gl-coloured-gates")!.click() },
  { setting: "branchGatesOnly", change: (root) => root.querySelector<HTMLInputElement>("input.gl-plot-shows-branch")!.click() },
  { setting: "pointAlpha", change: (root) => setRange(root.querySelector<HTMLInputElement>('input[aria-label="Point opacity"]')!, 0.5) },
  { setting: "pointSize", change: (root) => setRange(root.querySelector<HTMLInputElement>('input[aria-label="Point size"]')!, 1.5) },
  { setting: "gateLineWidth", change: (root) => setRange(root.querySelector<HTMLInputElement>(".gl-gate-line-width input[type=range]")!, 2.4) },
  { setting: "gateLabelBackground", change: (root) => setRange(root.querySelector<HTMLInputElement>('input[aria-label="Label background"]')!, 40) },
  { setting: "showUnownedGates", change: (root) => root.querySelector<HTMLInputElement>("input.gl-plot-shows-unowned")!.click() },
];

describe("a newly covered setting changed in the app marks the workspace changed", () => {
  for (const { setting, change } of SETTINGS) {
    it(`${setting}: the reopened workspace is not edited; changing it marks it changed and autosaves`, async () => {
      const { host, writes } = hostWith(savedEnvelope({ CD3: [0, 40], CD4: [0, 40] }));
      await act(async () => {
        root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      await settle();
      expect(container.textContent).toContain("Restored 1 gate");
      await settle(1500);
      expect(writes).toEqual([]);
      expect(saveToSce().textContent).not.toContain("●");

      await act(async () => { change(container); });
      await settle();
      expect(saveToSce().textContent, `${setting} did not mark the workspace changed`).toContain("●");
      await settle(1500);
      expect(writes.map(({ reason, expectedRevision }) => [reason, expectedRevision])).toEqual([["autosave", 42]]);
    });
  }
});
