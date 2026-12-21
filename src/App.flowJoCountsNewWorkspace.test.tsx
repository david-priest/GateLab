// @vitest-environment jsdom
// FlowJo's recorded counts belong to the workspace they were imported into. New Workspace starts
// an empty workspace, and the counts of the previous one's FlowJo import must not be offered against
// it (U8): the same-name file in the new workspace is matched to the old record. The setup is
// App.flowJoCountCheck.test.tsx's. Synthetic file D1.fcs and populations CD4_positive and Naive.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
const syntheticFcs: FcsFile = {
  version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {},
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10000, 20000, 30000]), Float32Array.from([10000, 20000, 30000])],
  spillover: null,
};
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs };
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

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const D = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";
const T = "http://www.isac-net.org/std/Gating-ML/v2.0/transformations";
/** A square polygon gate on FSC-A / SSC-A, its corners well clear of every event and of FlowJo's grid lines. */
const square = (id: string, lo: number, hi: number) => `<gating:PolygonGate xmlns:gating="${G}" xmlns:data-type="${D}" quadId="-1" gateResolution="256" gating:id="${id}">
  <gating:dimension><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
  <gating:dimension><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
  <gating:vertex><gating:coordinate data-type:value="${lo}"/><gating:coordinate data-type:value="${lo}"/></gating:vertex>
  <gating:vertex><gating:coordinate data-type:value="${hi}"/><gating:coordinate data-type:value="${lo}"/></gating:vertex>
  <gating:vertex><gating:coordinate data-type:value="${hi}"/><gating:coordinate data-type:value="${hi}"/></gating:vertex>
  <gating:vertex><gating:coordinate data-type:value="${lo}"/><gating:coordinate data-type:value="${hi}"/></gating:vertex>
</gating:PolygonGate>`;
const transforms = `<Transformations>
  <transforms:linear xmlns:transforms="${T}" xmlns:data-type="${D}" transforms:minRange="0" transforms:maxRange="262144" transforms:gain="1"><data-type:parameter data-type:name="FSC-A"/></transforms:linear>
  <transforms:linear xmlns:transforms="${T}" xmlns:data-type="${D}" transforms:minRange="0" transforms:maxRange="262144" transforms:gain="1"><data-type:parameter data-type:name="SSC-A"/></transforms:linear>
</Transformations>`;
const sampleOf = (file: string, populations: string) =>
  `<Sample><DataSet uri="file:${file}"/>${transforms}<SampleNode name="${file}" count="3"><Subpopulations>${populations}</Subpopulations></SampleNode></Sample>`;
/** A population with the count FlowJo is said to have recorded for it, and what is gated beneath it. */
const pop = (name: string, recorded: number, gate: string, below = "") =>
  `<Population name="${name}" count="${recorded}"><Gate>${gate}</Gate>${below ? `<Subpopulations>${below}</Subpopulations>` : ""}</Population>`;

// The file's three events lie at 10,000, 20,000 and 30,000 on both axes. The outer square holds
// the first two and the inner one the second alone. FlowJo's record agrees on the outer (2), and
// is written here as 2 for the inner as well, which is one more than the gate holds.
const tree = (innerRecorded: number) =>
  pop("CD4_positive", 2, square("g1", 5000, 25000), pop("Naive", innerRecorded, square("g2", 15000, 25000)));
const wspOf = (...samples: string[]) => `<?xml version="1.0"?><Workspace><SampleList>${samples.join("")}</SampleList></Workspace>`;

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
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
async function feed(selector: string, file: File | File[]): Promise<void> {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  Object.defineProperty(input, "files", { configurable: true, value: Array.isArray(file) ? file : [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle(); await settle(); await settle();
}
const openDialog = () => host.querySelector<HTMLElement>('[aria-label="Open a FlowJo workspace"]');
async function importWorkspace(wsp: string, fcs: string[]): Promise<void> {
  act(() => root.render(<App />));
  await feed('input[accept=".gatelab,.wsp,.flowjo,.cef"]', fileOf("strategy.wsp", wsp));
  expect(openDialog()).not.toBeNull();
  await feed('input[data-role="flowjo-workspace-fcs"]', fcs.map((name) => fileOf(name, Uint8Array.from([1]))));
  const button = [...openDialog()!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Import")!;
  await act(async () => { button.click(); });
  for (let i = 0; i < 6; i++) await settle();
  const confirm = [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => /^Import/.test(b.textContent ?? ""));
  if (confirm) { await act(async () => { confirm.click(); }); await settle(); await settle(); }
  // The check is made just after the render that holds the imported tree.
  for (let i = 0; i < 6; i++) await settle();
}
const line = () => host.querySelector<HTMLElement>(".gl-flowjo-check-line");

const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);

describe("FlowJo's recorded counts after New Workspace", () => {
  it("New Workspace drops the previous workspace's FlowJo counts, so none are offered against a new file of the same name [U8]", async () => {
    // Steps: open a FlowJo workspace naming D1.fcs and import its strategy; New Workspace… → Start
    // New Workspace; add an unrelated D1.fcs. The "At import, …" line and its Recorded counts…
    // button stay, and Import → Compare with the recorded counts… stays enabled, comparing the new
    // file with the old workspace's record (matched by name, flowjoCountCheck.ts). startNewWorkspace
    // does not clear flowJoReferences or flowJoCheckAtImport; opening a native workspace does.
    await importWorkspace(wspOf(sampleOf("D1.fcs", tree(1))), ["D1.fcs"]);
    expect(line()!.textContent).toContain("At import, all 2 populations compared counted exactly as the workspace recorded.");
    act(() => button("New Workspace…")!.click());
    await act(async () => { button("Start New Workspace")!.click(); });
    for (let i = 0; i < 3; i++) await settle();
    expect(host.textContent).toContain("Open an FCS file or a workspace to begin.");
    await feed('input[type="file"][accept=".fcs"]:not([webkitdirectory])', fileOf("D1.fcs", Uint8Array.from([2])));
    expect(host.textContent).toContain("D1.fcs");
    expect(line(), "the previous workspace's FlowJo check line").toBeNull();
  });
});
