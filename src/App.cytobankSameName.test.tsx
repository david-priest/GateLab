// @vitest-environment jsdom
//
// Cytobank can hold two files of one exact name ("D2.fcs", fcs_file_id 101 and 102), each with its
// own tailored gate. Neither file's coordinates are used for a loaded D2.fcs
// (cytobankDocumentForFile), and the app said nothing about it: the file followed the tree as
// though Cytobank had tailored nothing for it (GML-3, second review 2026-12-12).
//
// Synthetic D2.fcs, events at FSC-A 300, 550, 800 (SSC-A 100). The experiment's CD4_positive gate
// runs FSC-A 0..500 (1 event); file 101's tailoring 0..900, file 102's 0..600.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
function syntheticFcs(): FcsFile {
  return {
    version: "FCS3.1", nEvents: 3, instrument: "flow",
    keywords: { $TOT: "3", $BTIM: "10:00:00", $ETIM: "10:01:00", $DATE: "01-JAN-2024", $FIL: "D2.fcs" },
    channels: [{ index: 0, name: "FSC-A", marker: null, bits: 32, range: 1024 }, { index: 1, name: "SSC-A", marker: null, bits: 32, range: 1024 }],
    columns: [Float32Array.from([300, 550, 800]), Float32Array.from([100, 100, 100])],
    spillover: null,
  } as unknown as FcsFile;
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs(), readFcsFileKeywords: async () => syntheticFcs().keywords };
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
const gate = (gid: string, fileName: string, max: number, fileId: string) => `
  <gating:RectangleGate gating:id="${gid}">
    <data-type:custom_info><cytobank><name>CD4_positive</name><id>1</id><gate_id>1</gate_id><type>RectangleGate</type>
      <version>-1</version><compensation_id>-2</compensation_id>
      <fcs_file_id>${fileId}</fcs_file_id><tailored>${fileName ? "true" : "false"}</tailored>
      <fcs_file_filename>${fileName}</fcs_file_filename>
    </cytobank></data-type:custom_info>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="${max}"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="1000"><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
  </gating:RectangleGate>`;
const XML = `<?xml version="1.0"?><gating:Gating-ML xmlns:gating="${G}" xmlns:data-type="${D}">
  <data-type:custom_info><cytobank><experiment_number>000000</experiment_number></cytobank></data-type:custom_info>
  ${gate("Gate_1_base", "", 500, "")}${gate("Gate_1_D2a", "D2.fcs", 900, "101")}${gate("Gate_1_D2b", "D2.fcs", 600, "102")}</gating:Gating-ML>`;

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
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
const hint = () => [...host.querySelectorAll(".gl-hint")].map((el) => el.textContent).join(" | ");
const errorText = () => host.querySelector(".gl-error")?.textContent ?? "";
async function confirmImport(): Promise<void> {
  const confirm = [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => /^Import/.test(b.textContent ?? ""));
  if (confirm) { await act(async () => { confirm.click(); }); for (let i = 0; i < 4; i++) await settle(); }
}
function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of host.querySelectorAll(".pop-row")) {
    const m = /^(.*?)\1\+([\d,]+)\(/.exec((r.textContent ?? "").replace(/\s+/g, " ").trim());
    if (m) out[m[1]] = Number(m[2].replace(/,/g, ""));
  }
  return out;
}

describe("a Cytobank file whose name two Cytobank files share, imported in the app", () => {
  it("says neither file's tailored coordinates were imported, and gates with the experiment's", async () => {
    act(() => root.render(<App />));
    await feed('input[type=file][accept=".fcs"][multiple]', [fileOf("D2.fcs", Uint8Array.from([1]))]);
    await feed('input[accept=".xml,.wsp,.flowjo,.cef"]', [fileOf("cytobank.xml", XML)]);
    const asked = [...host.querySelectorAll(".gl-modal")].map((m) => m.textContent ?? "").join(" | ");
    await confirmImport();
    const said = `${asked} || ${hint()} || ${errorText()}`;
    expect(said).toContain('Cytobank tailored gates for more than one file named "D2.fcs", and the loaded "D2.fcs" could be any of them, so none of their coordinates were imported.');
    // The experiment's gate, FSC-A 0..500: event 300 only.
    expect(counts().CD4_positive, said).toBe(1);
  });
});
