// @vitest-environment jsdom
//
// Gating-ML imports whose gates were parsed against a matrix other than the one each file is
// evaluated with (second review 2026-12-12). The importer leaves out a gate declared
// uncompensated on a detector it takes to be compensated, so the matrix it is told about decides
// which gates are kept.
//
// GML-2. A Cytobank file's per-file tailored tree was parsed with no import options, while the
// experiment's tree is parsed with gatingMLImportOptionsFor(sample). Without them every
// fluorescence channel counts as compensated, so a gate Cytobank drew uncompensated on a detector
// the FCS matrix does not cover (FL3-A here) was left out of the tailored tree only, and the file
// kept the experiment's geometry for that gate, silently.
// Synthetic: D1.fcs and D2.fcs, 4 events each, $SPILLOVER over FL1-A and FL2-A only. "CD3 gate"
// (FL3-A x SSC-A) runs FL3-A 100..5000 in the experiment and 100..2500 as Cytobank tailored it for
// D2.fcs. FL3-A is 200, 2000, 4000, 9000 (SSC 20000): the tailored CD3_positive holds events 0 and
// 1 (2 events); the experiment's gate holds 0, 1 and 2 (3 events).
//
// GML-1. GateLab's own export of a file compensated with an installed matrix narrower than the
// file's $SPILLOVER defines that matrix and states the detector outside it uncompensated. The import
// installs the defined matrix, but parsed the gates against the FCS file's, under which that
// detector is compensated, and left the gate out. Synthetic D3.fcs: $SPILLOVER over FL1-A, FL2-A
// and FL3-A, the installed matrix over FL1-A and FL2-A; "CD3 gate" FL3-A 1000..50000 on FL3-A 500,
// 2000, 3000, 60000 holds events 1 and 2.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
const IDENTITY: Record<number, Record<string, string>> = {
  1: { $TOT: "4", $BTIM: "10:00:00", $ETIM: "10:01:00", $DATE: "01-JAN-2024", $FIL: "D1.fcs" },
  2: { $TOT: "4", $BTIM: "15:30:00", $ETIM: "15:31:00", $DATE: "02-FEB-2024", $FIL: "D2.fcs" },
  3: { $TOT: "4", $BTIM: "09:00:00", $ETIM: "09:01:00", $DATE: "03-MAR-2024", $FIL: "D3.fcs" },
};
function syntheticFcs(seed: number): FcsFile {
  const ch = (index: number, name: string, marker: string | null) => ({ index, name, marker, bits: 32, range: 262144 });
  const channels = [ch(0, "FSC-A", null), ch(1, "SSC-A", null), ch(2, "FL1-A", "CD4"), ch(3, "FL2-A", "CD8"), ch(4, "FL3-A", "CD3")];
  if (seed === 3) {
    return {
      version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: { ...IDENTITY[3], $SPILLOVER: "3,FL1-A,FL2-A,FL3-A,1,0.2,0.1,0.05,1,0.1,0.1,0.1,1" },
      channels,
      columns: [[50000, 50000, 50000, 50000], [20000, 20000, 20000, 20000], [100, 5000, 100, 5000], [100, 100, 5000, 5000], [500, 2000, 3000, 60000]].map((v) => Float32Array.from(v)),
      spillover: { channels: ["FL1-A", "FL2-A", "FL3-A"], matrix: [[1, 0.2, 0.1], [0.05, 1, 0.1], [0.1, 0.1, 1]] },
    } as unknown as FcsFile;
  }
  return {
    version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: { ...(IDENTITY[seed] ?? {}), $SPILLOVER: "2,FL1-A,FL2-A,1,0.1,0.1,1" },
    channels,
    columns: [
      Float32Array.from([50000, 50000, 50000, 50000]), Float32Array.from([20000, 20000, 20000, 20000]),
      Float32Array.from([1000, 200, 1000, 200]), Float32Array.from([300, 300, 300, 300]), Float32Array.from([200, 2000, 4000, 9000]),
    ],
    spillover: { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0.1, 1]] },
  } as unknown as FcsFile;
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
import { exportGatingML } from "./engine/gatingmlExport";
import { linkChildToParent, newGateRef, newPopulation, newRootPopulation, type Gate, type PopulationMap } from "./engine/models";
import { Sample } from "./engine/sample";

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const D = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";
const rect = (id: string, gid: number, name: string, comp: "FCS" | "uncompensated", cid: number, x: string, y: string, xmax: number, file = "") => `
  <gating:RectangleGate gating:id="${id}"><data-type:custom_info><cytobank><name>${name}</name><id>${gid * 10}</id><gate_id>${gid}</gate_id><type>RectangleGate</type><version>-1</version>
    <compensation_id>${cid}</compensation_id><fcs_file_id>${file ? "102" : ""}</fcs_file_id><tailored>${file ? "true" : "false"}</tailored><fcs_file_filename>${file}</fcs_file_filename></cytobank></data-type:custom_info>
    <gating:dimension gating:compensation-ref="${comp}" gating:min="100" gating:max="${xmax}"><data-type:fcs-dimension data-type:name="${x}"/></gating:dimension>
    <gating:dimension gating:compensation-ref="${comp}" gating:min="0" gating:max="100000"><data-type:fcs-dimension data-type:name="${y}"/></gating:dimension>
  </gating:RectangleGate>`;
const pop = (id: string, set: number, name: string, gate: number, ref: string) => `
  <gating:BooleanGate gating:id="${id}"><data-type:custom_info><cytobank><name>${name}</name><id>${set * 100}</id><gate_set_id>${set}</gate_set_id><version>-1</version><tailored>false</tailored><compensation_id>0</compensation_id>
    <definition>{"gates":[${gate}],"negGates":[],"tailoredPerPopulation":{},"booleanExpression":"gate_${gate}"}</definition></cytobank></data-type:custom_info>
    <gating:and><gating:gateReference gating:ref="${ref}"/><gating:gateReference gating:ref="${ref}"/></gating:and></gating:BooleanGate>`;
