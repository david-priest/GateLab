// @vitest-environment jsdom

// H-D2: a compensated layer the R host computed from one assay is not installed beside another.
// After an Apply on counts, choosing compcounts (compensated already) in the header used to install
// R's layer, computed from counts, beside it: Original was compcounts and Compensated a layer of
// other values. Now the switch leaves the layer out and says so, naming both assays. The layer's
// binding is kept aside and installed again when counts is drawn, on Original: the assay picked is
// drawn as it is, with Compensated one click away (David, 2026-12-16). Until the user edits the
// gating, every save writes the binding as the user left it before the switch, so a switch alone
// never stores the file as uncompensated (the first version of this change dropped the binding,
// and the next save wrote the file uncompensated). A launch installs the saved layer as saved.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import {
  GATELAB_HOST_COMPENSATION_CONTRACT_VERSION,
  type GateLabHostCompensationApplyRequest,
  type GateLabHostCompensationApplyResult,
  type GateLabHostCompensationPort,
} from "./host/compensationContract";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

const linear = (id: string, role: "counts" | "compensated") =>
  ({ id, label: id, role, coordinateSpace: "linear" as const, revision: 0, encoding: "channel-major-float32-le" as const });

const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce",
  label: "Hosted SCE",
  instrument: "cytof",
  eventCount: 3,
  channels: [
    { id: "CD45", label: "CD45", pnn: "Y89Di", pns: "CD45" },
    { id: "Barcode", label: "Barcode", pnn: "In113Di", pns: "Barcode" },
  ],
  assays: [
    linear("counts", "counts"),
    linear("compcounts", "compensated"),
    linear("gatelab_compensated", "compensated"),
    { id: "exprs", label: "exprs", role: "transformed", coordinateSpace: "display", revision: 0, encoding: "channel-major-float32-le", displayCofactor: 5, displayCofactorStated: true },
  ],
  defaultAssayId: "counts",
  compensationMatrix: {
    kind: "cytof-spillover",
    name: "metadata(sce)$spillover",
    sourceChannels: ["Y89Di", "In113Di"],
    receiverChannels: ["Y89Di", "In113Di"],
    matrix: [[1, 0.1], [0.05, 1]],
  },
  samples: [{
    id: "sample-0", label: "D1", eventCount: 3, metadata: { donor: "D1" },
    assayByteLength: 24, eventIndexEncoding: "uint32-le", eventIndexByteLength: 12,
  }],
};

// Channel-major, Y89Di then In113Di. compcounts and R's output stand in for compensated values.
const values: Record<string, Float32Array> = {
  counts: new Float32Array([100, 200, 300, 1000, 2000, 3000]),
  compcounts: new Float32Array([90, 180, 270, 995, 1990, 2985]),
  exprs: new Float32Array([100, 200, 300, 1000, 2000, 3000].map((value) => Math.asinh(value / 5))),
};
const rOutput = new Float32Array([95, 190, 285, 990, 1980, 2970]);
values.gatelab_compensated = rOutput;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(ms = 30): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

interface Mounted {
  applied: { current: GateLabHostCompensationApplyResult | null };
  writeWorkspace: ReturnType<typeof vi.fn>;
  /** How many times a stored layer's values were read. */
  storedReads: { count: number };
}

async function mountHost(
  saved: string | null,
  applied: Mounted["applied"] = { current: null },
  { peek = false }: { peek?: boolean } = {},
): Promise<Mounted> {
  const storedReads = { count: 0 };
  const compensation: GateLabHostCompensationPort = {
    async applyProfile(request: GateLabHostCompensationApplyRequest) {
      applied.current = {
        application: {
          contractVersion: GATELAB_HOST_COMPENSATION_CONTRACT_VERSION,
          datasetId: "sce",
          profile: request.profile,
          sourceAssayId: request.targets[0].sourceAssayId,
          execution: "computed",
          outputAssay: { ...linear("gatelab_compensated", "compensated"), revision: 1 },
          targetSampleIds: ["sample-0"],
          activeSampleIds: ["sample-0"],
          appliedAt: "2026-12-15T00:00:00.000Z",
        },
        targets: [{ sampleId: "sample-0", eventCount: 3, assayPayload: bufferOf(rOutput) }],
      };
      return applied.current;
    },
    async adoptExistingAssay() { throw new Error("not used"); },
    async readStoredApplication(_datasetId, profileId) {
      if (applied.current?.application.profile.profileId !== profileId) return null;
      storedReads.count++;
      return applied.current;
    },
    // As GateLabR's Shiny host: what the layer was computed from, without its values.
    ...(peek ? {
      async readStoredApplicationSource(_datasetId: string, profileId: string) {
        const current = applied.current;
        return current?.application.profile.profileId === profileId
          ? { sourceAssayId: current.application.sourceAssayId, outputAssayId: current.application.outputAssay.id }
          : null;
      },
    } : {}),
  };
  const writeWorkspace = vi.fn(async (request: { expectedRevision: number; clientRevision: number; workspaceJson: string }) => ({
    revision: request.expectedRevision + 1, clientRevision: request.clientRevision, savedAt: "2026-12-15T00:00:00Z",
  }));
  const host: GateLabHostAdapter = {
    contractVersion: GATELAB_HOST_CONTRACT_VERSION,
    id: "test-r-host", kind: "r-sce", label: "Test R host",
    capabilities: {
      dataSources: { fcsFiles: false, singleCellExperiment: true },
      dataModel: { multipleAssays: true, sampleMetadata: true, writeBackColumns: true },
      persistence: { workspaceFiles: false, hostObject: true, fileSystemAccess: false, directoryAccess: false },
      compute: { location: "host" },
    },
    datasets: {
      async listDatasets() { return [dataset]; },
      async readAssay(_datasetId, _sampleId, assayId) { return bufferOf(values[assayId]); },
      async readEventIndex() { return bufferOf(new Uint32Array([0, 1, 2])); },
    },
    workspaces: {
      async readWorkspace() {
        return saved === null ? null : { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: saved };
      },
      writeWorkspace,
    },
    compensation,
  };
  act(() => root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>));
  await settle();
  return { applied, writeWorkspace, storedReads };
}

