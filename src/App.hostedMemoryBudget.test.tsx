// @vitest-environment jsdom
//
// An R host's object whose events need more memory than one tab should hold: GateLab says so when
// it opens, asks before drawing another assay beside the one drawn, and when the browser refuses
// the memory for the new assay says so and keeps drawing the old one. A synthetic SCE declaring
// 30,000,000 events of 40 channels (9.6 GB of values and display copies, by the estimate), whose
// samples D1 and D2 hold 2 and 1 events.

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
vi.mock("./engine/workspaceHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspaceHistory")>();
  return {
    ...actual,
    listWorkspaceCheckpoints: vi.fn(async () => []),
    saveWorkspaceCheckpoint: vi.fn(async () => "saved"),
    requestPersistentWorkspaceHistory: vi.fn(async () => null),
  };
});

const CH = 40;
const events = { "sample-0": 2, "sample-1": 1 } as const;
const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce",
  label: "Synthetic SCE",
  instrument: "cytof",
  eventCount: 30_000_000,
  channels: Array.from({ length: CH }, (_, i) => ({ id: `M${i + 1}`, label: `M${i + 1}`, pnn: `X${101 + i}Di`, pns: `M${i + 1}` })),
  assays: [
    { id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 1, encoding: "channel-major-float32-le" },
    { id: "exprs", label: "exprs", role: "transformed", coordinateSpace: "display", revision: 1, encoding: "channel-major-float32-le", displayCofactor: 5, displayCofactorStated: true },
  ],
  defaultAssayId: "counts",
  samples: (["sample-0", "sample-1"] as const).map((id, i) => ({
    id, label: `D${i + 1}`, eventCount: events[id], metadata: {},
    assayByteLength: events[id] * CH * 4, eventIndexEncoding: "uint32-le" as const, eventIndexByteLength: events[id] * 4,
  })),
};

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => "00000000-0000-4000-8000-000000000001" });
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

async function settle(times = 6): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
const assaySelect = () => container.querySelector<HTMLSelectElement>('select[aria-label="Active assay layer for all tabs"]')!;
async function chooseAssay(id: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(assaySelect(), `assay:${id}`);
    assaySelect().dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}
const text = () => container.textContent?.replace(/\s+/g, " ") ?? "";

describe("an R object past the memory budget", () => {
  it("is named when it opens, asks before another assay is drawn, and keeps the drawn one when memory is refused", async () => {
    let refuseExprs = true;
    const readAssay = vi.fn(async (_datasetId: string, sampleId: string, assayId: string) => {
      if (assayId === "exprs" && refuseExprs) throw new RangeError("Array buffer allocation failed");
      const n = events[sampleId as keyof typeof events];
      return Float32Array.from({ length: n * CH }, (_, k) => (assayId === "exprs" ? Math.asinh((k + 1) / 5) : k + 1)).buffer;
    });
    const host = {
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
        readAssay,
        async readEventIndex(_datasetId: string, sampleId: string) {
          return sampleId === "sample-0" ? new Uint32Array([0, 2]).buffer : new Uint32Array([1]).buffer;
        },
      },
      workspaces: {
        async readWorkspace() { return null; },
        async writeWorkspace(request: { expectedRevision: number; clientRevision: number }) {
          return { revision: request.expectedRevision + 1, clientRevision: request.clientRevision, savedAt: "2026-12-14T00:00:00Z" };
        },
      },
    } as unknown as GateLabHostAdapter;
    await act(async () => {
      root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
    });
    await settle();
    expect(text()).toContain("Opening Synthetic SCE needs about 9.6 GB of memory for event values");
    expect(text()).toContain("Subset the SingleCellExperiment in R before opening it in GateLab");
    expect(assaySelect().value).toBe("assay:counts");
    const reads = readAssay.mock.calls.length;

    // Declined: nothing is read.
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await chooseAssay("exprs");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect((confirm.mock.calls[0] as unknown as [string])[0]).toMatch(/^Drawing exprs needs about 9\.6 GB of memory for event values\. That is more than/);
    expect(readAssay.mock.calls.length).toBe(reads);
    expect(text()).toContain("exprs was not drawn. Drawing exprs needs about 9.6 GB");
    expect(assaySelect().value).toBe("assay:counts");

    // Accepted, and the browser refuses the memory: counts stays drawn, and the app goes on.
    confirm.mockReturnValue(true);
    await chooseAssay("exprs");
    expect(text()).toContain("The browser could not give GateLab the memory for exprs (30,000,000 events of 40 channels). The drawn assay is unchanged.");
    expect(assaySelect().value).toBe("assay:counts");
    refuseExprs = false;
    await chooseAssay("exprs");
    expect(assaySelect().value).toBe("assay:exprs");
  });
});