const xmlWith = (cd3: "FCS" | "uncompensated", cid: number) => `<?xml version="1.0"?><gating:Gating-ML xmlns:gating="${G}" xmlns:data-type="${D}">
  <data-type:custom_info><cytobank><about>Gating-ML 2.0 export of Cytobank experiment number 000000</about></cytobank></data-type:custom_info>
  ${rect("Gate_1_A", 1, "CD4 gate", "FCS", 0, "FL1-A", "FL2-A", 5000)}
  ${rect("Gate_2_B", 2, "CD3 gate", cd3, cid, "FL3-A", "SSC-A", 5000)}
  ${rect("Gate_2_B_D2", 2, "CD3 gate", cd3, cid, "FL3-A", "SSC-A", 2500, "D2.fcs")}
  ${pop("GateSet_1", 1, "CD4_positive", 1, "Gate_1_A")}
  ${pop("GateSet_2", 2, "CD3_positive", 2, "Gate_2_B")}
</gating:Gating-ML>`;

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
async function countsOf(name: string): Promise<Record<string, number>> {
  const row = [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((r) => r.textContent?.includes(name))!;
  await act(async () => { row.click(); });
  for (let i = 0; i < 3; i++) await settle();
  const out: Record<string, number> = {};
  for (const r of host.querySelectorAll(".pop-row")) {
    const text = (r.textContent ?? "").replace(/\s+/g, " ").trim();
    for (const pop of ["CD4_positive", "CD3_positive"]) {
      const m = new RegExp(`^${pop}.*?\\+([\\d,]+)\\(`).exec(text);
      if (m) out[pop] = Number(m[1].replace(/,/g, ""));
    }
  }
  return out;
}

describe("Cytobank tailoring of an uncompensated gate on a detector outside the FCS matrix", () => {
  for (const [cd3, cid] of [["FCS", 0], ["uncompensated", -2]] as const) it(`CD3 gate ${cd3}: gives D2.fcs Cytobank's tailored CD3 gate (FL3-A 100..2500: events 0 and 1)`, async () => {
    act(() => root.render(<App />));
    await feed('input[type=file][accept=".fcs"][multiple]', [fileOf("D1.fcs", Uint8Array.from([1])), fileOf("D2.fcs", Uint8Array.from([2]))]);
    const row = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((r) => r.textContent?.includes("D1.fcs"))!;
    await act(async () => { row.click(); });
    await settle();
    await feed('input[accept=".xml,.wsp,.flowjo,.cef"]', [fileOf("cytobank.xml", xmlWith(cd3, cid))]);
    await confirmImport();
    const said = `${hint()} || ${errorText()}`;
    // The experiment's tree on D1: CD3 gate 100..5000 holds events 0, 1, 2.
    const d1 = await countsOf("D1.fcs");
    expect(d1.CD3_positive, `${said} ${JSON.stringify(d1)}`).toBe(3);
    // D2 under Cytobank's tailored CD3 gate.
    expect((await countsOf("D2.fcs")).CD3_positive, said).toBe(2);
  });
});

/** GateLab's own Gating-ML export of D3.fcs compensated with an installed FL1-A/FL2-A matrix. */
function exportedFromInstalledMatrix(): string {
  const s = new Sample(syntheticFcs(3));
  s.installExternalSpillover({ channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.25], [0.1, 1]] }, "Workspace matrix", { replaceEmbedded: true });
  s.setCompensation(true);
  const k = (p: string) => s.channels.find((c) => c.pnn === p)!.key;
  const rect = (id: string, name: string, x: string, y: string, v: number[][]) =>
    ({ gate_id: id, name, gate_type: "rectangle", x_channel: k(x), y_channel: k(y), space: "raw", vertices: v, color: "#000", label_offset: null }) as unknown as Gate;
  const gates = {
    g4: rect("g4", "CD4 gate", "FL1-A", "FL2-A", [[-100000, -100000], [200000, -100000], [200000, 200000], [-100000, 200000]]),
    g3: rect("g3", "CD3 gate", "FL3-A", "SSC-A", [[1000, 0], [50000, 0], [50000, 100000], [1000, 100000]]),
  };
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  for (const [name, gid] of [["CD4_positive", "g4"], ["CD3_positive", "g3"]]) {
    const p = newPopulation(name, [newGateRef(gid)], root.population_id, "and");
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, root.population_id);
  }
  return exportGatingML({ gates, gate_order: ["g4", "g3"], populations, root_population_id: root.population_id, sample: s, format: "standard", timestamp: "t" });
}

describe("GateLab's Gating-ML export of a file compensated with an installed matrix, imported in the app", () => {
  it("keeps the gate declared uncompensated outside that matrix, with its events", async () => {
    const xml = exportedFromInstalledMatrix();
    act(() => root.render(<App />));
    await feed('input[type=file][accept=".fcs"][multiple]', [fileOf("D3.fcs", Uint8Array.from([3]))]);
    await feed('input[accept=".xml,.wsp,.flowjo,.cef"]', [fileOf("D3_gatingml.xml", xml)]);
    await confirmImport();
    const said = `${hint()} || ${errorText()}`;
    expect(said).not.toMatch(/declares uncompensated values/);
    // FL3-A 2000 and 3000 lie in 1000..50000; 500 and 60000 do not.
    expect((await countsOf("D3.fcs")).CD3_positive, said).toBe(2);
  });
});
