// @vitest-environment jsdom

// H-D1: the hosted open never set the CyTOF cofactor a workspace saved for its samples. A CyTOF
// compensated layer is bound to the cofactor it was applied at, so a layer R computed while the
// samples were at cofactor 10 failed to restore ("Saved compensation identity changed") and the
// plots reopened at 5. The workspace here is the one an Apply at cofactor 10 saves: GateLab saved
// at cofactor 5, its cofactor and its binding's put to 10 (a hosted session reaches 10 only through
// a Gating-ML import).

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
}

async function mountHost(saved: string | null, applied: Mounted["applied"] = { current: null }): Promise<Mounted> {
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
      return applied.current?.application.profile.profileId === profileId ? applied.current : null;
    },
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
  return { applied, writeWorkspace };
}

const assaySelect = () => container.querySelector<HTMLSelectElement>('select[aria-label="Active assay layer for all tabs"]')!;
const options = () => [...assaySelect().options].map((option) => option.value);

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

describe("a CyTOF layer R computed at cofactor 10 (H-D1)", () => {
  it("is restored on reopening, with the samples at the saved cofactor", async () => {
    const first = await mountHost(null);
    await applyOfferedMatrix();
    const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Save to SCE"))!;
    await act(async () => { save.click(); });
    await settle();
    const savedJson = JSON.parse(first.writeWorkspace.mock.calls.at(-1)![0].workspaceJson);
    const layer = savedJson.samples[0].assay.compensatedLayer;
    expect(savedJson.samples[0].cytofCofactor).toBe(5);
    expect(layer.transformBinding).toEqual({ kind: "cytof-asinh", cofactor: 5 });
    savedJson.samples[0].cytofCofactor = 10;
    layer.transformBinding = { kind: "cytof-asinh", cofactor: 10 };
    act(() => root.unmount());
    root = createRoot(container);

    await mountHost(JSON.stringify(savedJson), first.applied);
    await settle(60);
    expect(container.textContent).not.toContain("Saved compensation identity changed");
    expect(container.textContent).not.toContain("could not be restored");
    expect(assaySelect().value).toBe("compensated");
    expect(options()).toContain("compensated");
  });
});
