// @vitest-environment jsdom
//
// A FACSDiva tube's gates are drawn on compensated parameters under the tube's own (hand-adjustable)
// compensation matrix. The import dialog offers that matrix as the one in force when the gates were
// drawn, but the converted gates stated no compensation, so the import left the file uncompensated
// and every compensated tube was gated on its stored values (FJI-3, second review 2026-12-12).
// Synthetic file D1 (Specimen_001_Tube_001.fcs): V525-A = 10, 20, 30 and V450-A = 1, 2, 3, with an
// FCS $SPILLOVER of its own. The Diva tube records compensation enabled with the matrix
//   compensated V525-A = V525-A - 5 * V450-A   (so 5, 10, 15)
// and a rectangle "CD4_positive" on V525-A 0..16 x SSC-A 0..1000. Diva's own count: 3 events.
// Uncompensated, or under the FCS's embedded matrix, the gate holds 1 event (V525-A 10 or ~10.1).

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
    keywords: { $TOT: "3", $BTIM: "15:30:00", $ETIM: "15:31:00", $DATE: "02-FEB-2024" },
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
      { index: 2, name: "V525-A", marker: "CD4", bits: 32, range: 262144 },
      { index: 3, name: "V450-A", marker: "CD8", bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from([10, 20, 30]), Float32Array.from([100, 200, 300]), Float32Array.from([10, 20, 30]), Float32Array.from([1, 2, 3])],
    spillover: { channels: ["V525-A", "V450-A"], matrix: [[1, 0.3], [0.05, 1]] },
  };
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

const XML = `<bdfacs version="Version 9.1.2"><experiment name="Experiment 1"><specimen name="Specimen_001">
  <tube name="Tube_001"><data_filename>Specimen_001_Tube_001.fcs</data_filename>
    <data_begin_date>2024-02-02T15:30:00</data_begin_date><data_end_date>2024-02-02T15:31:00</data_end_date>
    <instrument_settings><compensation_enabled>true</compensation_enabled>
      <parameter name="V525-A"><compensation><compensation_coefficient>1</compensation_coefficient><compensation_coefficient>-5</compensation_coefficient></compensation></parameter>
      <parameter name="V450-A"><compensation><compensation_coefficient>0</compensation_coefficient><compensation_coefficient>1</compensation_coefficient></compensation></parameter>
    </instrument_settings>
    <gates>
      <gate fullname="All Events" type="EventSource_Classifier"><name>All Events</name><num_events>3</num_events></gate>
      <gate fullname="All Events\\CD4_positive" type="Region_Classifier"><name>CD4_positive</name><parent>All Events</parent><num_events>3</num_events>
        <is_x_parameter_log>false</is_x_parameter_log><is_y_parameter_log>false</is_y_parameter_log>
        <is_x_parameter_scaled>false</is_x_parameter_scaled><is_y_parameter_scaled>false</is_y_parameter_scaled>
        <x_parameter_scale_value>0</x_parameter_scale_value><y_parameter_scale_value>0</y_parameter_scale_value>
        <region name="r" xparm="V525-A" yparm="SSC-A" type="RECTANGLE_REGION"><points>
          <point x="0" y="0" /><point x="16" y="0" /><point x="16" y="1000" /><point x="0" y="1000" /></points></region></gate>
    </gates></tube>
</specimen></experiment></bdfacs>`;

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
const modals = () => [...host.querySelectorAll(".gl-modal")].map((m) => m.textContent ?? "").join(" | ");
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

describe("a compensated FACSDiva tube tree imported in the app", () => {
  it("is evaluated under the tube's compensation, as Diva counted it", async () => {
    act(() => root.render(<App />));
    await feed('input[type=file][accept=".fcs"][multiple]', [fileOf("Specimen_001_Tube_001.fcs", Uint8Array.from([1]))]);
    await feed('input[accept=".xml,.wsp,.flowjo,.cef"]', [fileOf("experiment.xml", XML)]);
    const dialog = modals();
    await confirmImport();
    for (let i = 0; i < 3; i++) await settle();
    const said = hint();
    // The dialog offers the tube's matrix as "the compensation in force when the gates were drawn",
    // and the import goes ahead with it chosen (the default).
    expect(dialog).toContain("Diva compensation (Experiment 1)");
    expect(said).toContain("Imported 1 gates");
    // Diva recorded 3 events in CD4_positive on this tube: V525-A compensated is 5, 10, 15.
    expect({ counts: counts(), said }).toMatchObject({ counts: { CD4_positive: 3 } });
  });
});
