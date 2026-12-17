// @vitest-environment jsdom
//
// A hosted SCE whose saved GateLab workspace this session cannot restore. The app must leave
// that workspace in the SCE: no autosave over it, and an explicit Save to SCE only after the user
// confirms the replacement. Before the fix, the first autosave after any edit wrote the empty
// workspace over the saved one at the same revision and GateLabR accepted it. Also: a version 3
// workspace as the app writes it, with viewState, is restored (it was refused from 0.11.3).
// Synthetic samples D1, D2, D3 and population CD4_positive only.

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

import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";
import { migrateWorkspaceV2ToV3 } from "./engine/workspaceV3";
import type { WorkspaceFile } from "./engine/workspace";

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

const D1 = { id: "sample-0", label: "D1", eventCount: 2, metadata: { condition: "treated" }, assayByteLength: 16, eventIndexEncoding: "uint32-le" as const, eventIndexByteLength: 8 };
const D2 = { id: "sample-1", label: "D2", eventCount: 1, metadata: { condition: "control" }, assayByteLength: 8, eventIndexEncoding: "uint32-le" as const, eventIndexByteLength: 4 };
const D3 = { id: "sample-2", label: "D3", eventCount: 1, metadata: { condition: "control" }, assayByteLength: 8, eventIndexEncoding: "uint32-le" as const, eventIndexByteLength: 4 };

function dataset(samples: GateLabHostDatasetDescriptor["samples"]): GateLabHostDatasetDescriptor {
  return {
    contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
    id: "sce",
    label: "Synthetic SCE",
    instrument: "cytof",
    eventCount: samples.reduce((n, s) => n + s.eventCount, 0),
    channels: [
      { id: "CD3", label: "CD3", pnn: "Nd142Di", pns: "CD3" },
      { id: "CD4", label: "CD4", pnn: "Nd145Di", pns: "CD4" },
    ],
    assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
    defaultAssayId: "counts",
    samples,
  } as GateLabHostDatasetDescriptor;
}

const legacyWorkspace: GateLabHostWorkspaceEnvelope = {
  contractVersion: 1,
  datasetId: "sce",
  sourceFormat: "gatelabr-legacy",
  revision: 0,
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
    global_scale_ranges: { CD3: [0, 40], CD4: [0, 40] },
  }),
};

interface Write { reason: string; workspaceJson: string; expectedRevision: number }

const assays: Record<string, Float32Array> = {
  "sample-0": new Float32Array([5, 10, 20, 25]),
  "sample-1": new Float32Array([15, 30]),
  "sample-2": new Float32Array([12, 18]),
};
const indices: Record<string, Uint32Array> = {
  "sample-0": new Uint32Array([0, 2]),
  "sample-1": new Uint32Array([1]),
  "sample-2": new Uint32Array([3]),
};

function hostWith(ds: GateLabHostDatasetDescriptor, envelope: GateLabHostWorkspaceEnvelope | null): { host: GateLabHostAdapter; writes: Write[] } {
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
      async listDatasets() { return [ds]; },
      async readAssay(_d, sampleId) { return bufferOf(assays[sampleId]); },
      async readEventIndex(_d, sampleId) { return bufferOf(indices[sampleId]); },
    },
    workspaces: {
      async readWorkspace() { return envelope; },
      async writeWorkspace(request: Write & { clientRevision: number }) {
        writes.push(request);
        return { revision: request.expectedRevision + 1, clientRevision: request.clientRevision, savedAt: "2026-12-12T00:00:00Z" };
      },
    },
  } as GateLabHostAdapter;
  return { host, writes };
}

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
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith(label))!;

