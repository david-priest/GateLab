// @vitest-environment jsdom
//
// A Layout saved to the SCE (Save to SCE writes the whole workspace into the object) comes back
// when the app is opened on that object again: its sheets and items, each drawn for the samples it
// was placed for, and a save made after reopening keeps them. The hosted restore once left the
// Layout blank, and the next save wrote the blank sheet over the saved one. Synthetic samples D1
// and D2 (treated, control) and a synthetic population CD4_positive; no real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import type { GateLabHostWorkspaceEnvelope } from "./host/workspaceContract";
import { normalizeLayoutWorkspace, type LayoutItem, type LayoutWorkspace } from "./engine/layout";
import { BASE_PROPORTIONS_SETTINGS } from "./engine/proportionsSettings";

const seen = vi.hoisted(() => ({
  workspace: null as unknown,
  samples: [] as { id: string; name: string }[],
}));

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));
// The Layout tab stands in as what it is handed, with one edit: a strategy block for D2, a plot
// pooling D1 and D2, and a Plotting chart block over both, placed on the sheet shown.
vi.mock("./ui/LayoutTab", () => ({
  LayoutTab: (props: { samples: { id: string; name: string }[]; workspace: LayoutWorkspace; onChange: (next: LayoutWorkspace) => void }) => {
    seen.workspace = props.workspace;
    seen.samples = props.samples;
    const place = () => {
      const next = structuredClone(props.workspace);
      const sheet = next.sheets.find((s) => s.id === next.activeSheetId)!;
      const [d1, d2] = ["D1", "D2"].map((name) => props.samples.find((s) => s.name === name)!.id);
      const frame = (x: number) => ({ x, y: 40, width: 260, height: 280, z: 1 });
      sheet.items.push(
        { id: "block-strategy", ...frame(40), recipe: { kind: "strategy", sampleId: d2, populationId: "pop-cd4", fullPath: true, displayMode: "pseudocolor" } },
        { id: "block-plot", ...frame(320), recipe: { kind: "biplot", sampleId: d1, populationId: "pop-cd4", xChannel: "CD3", yChannel: "CD4", displayMode: "pseudocolor", pool: { sampleIds: [d1, d2] } } },
        { id: "block-chart", ...frame(600), recipe: { kind: "proportions", settings: { ...BASE_PROPORTIONS_SETTINGS, files: [d1, d2], parent: "root", selectedPops: ["pop-cd4"] } } },
      );
      props.onChange(next);
    };
    return <button type="button" onClick={place}>Place the blocks</button>;
  },
}));

import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce",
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

// A GateLabR workspace with one gate and the population it makes, to place the blocks on.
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

function hostWith(envelope: GateLabHostWorkspaceEnvelope | null): { host: GateLabHostAdapter; writes: Write[] } {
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

let root: Root;
let container: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  seen.workspace = null;
  seen.samples = [];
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
const tab = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === label)!;

async function mount(host: GateLabHostAdapter): Promise<void> {
  await act(async () => {
    root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  await settle();
}
async function openLayout(): Promise<void> {
  await act(async () => { tab("Layout").click(); });
  await settle();
  await settle();
}
async function saveToSce(): Promise<void> {
  await act(async () => { button("Save to SCE").click(); });
  await settle();
}
function remount(): void {
  act(() => root.unmount());
  root = createRoot(container);
  seen.workspace = null;
  seen.samples = [];
}
const items = (workspace: unknown): LayoutItem[] => (workspace as LayoutWorkspace).sheets.flatMap((sheet) => sheet.items);

/** Session 1: the blocks placed on the Layout and saved to the SCE; the workspace JSON it wrote. */
async function savedWithBlocks(): Promise<string> {
  const first = hostWith(legacyWorkspace);
  await mount(first.host);
  expect(container.textContent).toContain("CD4_positive");
  await openLayout();
  await act(async () => { button("Place the blocks").click(); });
  await settle();
  await saveToSce();
  const explicit = first.writes.filter((w) => w.reason === "explicit");
  expect(explicit).toHaveLength(1);
  const json = explicit[0].workspaceJson;
  expect(items(JSON.parse(json).layout).map((item) => item.recipe.kind)).toEqual(["strategy", "biplot", "proportions"]);
  return json;
}

describe("the Layout saved to the SCE", () => {
  it("comes back on reopening, drawn for the samples it was placed for, and a save after reopening keeps it", async () => {
    const savedJson = await savedWithBlocks();
    // The sheets as saved, with the defaults any reading of them fills in.
    const savedLayout = normalizeLayoutWorkspace(JSON.parse(savedJson).layout);
    remount();

    const second = hostWith({ contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: savedJson });
    await mount(second.host);
    expect(container.textContent).toContain("Restored 1 gate");
    await openLayout();

    const restored = items(seen.workspace);
    expect(restored.map((item) => item.id)).toEqual(["block-strategy", "block-plot", "block-chart"]);
    const nameOf = (id: string) => seen.samples.find((sample) => sample.id === id)?.name;
    const [strategy, plot, chart] = restored.map((item) => item.recipe);
    expect(strategy).toMatchObject({ kind: "strategy", populationId: "pop-cd4" });
    expect(strategy.kind === "strategy" && nameOf(strategy.sampleId)).toBe("D2");
    expect(plot.kind === "biplot" && [nameOf(plot.sampleId), ...(plot.pool?.sampleIds ?? []).map(nameOf)]).toEqual(["D1", "D1", "D2"]);
    expect(chart.kind === "proportions" && chart.settings.files.map(nameOf)).toEqual(["D1", "D2"]);
    // The first axis fit after opening marks the workspace edited, so the reopened object is
    // autosaved unasked; that write, and a Save to SCE, carry the Layout as it was saved.
    await settle(1400);
    const autosaved = second.writes.filter((w) => w.reason === "autosave");
    for (const write of autosaved) expect(JSON.parse(write.workspaceJson).layout).toEqual(savedLayout);

    await saveToSce();
    const resaved = second.writes.filter((w) => w.reason === "explicit");
    expect(resaved).toHaveLength(1);
    expect(JSON.parse(resaved[0].workspaceJson).layout).toEqual(savedLayout);
  });

  it("opens on the new sheet when the saved workspace has no Layout or a malformed one", async () => {
    const savedJson = await savedWithBlocks();
    for (const layout of [undefined, "not a layout", { sheets: [42, null] }]) {
      remount();
      const workspace = { ...JSON.parse(savedJson), layout };
      const host = hostWith({ contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: JSON.stringify(workspace) });
      await mount(host.host);
      expect(container.textContent).toContain("Restored 1 gate");
      await openLayout();
      const sheets = (seen.workspace as LayoutWorkspace).sheets;
      expect(sheets).toHaveLength(1);
      expect(sheets[0].items).toEqual([]);
    }
  });
});
