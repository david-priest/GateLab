// @vitest-environment jsdom
//
// What a workspace saved to the SCE brings back when the app is opened on the object again, beyond
// the gates: the sample metadata typed in the app, the division profiles, the channels GateLab
// computed, the biexponential axes, the channel names, the pane widths, and the views' sample ids when the object was reopened under another
// R name. Each case
// saves through the app, edits the saved JSON where the app has no control to set the state from
// a test, reopens on it and reads what the next Save to SCE writes. Synthetic samples D1 and D2
// (treated, control) and a synthetic population CD4_positive; no real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import type { GateLabHostWorkspaceEnvelope } from "./host/workspaceContract";
import type { LayoutItem, LayoutWorkspace } from "./engine/layout";
import { BASE_PROPORTIONS_SETTINGS } from "./engine/proportionsSettings";
import { encodeDerivedChannel } from "./engine/derivedChannels";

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
// pooling D1 and D2, and a Plotting chart block over both.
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

/** The synthetic object, under the dataset id its R name gives it. */
function datasetNamed(id: string, overrides: Partial<GateLabHostDatasetDescriptor> = {}): GateLabHostDatasetDescriptor {
  return {
    contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
    id,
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
    ...overrides,
  };
}

// A GateLabR workspace with one gate and the population it makes.
const legacyWorkspace: GateLabHostWorkspaceEnvelope = {
  contractVersion: 1,
  datasetId: "sce-first",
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

function hostWith(dataset: GateLabHostDatasetDescriptor, envelope: GateLabHostWorkspaceEnvelope | null): { host: GateLabHostAdapter; writes: Write[] } {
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
async function openTab(label: string): Promise<void> {
  await act(async () => { tab(label).click(); });
  await settle();
  await settle();
}
async function saveToSce(writes: Write[]): Promise<Record<string, unknown>> {
  await act(async () => { button("Save to SCE").click(); });
  await settle();
  const explicit = writes.filter((w) => w.reason === "explicit");
  expect(explicit.length).toBeGreaterThan(0);
  return JSON.parse(explicit.at(-1)!.workspaceJson) as Record<string, unknown>;
}
function remount(): void {
  act(() => root.unmount());
  root = createRoot(container);
  seen.workspace = null;
  seen.samples = [];
}
const items = (workspace: unknown): LayoutItem[] => (workspace as LayoutWorkspace).sheets.flatMap((sheet) => sheet.items);

/** Session 1 on the object named first: the Layout blocks placed and saved to it; the JSON written. */
async function savedWithBlocks(): Promise<Record<string, unknown>> {
  const first = hostWith(datasetNamed("sce-first"), legacyWorkspace);
  await mount(first.host);
  expect(container.textContent).toContain("CD4_positive");
  await openTab("Layout");
  await act(async () => { button("Place the blocks").click(); });
  await settle();
  return saveToSce(first.writes);
}

/** Reopen on `json`, the object named `datasetId`; the dataset is the synthetic one otherwise. */
async function reopen(json: Record<string, unknown>, dataset: GateLabHostDatasetDescriptor): Promise<{ writes: Write[] }> {
  remount();
  const second = hostWith(dataset, { contractVersion: 1, datasetId: dataset.id, sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: JSON.stringify(json) });
  await mount(second.host);
  expect(container.textContent).toContain("Restored 1 gate");
  return { writes: second.writes };
}

describe("an SCE reopened under another R name", () => {
  it("draws the saved Layout, Plotting charts and trees for the same samples under their new ids", async () => {
    const saved = await savedWithBlocks();
    const [d1, d2] = ["sce-first:sample-0", "sce-first:sample-1"];
    // Two Plotting charts over both samples, the second not the one shown.
    saved.plottingCharts = {
      activeId: "chart-1",
      charts: [
        { id: "chart-1", name: "Chart 1", plotting: { "prop.files": [d1, d2] } },
        { id: "chart-2", name: "Chart 2", plotting: { "prop.files": [d2] } },
      ],
    };
    const { writes } = await reopen(saved, datasetNamed("sce-renamed"));
    await openTab("Layout");
    const nameOf = (id: string) => seen.samples.find((sample) => sample.id === id)?.name;
    expect(seen.samples.map(({ id }) => id)).toEqual(["sce-renamed:sample-0", "sce-renamed:sample-1"]);
    const [strategy, plot, chart] = items(seen.workspace).map((item) => item.recipe);
    expect(strategy.kind === "strategy" && nameOf(strategy.sampleId)).toBe("D2");
    expect(plot.kind === "biplot" && [nameOf(plot.sampleId), ...(plot.pool?.sampleIds ?? []).map(nameOf)]).toEqual(["D1", "D1", "D2"]);
    expect(chart.kind === "proportions" && chart.settings.files.map(nameOf)).toEqual(["D1", "D2"]);

    const resaved = await saveToSce(writes);
    const charts = (resaved.plottingCharts as { charts: { id: string; plotting: Record<string, unknown> }[] }).charts;
    expect(charts.map((c) => c.plotting["prop.files"])).toEqual([
      ["sce-renamed:sample-0", "sce-renamed:sample-1"],
      ["sce-renamed:sample-1"],
    ]);
    expect(JSON.stringify(resaved)).not.toContain("sce-first:");
  });
});

type SavedSample = Record<string, unknown> & { metadata?: Record<string, string> };
const savedSamples = (json: Record<string, unknown>) => json.samples as SavedSample[];

describe("sample metadata saved to the SCE", () => {
  it("takes the object's colData columns from the object and restores the columns only the workspace held", async () => {
    const saved = await savedWithBlocks();
    const [d1, d2] = savedSamples(saved);
    // condition is colData's and was changed in the app; batch was typed in the Metadata tab.
    d1.metadata = { ...d1.metadata, condition: "edited", batch: "B1" };
    d2.metadata = { ...d2.metadata, condition: "edited", batch: "B2" };
    saved.metadataColumns = [{ name: "sample_id" }, { name: "condition" }, { name: "batch", levels: ["B2", "B1"] }];
    const { writes } = await reopen(saved, datasetNamed("sce-first"));
    const resaved = await saveToSce(writes);
    expect(savedSamples(resaved).map(({ metadata }) => [metadata?.condition, metadata?.batch])).toEqual([["treated", "B1"], ["control", "B2"]]);
    expect(resaved.metadataColumns).toEqual([{ name: "sample_id" }, { name: "condition" }, { name: "batch", levels: ["B2", "B1"] }]);
  });
});

describe("per-sample state and the panes saved to the SCE", () => {
  it("restores the division profiles", async () => {
    const saved = await savedWithBlocks();
    const division = { channelKey: "CD3", boundaries: [12, 24], n: 2, colName: "division", coordinateBindingKey: "binding-cd3", populationId: "root" };
    savedSamples(saved)[0].division = division;
    const { writes } = await reopen(saved, datasetNamed("sce-first"));
    const [r1, r2] = savedSamples(await saveToSce(writes));
    expect(r1.division).toEqual(division);
    expect(r2.division).toBeUndefined();
  });

  it("restores the channels GateLab computed, leaving out one that does not fit the sample", async () => {
    const saved = await savedWithBlocks();
    const [d1, d2] = savedSamples(saved);
    // One derived channel that fits D1's two cells, and one saved for D2 with too many values.
    const imageSet = encodeDerivedChannel({ name: "Image set: picked", feature: "ImageSet", range: 2, values: new Uint8Array([1, 0]) });
    d1.derived = [imageSet];
    d2.derived = [encodeDerivedChannel({ name: "Image set: picked", feature: "ImageSet", range: 2, values: new Uint8Array([1, 0, 1]) })];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { writes } = await reopen(saved, datasetNamed("sce-first"));
    const [r1, r2] = savedSamples(await saveToSce(writes));
    expect(r1.derived).toEqual([imageSet]);
    expect(r2.derived).toBeUndefined();
    expect(warn.mock.calls.some(([message]) => String(message).startsWith("D2:"))).toBe(true);
  });

  it("restores the pane widths", async () => {
    const saved = await savedWithBlocks();
    (saved.display as Record<string, unknown>).paneWidths = { left: 333, right: 444 };
    const { writes } = await reopen(saved, datasetNamed("sce-first"));
    const resaved = await saveToSce(writes);
    expect((resaved.display as Record<string, unknown>).paneWidths).toEqual({ left: 333, right: 444 });
  });
});

/** A flow object, its fluorescence channels CD3 and CD4; `channels` overrides what rowData says of them. */
function flowDataset(channels: Partial<GateLabHostDatasetDescriptor["channels"][number]>[] = []): GateLabHostDatasetDescriptor {
  const base = datasetNamed("sce-flow", { instrument: "flow" });
  return {
    ...base,
    channels: [
      { id: "CD3", label: "CD3", pnn: "FITC-A", pns: "CD3", ...channels[0] },
      { id: "CD4", label: "CD4", pnn: "PE-A", pns: "CD4", ...channels[1] },
    ],
  };
}

/** Session 1 on a flow object with no workspace: what Save to SCE writes. */
async function savedFlow(dataset: GateLabHostDatasetDescriptor): Promise<Record<string, unknown>> {
  const first = hostWith(dataset, null);
  await mount(first.host);
  return saveToSce(first.writes);
}

async function reopenFlow(json: Record<string, unknown>, dataset: GateLabHostDatasetDescriptor): Promise<Record<string, unknown>> {
  remount();
  const second = hostWith(dataset, { contractVersion: 1, datasetId: dataset.id, sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: JSON.stringify(json) });
  await mount(second.host);
  expect(container.textContent).toContain("Restored 0 gates");
  return saveToSce(second.writes);
}

describe("channel axes and names saved to the SCE", () => {
  const biex = (widthBasis: number) => ({ maxValue: 262144, pos: 4.5, neg: 0, widthBasis, channelRange: 4096 });

  it("restores the biexponential axes, over the object's own transform", async () => {
    // CD3 carries the object's biexponential; the workspace adjusted it. CD4 was set to one in the app.
    const dataset = flowDataset([{ transform: { kind: "biex", ...biex(-10) } }]);
    const saved = await savedFlow(dataset);
    for (const sample of savedSamples(saved)) {
      sample.fluorBiex = { CD3: biex(-50), CD4: biex(-100) };
      sample.fluorBiexRecorded = { CD3: biex(-10) };
    }
    const resaved = await reopenFlow(saved, dataset);
    for (const sample of savedSamples(resaved)) {
      expect(sample.fluorBiex).toEqual({ CD3: biex(-50), CD4: biex(-100) });
      // Recorded parameters are saved only where an axis was moved from them.
      expect(sample.fluorBiexRecorded).toEqual({ CD3: biex(-10) });
    }
  });

  it("restores the channel names the object does not set, and keeps the object's display names", async () => {
    const dataset = flowDataset([{ displayLabel: "CD3 (rowData)" }]);
    const saved = await savedFlow(dataset);
    for (const sample of savedSamples(saved)) sample.labels = { CD3: "CD3 typed", CD4: "CD4 typed" };
    const resaved = await reopenFlow(saved, dataset);
    for (const sample of savedSamples(resaved)) expect(sample.labels).toEqual({ CD3: "CD3 (rowData)", CD4: "CD4 typed" });
  });
});

describe("the view saved to the SCE", () => {
  const plotView = (populationId: string, xKey: string, yKey: string, histogram = false) =>
    ({ populationId, selectedPopulationIds: [], xKey, yKey, histogram, selectedGateId: null, selectedGateIds: [] });

  it("reopens on the tab, the single or pooled view, the selected files, the colour-by, the control, the size-by and the Gating plots it was saved with", async () => {
    const saved = await savedWithBlocks();
    // Saved under the object's first name: the selected file's and the control's ids are mapped like the views'.
    saved.viewState = {
      activeTab: "metadata",
      pooled: false,
      selectedSampleIds: ["sce-first:sample-1"],
      colourBy: { by: "channel", channel: "CD4", palette: "viridis", markerPalette: "magma", markerPower: 1.5 },
      control: { sampleId: "sce-first:sample-0", opacity: 0.6 },
      // A class of a colouring by objects or single-cell class; not one of a colouring by channel.
      sizeBy: { channel: "CD3", class: "2" },
      gatingPlots: {
        views: [plotView("root", "CD3", "CD4"), plotView("pop-cd4", "CD4", "CD3", true), plotView("gone", "CD9", "CD3")],
        selected: 0,
        side: 400,
      },
    };
    const { writes } = await reopen(saved, datasetNamed("sce-renamed"));
    expect(tab("Metadata").getAttribute("aria-selected")).toBe("true");
    expect(container.textContent).not.toContain("Pooled view");
    const resaved = await saveToSce(writes);
    await openTab("Gating");
    expect(container.querySelectorAll(".gl-plot-peer-cell")).toHaveLength(2);
    expect(resaved.viewState).toEqual({
      activeTab: "metadata",
      pooled: false,
      selectedSampleIds: ["sce-renamed:sample-1"],
      colourBy: { by: "channel", channel: "CD4", palette: "viridis", markerPalette: "magma", markerPower: 1.5 },
      control: { sampleId: "sce-renamed:sample-0", opacity: 0.6 },
      sizeBy: { channel: "CD3", class: "all" },
      gatingPlots: {
        // The third plot's population and channel are not in the workspace: the selected plot's stand in.
        views: [plotView("root", "CD3", "CD4"), plotView("pop-cd4", "CD4", "CD3", true), plotView("root", "CD3", "CD3")],
        selected: 0,
        side: 400,
      },
    });
  });

  it("leaves the control and the size-by at none where they name what the object does not have", async () => {
    const saved = await savedWithBlocks();
    saved.viewState = { control: { sampleId: "sce-first:sample-9", opacity: 0.6 }, sizeBy: { channel: "CD9", class: "1" } };
    const { writes } = await reopen(saved, datasetNamed("sce-first"));
    const resaved = await saveToSce(writes);
    expect(resaved.viewState).toMatchObject({ control: { sampleId: null, opacity: 0.3 }, sizeBy: { channel: null, class: "all" } });
  });

  it("opens as before on a workspace saved without a view, or with a malformed one", async () => {
    const saved = await savedWithBlocks();
    for (const viewState of [
      undefined,
      "not a view",
      { activeTab: 3, pooled: "yes", colourBy: { by: "nothing" }, control: { sampleId: 5, opacity: 0.6 }, sizeBy: { channel: "CD3", class: "x" }, gatingPlots: { views: [{}] } },
    ]) {
      const { writes } = await reopen({ ...saved, viewState }, datasetNamed("sce-first"));
      expect(tab("Gating").getAttribute("aria-selected")).toBe("true");
      // A mass cytometry object opens pooled.
      expect(container.textContent).toContain("Pooled view");
      const resaved = await saveToSce(writes);
      expect(resaved.viewState).toMatchObject({
        activeTab: "gating",
        pooled: true,
        colourBy: { by: "none" },
        control: { sampleId: null, opacity: 0.3 },
        sizeBy: { channel: null, class: "all" },
        gatingPlots: { selected: 0, side: null },
      });
      expect((resaved.viewState as { gatingPlots: { views: unknown[] } }).gatingPlots.views).toHaveLength(1);
    }
  });
});