const assaySelect = () => container.querySelector<HTMLSelectElement>('select[aria-label="Active assay layer for all tabs"]')!;
const options = () => [...assaySelect().options].map((option) => option.value);

async function choose(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(assaySelect(), value);
    assaySelect().dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(60);
}

async function applyOfferedMatrix(): Promise<void> {
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    .find((candidate) => candidate.textContent?.trim() === "Compensation")!;
  await act(async () => { tab.click(); });
  // The tab is loaded on first visit.
  for (let attempt = 0; attempt < 100 && !container.querySelector('input[aria-label="Choose CyTOF spillover matrix"]'); attempt++) await settle(50);
  const matrixText = ["channel,Y89Di,In113Di", "Y89Di,1,0.1", "In113Di,0.05,1"].join("\n");
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Choose CyTOF spillover matrix"]')!;
  const file = new File([matrixText], "spillover.csv", { type: "text/csv" });
  if (typeof file.text !== "function") Object.defineProperty(file, "text", { value: async () => matrixText });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const apply = [...container.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === "Apply NNLS compensation")!;
  await act(async () => { apply.click(); });
  await settle(60);
}

describe("a compensated layer R computed from one assay, beside another (H-D2)", () => {
  it("is not installed beside compcounts after an Apply on counts, and the notice names both assays", async () => {
    const { applied } = await mountHost(null);
    expect(assaySelect().value).toBe("assay:counts");
    await applyOfferedMatrix();
    expect(applied.current?.application.sourceAssayId).toBe("counts");
    expect(assaySelect().value).toBe("compensated");

    await choose("assay:compcounts");
    expect(assaySelect().value).toBe("assay:compcounts");
    // No compensated layer beside compcounts: R's layer was computed from counts.
    expect(options()).not.toContain("compensated");
    const notice = container.querySelector(".gl-error")?.textContent ?? "";
    expect(notice).toMatch(/gatelab_compensated[\s\S]*computed from counts, not from compcounts[\s\S]*not installed beside compcounts/);
    expect(notice).toContain("D1 is on Original");
    expect(notice).toContain("comes back when counts is drawn again");
    expect(container.textContent).not.toContain("Restored 1 compensated SCE assay");

    // Drawing counts again draws counts as they are, with the layer back as a choice, and the
    // notice that named it is gone.
    await choose("assay:counts");
    expect(assaySelect().value).toBe("assay:counts");
    expect(options()).toContain("compensated");
    expect(container.querySelector(".gl-error")).toBeNull();
    await choose("compensated");
    expect(assaySelect().value).toBe("compensated");
  });

  it("is installed again when the assay it was computed from is drawn again", async () => {
    await mountHost(null);
    await applyOfferedMatrix();
    await choose("assay:exprs");
    expect(options()).not.toContain("compensated");
    await choose("assay:counts");
    expect(options()).toContain("compensated");
    // Counts as they are, the layer offered.
    expect(assaySelect().value).toBe("assay:counts");
    expect(container.querySelector(".gl-error")).toBeNull();
    expect(container.textContent).toContain("Restored 1 compensated SCE assay");
  });

  async function saveToSce(mounted: Mounted): Promise<Record<string, any>> {
    const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Save to SCE"))!;
    await act(async () => { save.click(); });
    await settle();
    return JSON.parse(mounted.writeWorkspace.mock.calls.at(-1)![0].workspaceJson);
  }

  async function relaunch(saved: Record<string, unknown>, applied: Mounted["applied"], peek = false): Promise<Mounted> {
    act(() => root.unmount());
    root = createRoot(container);
    return mountHost(JSON.stringify(saved), applied, { peek });
  }

  const bindingsWritten = (mounted: Mounted, from = 0) =>
    mounted.writeWorkspace.mock.calls.slice(from).map(([request]) => JSON.parse(request.workspaceJson).samples[0].assay);

  it("draws counts as they are after gatelab_compensated, keeps the saved binding until a gating edit, and restores it on Compensated", async () => {
    const first = await mountHost(null);
    await applyOfferedMatrix();
    const original = await saveToSce(first);
    expect(original.samples[0].assay.activeLayer).toBe("compensated");
    expect(original.samples[0].assay.compensatedLayer).not.toBeNull();

    // A gated population, so that the gating can be edited: the workspace relaunched on counts
    // opens on its compensated layer, as saved.
    const [x, y] = Object.keys(original.hostedChannelTransforms);
    const rootId = original.gating.root_population_id;
    const gated = {
      ...original,
      gating: {
        ...original.gating,
        gates: { g1: { gate_id: "g1", name: "High", gate_type: "rectangle", x_channel: x, y_channel: y, vertices: [[0, 0], [10000, 10000]], color: "#000000", label_offset: null } },
        gate_order: ["g1"],
        populations: {
          ...original.gating.populations,
          [rootId]: { ...original.gating.populations[rootId], children: ["p1"] },
          p1: { population_id: "p1", name: "High", gate_refs: [{ gate_id: "g1", include: true }], gate_logic: "and", parent_id: rootId, children: [], event_count: null, percent_of_parent: null },
        },
      },
    };
    const second = await relaunch(gated, first.applied);
    expect(assaySelect().value).toBe("compensated");
    const writesBefore = second.writeWorkspace.mock.calls.length;

    await choose("assay:gatelab_compensated");
    expect(options()).not.toContain("compensated");
    await choose("assay:counts");
    // The assay picked, as it is; the layer offered.
    expect(assaySelect().value).toBe("assay:counts");
    expect(options()).toContain("compensated");
    // Every save since the relaunch (autosaves included) and one made now write the binding as saved.
    const now = await saveToSce(second);
    expect(now.hostedAssayId).toBe("counts");
    for (const binding of bindingsWritten(second, writesBefore)) expect(binding).toEqual(original.samples[0].assay);

    // Compensated restores the layer.
    await choose("compensated");
    expect(assaySelect().value).toBe("compensated");
    await choose("assay:counts");
    expect(assaySelect().value).toBe("assay:counts");

    // The user picked counts as they are and edits the gating: from then on a save writes their choice.
    const label = container.querySelector<HTMLElement>('.pop-row[data-pop-id="p1"] .pop-row-name')!;
    await act(async () => { label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    const input = container.querySelector<HTMLInputElement>(".pop-row-name-input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "High_raw");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await settle();
    const edited = await saveToSce(second);
    expect(edited.gating.populations.p1.name).toBe("High_raw");
    expect(edited.samples[0].assay).toEqual({ ...original.samples[0].assay, activeLayer: "original" });
  });

  it("relaunches on the compensated layer after a switch and back with no gating edit", async () => {
    const first = await mountHost(null);
    await applyOfferedMatrix();
    await choose("assay:gatelab_compensated");
    await choose("assay:counts");
    const saved = await saveToSce(first);
    expect(saved.samples[0].assay.activeLayer).toBe("compensated");
    await relaunch(saved, first.applied);
    expect(assaySelect().value).toBe("compensated");
    expect(container.querySelector(".gl-error")).toBeNull();
  });

  it("opens a workspace saved while another assay was drawn with the layer kept aside, not refused", async () => {
    const first = await mountHost(null);
    await applyOfferedMatrix();
    const savedJson = await saveToSce(first);
    expect(savedJson.hostedAssayId).toBe("counts");
    expect(savedJson.samples[0].assay.compensatedLayer).not.toBeNull();

    // The same workspace as a session could save it: drawn on compcounts, bound to the layer
    // computed from counts.
    const second = await relaunch({ ...savedJson, hostedAssayId: "compcounts" }, first.applied);
    expect(assaySelect().value).toBe("assay:compcounts");
    // Not installed beside compcounts, and said; not refused.
    expect(options()).not.toContain("compensated");
    expect(container.textContent).not.toMatch(/could not be restored/);
    expect(container.querySelector(".gl-error")?.textContent ?? "").toMatch(/computed from counts, not from compcounts[\s\S]*comes back when counts is drawn again/);
    // A save before counts is drawn keeps the binding as it was.
    expect((await saveToSce(second)).samples[0].assay).toEqual(savedJson.samples[0].assay);

    await choose("assay:counts");
    expect(assaySelect().value).toBe("assay:counts");
    expect(options()).toContain("compensated");
    expect(container.querySelector(".gl-error")).toBeNull();
  });

  it("does not read a layer's values when the host says it was computed from another assay than the one drawn", async () => {
    const first = await mountHost(null, { current: null }, { peek: true });
    await applyOfferedMatrix();
    const before = first.storedReads.count;
    await choose("assay:compcounts");
    expect(options()).not.toContain("compensated");
    expect(first.storedReads.count).toBe(before);
    await choose("assay:counts");
    expect(assaySelect().value).toBe("assay:counts");
    expect(options()).toContain("compensated");
    expect(first.storedReads.count).toBe(before + 1);

    // And at launch, on a workspace saved while compcounts was drawn.
    const savedJson = await saveToSce(first);
    const second = await relaunch({ ...savedJson, hostedAssayId: "compcounts" }, first.applied, true);
    expect(options()).not.toContain("compensated");
    expect(second.storedReads.count).toBe(0);
  });
});
