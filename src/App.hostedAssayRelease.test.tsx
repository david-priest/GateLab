// @vitest-environment jsdom
//
// Switching the R host's drawn assay replaces each sample. The figure tabs' prepared sources, kept
// by file id outside the tabs so that showing a tab again does not regate every file, still held
// the previous sample with every column of the assay drawn until then: at 3 million events by 40
// channels, 458 MiB and its display copies stayed in the page after the switch, until a figure tab
// prepared the file again. This holds that, after a switch, the cache keeps no sample of the
// previous assay, and that the figure tab then prepares the file from the new one. Synthetic
// samples D1 and D2 of an SCE with a counts and an exprs assay.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import { preparedFigureSourceSamples } from "./ui/useFigureSources";
import { ReleasedSampleError, Sample } from "./engine/sample";
import { CompensationManager } from "./engine/compensationManager";
import { writeFcs } from "./engine/fcsExport";

const fcsFile = (name: string) => new File([writeFcs(
  [Float32Array.from([100, 200, 300, 400]), Float32Array.from([10, 20, 30, 40])],
  [{ name: "FSC-A", desc: "" }, { name: "SSC-A", desc: "" }],
  { keywords: [["$FIL", name]] },
).slice()], name);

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

const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce",
  label: "Hosted SCE",
  instrument: "cytof",
  eventCount: 3,
  channels: [
    { id: "CD3", label: "CD3", pnn: "Nd142Di", pns: "CD3" },
    { id: "CD19", label: "CD19", pnn: "Eu151Di", pns: "CD19" },
  ],
  assays: [
    { id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 1, encoding: "channel-major-float32-le" },
    { id: "exprs", label: "exprs", role: "transformed", coordinateSpace: "display", revision: 1, encoding: "channel-major-float32-le", displayCofactor: 5, displayCofactorStated: true },
  ],
  defaultAssayId: "counts",
  samples: [
    { id: "sample-0", label: "D1", eventCount: 2, metadata: {}, assayByteLength: 16, eventIndexEncoding: "uint32-le", eventIndexByteLength: 8 },
    { id: "sample-1", label: "D2", eventCount: 1, metadata: {}, assayByteLength: 8, eventIndexEncoding: "uint32-le", eventIndexByteLength: 4 },
  ],
};
const counts = { "sample-0": [5, 10, 20, 25], "sample-1": [15, 30] } as const;
const bufferOf = (values: Float32Array | Uint32Array): ArrayBuffer =>
  values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let uuid = 0;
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
});

async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
async function goTab(name: string): Promise<void> {
  const tab = [...container.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent?.trim() === name)!;
  await act(async () => { tab.click(); });
  await settle(6);
}
async function drawAssay(id: string): Promise<void> {
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Active assay layer for all tabs"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, `assay:${id}`);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(6);
  expect(select.value).toBe(`assay:${id}`);
}

describe("switching the R host's drawn assay", () => {
  it("leaves no sample of the previous assay in the figure tabs' prepared sources", async () => {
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
        async readAssay(_datasetId, sampleId, assayId) {
          const values = counts[sampleId as keyof typeof counts];
          return bufferOf(Float32Array.from(values, (v) => (assayId === "exprs" ? Math.asinh(v / 5) : v)));
        },
        async readEventIndex(_datasetId, sampleId) {
          return sampleId === "sample-0" ? bufferOf(new Uint32Array([0, 2])) : bufferOf(new Uint32Array([1]));
        },
      },
      workspaces: {
        async readWorkspace() { return null; },
        async writeWorkspace(request: { expectedRevision: number; clientRevision: number }) {
          return { revision: request.expectedRevision + 1, clientRevision: request.clientRevision, savedAt: "2026-12-14T00:00:00Z" };
        },
      },
    } as GateLabHostAdapter;
    await act(async () => {
      root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
    });
    await settle(6);

    // The Illustration tab prepares both samples, drawn from counts.
    await goTab("Illustration");
    const before = preparedFigureSourceSamples();
    expect([...before.keys()].sort()).toEqual(["sce:sample-0", "sce:sample-1"]);
    expect([...before.values()].map((s) => s.hostedAssayId)).toEqual(["counts", "counts"]);
    await goTab("Gating");

    await drawAssay("exprs");
    // Nothing of counts is kept: neither sample object, nor any other.
    const after = preparedFigureSourceSamples();
    for (const old of before.values()) expect([...after.values()]).not.toContain(old);
    // The counts samples gave their memory back; anything still holding one is refused, by name.
    for (const old of before.values()) {
      expect(old.released).toBe(true);
      expect(() => old.displayColumn(0)).toThrow(ReleasedSampleError);
    }
    expect([...after.values()].every((s) => s.hostedAssayId === "exprs")).toBe(true);

    // Shown again, the tab prepares both samples from exprs.
    await goTab("Illustration");
    const again = preparedFigureSourceSamples();
    expect([...again.keys()].sort()).toEqual(["sce:sample-0", "sce:sample-1"]);
    expect([...again.values()].map((s) => s.hostedAssayId)).toEqual(["exprs", "exprs"]);
    expect([...again.values()].every((s) => !s.released)).toBe(true);
    expect(container.textContent).not.toContain("after its data were released");
  });
});

describe("removing a file from the workspace", () => {
  it("releases the removed file's sample and leaves the other file's, sharing nothing it needs", async () => {
    const released = vi.spyOn(Sample.prototype, "release");
    const invalidated = vi.spyOn(CompensationManager.prototype, "invalidateSample");
    await act(async () => { root.render(<App />); });
    const input = [...container.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]:not([data-role])')]
      .find((i) => !i.hasAttribute("webkitdirectory"))!;
    Object.defineProperty(input, "files", { configurable: true, value: [fcsFile("D1.fcs"), fcsFile("D2.fcs")] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    const click = async (label: string) => {
      const target = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
      await act(async () => { target.click(); });
      await settle(2);
    };
    await click("Manage files…");
    await act(async () => { container.querySelector<HTMLInputElement>('input[aria-label="Select D1.fcs for management"]')!.click(); });
    await click("Remove selected…");
    await click("Remove");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
    const removed = invalidated.mock.calls[0][0];
    expect(removed.released).toBe(true);
    expect(released.mock.contexts).toEqual([removed]);
    // D2 stays, and nothing used the released sample.
    expect(container.textContent).toContain("D2.fcs");
    expect(container.textContent).not.toContain("after its data were released");
  });
});
