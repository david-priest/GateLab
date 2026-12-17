// @vitest-environment jsdom

// H-D3: after GateLabR's Apply the object holds gatelab_compensated beside an exprs that is still
// asinh(counts / 5), and the app opens on exprs, the host's default. The header now says that the
// drawn assay is not compensated and names the compensated assay the object holds.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";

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
    linear("gatelab_compensated", "compensated"),
    { id: "exprs", label: "exprs", role: "transformed", coordinateSpace: "display", revision: 0, encoding: "channel-major-float32-le", displayCofactor: 5, displayCofactorStated: true },
  ],
  defaultAssayId: "exprs",
  samples: [{
    id: "sample-0", label: "D1", eventCount: 3, metadata: { donor: "D1" },
    assayByteLength: 24, eventIndexEncoding: "uint32-le", eventIndexByteLength: 12,
  }],
};

const counts = [100, 200, 300, 1000, 2000, 3000];
const values: Record<string, Float32Array> = {
  counts: new Float32Array(counts),
  gatelab_compensated: new Float32Array([95, 190, 285, 990, 1980, 2970]),
  exprs: new Float32Array(counts.map((value) => Math.asinh(value / 5))),
};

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

const note = () => container.querySelector(".gl-header-assay-note")?.textContent ?? null;
const assaySelect = () => container.querySelector<HTMLSelectElement>('select[aria-label="Active assay layer for all tabs"]')!;

describe("the header beside an uncompensated assay (H-D3)", () => {
  it("names the compensated assay the object holds while exprs or counts is drawn, and says nothing on it", async () => {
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
    };
    act(() => root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>));
    await settle();
    expect(assaySelect().value).toBe("assay:exprs");
    expect(note()).toBe("exprs is not compensated; the SCE also holds the compensated assay gatelab_compensated.");

    for (const [assay, expected] of [
      ["gatelab_compensated", null],
      ["counts", "counts is not compensated; the SCE also holds the compensated assay gatelab_compensated."],
    ] as const) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(assaySelect(), `assay:${assay}`);
        assaySelect().dispatchEvent(new Event("change", { bubbles: true }));
      });
      await settle(60);
      expect(assaySelect().value).toBe(`assay:${assay}`);
      expect(note()).toBe(expected);
    }
  });
});