async function mount(host: GateLabHostAdapter): Promise<void> {
  await act(async () => {
    root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  await settle();
}
async function clickSave(): Promise<void> {
  await act(async () => { button("Save to SCE").click(); });
  await settle();
}
async function saveToSce(writes: Write[]): Promise<Record<string, unknown>> {
  await clickSave();
  const explicit = writes.filter((w) => w.reason === "explicit");
  expect(explicit.length).toBeGreaterThan(0);
  return JSON.parse(explicit.at(-1)!.workspaceJson) as Record<string, unknown>;
}
function remount(): void {
  act(() => root.unmount());
  root = createRoot(container);
}

/** Session 1 on D1 and D2 with the CD4 gate: what Save to SCE writes, as version 3. */
async function savedV3(): Promise<Record<string, unknown>> {
  const first = hostWith(dataset([D1, D2]), legacyWorkspace);
  await mount(first.host);
  expect(container.textContent).toContain("CD4_positive");
  const savedV2 = await saveToSce(first.writes);
  // Without a compensation profile the app writes version 2; with one in the workspace it writes
  // version 3 (workflows/buildWorkspace.ts buildWorkspaceFile, needsV3). The same save as version 3, as the engine
  // migrates it (no lineage is needed to reach either refusal below).
  const saved = migrateWorkspaceV2ToV3(savedV2 as unknown as WorkspaceFile) as unknown as Record<string, unknown>;
  expect(saved.version).toBe(3);
  expect(Object.keys((saved.gating as { gates: object }).gates)).toEqual(["gate-cd4"]);
  return saved;
}

async function reopenOn(samples: GateLabHostDatasetDescriptor["samples"], saved: Record<string, unknown>): Promise<Write[]> {
  remount();
  const second = hostWith(dataset(samples), {
    contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1,
    workspaceJson: JSON.stringify(saved),
  });
  await mount(second.host);
  const shown = container.textContent ?? "";
  void shown;
  return second.writes;
}


async function editDisplay(): Promise<void> {
  const contour = container.querySelector<HTMLButtonElement>(".gl-plot-types button:not(.active)")!;
  await act(async () => { contour.click(); });
  await settle(1500);
}

describe("a hosted workspace saved in the SCE", () => {
  it("as version 3 with viewState, as the app writes it, is restored", async () => {
    const saved = await savedV3();
    expect(saved.viewState).toBeDefined();
    await reopenOn([D1, D2], saved);
    expect(container.textContent).toContain("Restored 1 gate");
    expect(container.textContent).not.toContain("could not be restored");
  });

  it("that cannot be restored (D3 added in R) is not autosaved over after an edit", async () => {
    const saved = await savedV3();
    delete saved.viewState;
    const writes = await reopenOn([D1, D2, D3], saved);
    expect(container.textContent).toContain("could not be restored");
    await editDisplay();
    expect(writes).toHaveLength(0);
  });

  it("that cannot be restored is replaced by Save to SCE only when the user confirms", async () => {
    const saved = await savedV3();
    delete saved.viewState;
    const writes = await reopenOn([D1, D2, D3], saved);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await clickSave();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(0);
    expect(container.textContent).toContain("Not saved");
    confirm.mockReturnValue(true);
    const resaved = await saveToSce(writes);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(writes.filter((w) => w.reason === "explicit")).toHaveLength(1);
    expect(resaved.version).toBeGreaterThanOrEqual(2);
    // Once replaced by choice, later edits autosave as usual.
    await editDisplay();
    expect(writes.filter((w) => w.reason === "autosave").length).toBeGreaterThan(0);
  });

  it("that cannot be restored (a tailored tree's owner removed in R) is not autosaved over", async () => {
    const first = hostWith(dataset([D1, D2]), legacyWorkspace);
    await mount(first.host);
    const saved = await saveToSce(first.writes) as Record<string, any>;
    const main = saved.gating.active_hierarchy_id ?? saved.gating.hierarchies?.[0]?.id;
    saved.gating.hierarchies = [
      ...(saved.gating.hierarchies ?? [{ id: main, name: "Main" }]),
      { id: "h-d2", name: "D2 tailored", owner_sample_id: "sce:sample-1", source_hierarchy_id: main, structure_locked: true },
    ];
    saved.gating.stored_hierarchies = [
      ...(saved.gating.stored_hierarchies ?? []),
      {
        id: "h-d2", name: "D2 tailored", gates: saved.gating.gates, gate_order: saved.gating.gate_order,
        populations: saved.gating.populations, root_population_id: saved.gating.root_population_id,
        active_population_id: saved.gating.root_population_id, selected_gate_id: null,
      },
    ];
    saved.gating.perFileHierarchies = true;
    saved.samples[1].hierarchyId = "h-d2";
    const writes = await reopenOn([D1], saved);
    expect(container.textContent).toContain("could not be restored");
    await editDisplay();
    expect(writes).toHaveLength(0);
  });
});
