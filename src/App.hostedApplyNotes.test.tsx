// @vitest-environment jsdom

// H-D4, GateLab's half: what the R host says about an Apply (GateLabHostCompensationApplyResult.notes)
// is shown beside the Apply result in the Compensation tab, as the host wrote it. For CyTOF counts
// that may be compensated in place, GateLabR refuses the Apply instead of sending a note
// (App.hostedApplyRefusal.test.tsx); flow Applies still carry notes. The host here is a fake that
// returns the notes.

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
  type GateLabHostCompensationPort,
} from "./host/compensationContract";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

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
  assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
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

// Channel-major: Y89Di then In113Di.
const counts = new Float32Array([100, 200, 300, 1000, 2000, 3000]);
const NOTE = "counts has no stated role, and metadata(sce)$spillover holds a matrix: its values may already be compensated.";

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

function mountHost(notes: readonly string[] | undefined): { applyProfile: ReturnType<typeof vi.fn> } {
  const applyProfile = vi.fn(async (request: GateLabHostCompensationApplyRequest) => ({
    application: {
      contractVersion: GATELAB_HOST_COMPENSATION_CONTRACT_VERSION,
      datasetId: "sce",
      profile: request.profile,
      sourceAssayId: "counts",
      execution: "computed" as const,
      outputAssay: { id: "gatelab_compensated", label: "gatelab_compensated", role: "compensated" as const, coordinateSpace: "linear" as const, revision: 1, encoding: "channel-major-float32-le" as const },
      targetSampleIds: ["sample-0"],
      activeSampleIds: ["sample-0"],
      appliedAt: "2026-12-15T00:00:00.000Z",
    },
    targets: [{ sampleId: "sample-0", eventCount: 3, assayPayload: bufferOf(counts) }],
    ...(notes ? { notes } : {}),
  }));
  const compensation: GateLabHostCompensationPort = {
    applyProfile: applyProfile as unknown as GateLabHostCompensationPort["applyProfile"],
    async adoptExistingAssay() { throw new Error("not used"); },
    async readStoredApplication() { return null; },
  };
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
      async readAssay() { return bufferOf(counts); },
      async readEventIndex() { return bufferOf(new Uint32Array([0, 1, 2])); },
    },
    compensation,
  };
  act(() => root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>));
  return { applyProfile };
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
  expect(apply.disabled).toBe(false);
  await act(async () => { apply.click(); });
  await settle(60);
}

describe("the R host's notes on an Apply (H-D4)", () => {
  it("are shown beside the Apply result, each as the host wrote it", async () => {
    const { applyProfile } = mountHost([NOTE, "A second note."]);
    await settle();
    await applyOfferedMatrix();
    expect(applyProfile).toHaveBeenCalledTimes(1);
    const shown = [...container.querySelectorAll(".gl-comp-host-note")].map((node) => node.textContent);
    expect(shown).toEqual([NOTE, "A second note."]);
    // Beside the result: after the tab's own message saying what was applied.
    const result = container.querySelector(".gl-comp-status:not(.gl-comp-host-note)")!;
    expect(result.textContent).toContain("Applied");
    expect(result.compareDocumentPosition(container.querySelector(".gl-comp-host-note")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("are absent when the host sends none", async () => {
    mountHost(undefined);
    await settle();
    await applyOfferedMatrix();
    expect(container.querySelector(".gl-comp-host-note")).toBeNull();
    expect(container.textContent).toContain("Applied");
  });
});
