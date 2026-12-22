// @vitest-environment jsdom
//
// The FACSChorus experiment that "Export FACSChorus experiment…" writes into belongs to the workspace
// it was chosen in (review finding U7, 2026-12-10). After New Workspace, an export must ask for the
// experiment again rather than write the new workspace's tree into the previous one's .cef. The
// setup is App.chorusExportViewedTree.test.tsx's. Synthetic files D1.fcs and D2.fcs and a synthetic
// gate Cells only.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const FSC = [10, 20, 30];
const SSC = [100, 200, 300];
// The first byte of a file picks the acquisition it is.
const IDENTITY: Record<number, Record<string, string>> = {
  1: { $TOT: "3", $BTIM: "10:00:00", $ETIM: "10:01:00", $DATE: "01-JAN-2024", GUID: "aaaaaaaa-0000-0000-0000-000000000001", $FIL: "D1.fcs" },
  2: { $TOT: "3", $BTIM: "15:30:00", $ETIM: "15:31:00", $DATE: "02-FEB-2024", GUID: "bbbbbbbb-0000-0000-0000-000000000002", $FIL: "D2.fcs" },
};
function syntheticFcs(seed: number): FcsFile {
  return {
    version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: { ...(IDENTITY[seed] ?? {}) },
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(FSC), Float32Array.from(SSC)],
    spillover: null,
  };
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return {
    ...actual,
    parseFcs: (buffer: ArrayBuffer) => syntheticFcs(new Uint8Array(buffer)[0]),
    readFcsFileKeywords: async (file: File) => syntheticFcs(new Uint8Array(await file.arrayBuffer())[0]).keywords,
  };
});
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
import { resetPickerLocation } from "./engine/fsAccess";

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const D = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";
const cellsPop = (id: string, xMax: number) => `<Population name="Cells" count="2"><Gate><gating:RectangleGate xmlns:gating="${G}" xmlns:data-type="${D}" gating:id="${id}">
  <gating:dimension gating:min="0" gating:max="${xMax}"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
  <gating:dimension gating:min="0" gating:max="1000"><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
</gating:RectangleGate></Gate></Population>`;
const keywords = (k: Record<string, string>) => `<Keywords>${Object.entries(k).map(([n, v]) => `<Keyword name="${n}" value="${v}"/>`).join("")}</Keywords>`;
const sample = (name: string, kw: Record<string, string>, tree: string) =>
  `<Sample><DataSet uri="file:${name}"/>${keywords(kw)}<SampleNode name="${name}" count="3" owningGroup=""><Subpopulations>${tree}</Subpopulations></SampleNode></Sample>`;
const WSP = `<?xml version="1.0"?><Workspace><SampleList>${
  sample("D1.fcs", IDENTITY[1], cellsPop("a1", 25))}${sample("D2.fcs", IDENTITY[2], cellsPop("b1", 15))}</SampleList></Workspace>`;

/** A FACSChorus experiment (.cef) with one polygon gate on FSC and SSC to write into. */
function cefBytes(): Uint8Array<ArrayBuffer> {
  const parameter = (name: string) => ({ measurementId: name, fluorochrome: name, measurement: "A", scatter: name, scale: "Linear", numerator: null, denominator: null, parameterKind: "Scatter" });
  const gate = {
    gateId: "1", gateKind: "Polygon", name: "Cells", parentPopulationId: "0-1",
    parameters: [parameter("FSC"), parameter("SSC")], vertices: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 900 }],
    children: [{ name: "Cells", color: "0,0,255", populationId: "1-1" }],
  };
  return zipSync({
    "manifest.json": strToU8(JSON.stringify({ chorusVersion: "5.4.0" })),
    "experiment.json": strToU8(JSON.stringify({
      experiment: { name: "synthetic experiment", panels: [{ name: "Panel 1", analysis: { gates: [gate], visualizationSettings: { analysisRValueMap: [] } } }] },
      sortRecords: [],
    })),
  }) as Uint8Array<ArrayBuffer>;
}

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
const downloads: { name: string; blob: Blob }[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  downloads.length = 0;
  URL.createObjectURL = (blob: Blob) => { downloads.push({ name: "", blob }); return "blob:export"; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (downloads.length) downloads[downloads.length - 1].name = this.download;
  });
  resetPickerLocation();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
  delete (window as unknown as Record<string, unknown>).showOpenFilePicker;
  resetPickerLocation();
});

function fileOf(name: string, content: string | Uint8Array<ArrayBuffer>): File {
  const bytes: Uint8Array<ArrayBuffer> = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
  if (typeof content === "string") Object.defineProperty(file, "text", { value: async () => content });
  return file;
}
async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
async function feed(selector: string, files: File[]): Promise<void> {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 4; i++) await settle();
}
async function importAndExport(picker: ReturnType<typeof vi.fn>): Promise<void> {
  await feed('input[type=file][accept=".fcs"][multiple]', [fileOf("D1.fcs", Uint8Array.from([1])), fileOf("D2.fcs", Uint8Array.from([2]))]);
  await feed('input[accept=".xml,.wsp,.flowjo,.cef"]', [fileOf("experiment.wsp", WSP)]);
  const confirm = [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => /^Import/.test(b.textContent ?? ""));
  if (confirm) { await act(async () => { confirm.click(); }); for (let i = 0; i < 4; i++) await settle(); }
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: picker });
  const trigger = [...host.querySelectorAll<HTMLButtonElement>(".gl-menu-trigger")].find((b) => b.textContent?.includes("Export"))!;
  act(() => trigger.click());
  const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.trim() === "Export FACSChorus experiment…")!;
  await act(async () => { item.click(); });
  for (let i = 0; i < 4; i++) await settle();
}
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);

describe("U7: the FACSChorus experiment an export writes into", () => {
  it("after New Workspace the FACSChorus export asks for the experiment again, not the previous workspace's [U7]", async () => {
    // Steps: load D1 and D2, import a strategy, Export FACSChorus experiment… and choose
    // experiment-a.cef; New Workspace… → Start New Workspace; load files and gates again; Export
    // FACSChorus experiment…. No picker opens: the export writes the new tree into experiment-a.cef
    // and names the download after it. chorusSource (App.tsx 2152) is cleared neither by
    // startNewWorkspace nor by opening a workspace; exportChorusFile reuses it (App.tsx 7322).
    const cef = fileOf("experiment-a.cef", cefBytes());
    const picker = vi.fn().mockResolvedValue([{ kind: "file", name: cef.name, getFile: async () => cef }]);
    act(() => root.render(<App />));
    await importAndExport(picker);
    expect(downloads.some((d) => d.name.endsWith(".cef")), host.querySelector(".gl-error")?.textContent ?? "no download").toBe(true);
    expect(picker).toHaveBeenCalledTimes(1);

    act(() => button("New Workspace…")!.click());
    await act(async () => { button("Start New Workspace")!.click(); });
    for (let i = 0; i < 3; i++) await settle();
    expect(host.textContent).toContain("Open an FCS file or a workspace to begin.");
    downloads.length = 0;
    await importAndExport(picker);
    expect(picker, "the export asks for the new workspace's FACSChorus experiment").toHaveBeenCalledTimes(2);
  });
});
