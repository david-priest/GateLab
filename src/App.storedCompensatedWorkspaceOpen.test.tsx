// @vitest-environment jsdom
// A version 2 workspace saved by an earlier GateLab with compensation on over a file whose values
// it states are already compensated (GATELABR_COMPENSATED_VALUES, or GATELAB_ASSAY=compensated) opens
// on the values as stored, with a warning naming the file, the keyword and its value, instead of
// being refused (David, 2026-12-16, decision 7). It is not compensated again, and turning
// compensation on stays refused. Synthetic file, channels and matrix throughout.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFile } from "./engine/workspace";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./engine/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspace")>();
  return { ...actual, readWorkspaceEnvelopeFromFile: vi.fn() };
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
import { readWorkspaceEnvelopeFromFile } from "./engine/workspace";

/** What the page says, the status line's whole text (its tooltip) included. */
const shown = (root: ParentNode): string => `${root.textContent ?? ""} ${root.querySelector(".gl-status-line")?.getAttribute("title") ?? ""}`;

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

/** FSC-A, FL1-A, FL2-A and the keywords given: four events, three with FL2-A above 300 as stored. */
function flowFile(keywords: string): Uint8Array {
  const rows = [[1000, 1000, 600], [1100, 0, 600], [1200, 100, 100], [1300, 100, 500]];
  const data = new Uint8Array(rows.length * 12);
  const dv = new DataView(data.buffer);
  rows.forEach((row, e) => row.forEach((v, c) => dv.setFloat32(e * 12 + c * 4, v, true)));
  const textStart = 64;
  let begin = 0;
  let text = new Uint8Array(0);
  for (let i = 0; i < 4; i++) {
    text = new TextEncoder().encode(
      `/$BYTEORD/1,2,3,4/$DATATYPE/F/$MODE/L/$NEXTDATA/0/$PAR/3/$TOT/${rows.length}/$CYT/FACSCanto` +
      keywords + "/$P1N/FSC-A/$P1B/32/$P1E/0,0/$P1R/262144" +
      "/$P2N/FL1-A/$P2B/32/$P2E/0,0/$P2R/262144" +
      "/$P3N/FL2-A/$P3B/32/$P3E/0,0/$P3R/262144" +
      `/$BEGINDATA/${begin}/$ENDDATA/${begin + data.length - 1}/`);
    begin = textStart + text.length;
  }
  const out = new Uint8Array(begin + data.length);
  const head = "FCS3.1    " + [textStart, textStart + text.length - 1, begin, begin + data.length - 1, 0, 0]
    .map((n) => String(n).padStart(8)).join("");
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(text, textStart);
  out.set(data, begin);
  return out;
}

/** A raw rectangle holding FL2-A above 300: 3 events as stored, 2 had the $SPILLOVER been applied over them. */
function workspace(): WorkspaceFile {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "workspace-stored-compensated",
    savedAt: "2026-09-25T00:00:00.000Z",
    app: "GateLab",
    samples: [{ fileName: "D1.fcs", dataPath: "data/0_D1.fcs", logicleW: {}, compensationOn: true }],
    activeSample: 0,
    gating: {
      gates: {
        g1: { gate_id: "g1", name: "FL2_positive", gate_type: "rectangle", x_channel: "FSC-A", y_channel: "FL2-A", vertices: [[0, 300], [100000, 100000]], space: "raw", color: "#000000", label_offset: null },
      },
      gate_order: ["g1"],
      populations: {
        root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["p1"], event_count: null, percent_of_parent: 100 },
        p1: { population_id: "p1", name: "FL2_positive", gate_refs: [{ gate_id: "g1", include: true }], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
      },
      root_population_id: "root",
      active_population_id: "root",
      selected_gate_id: null,
    },
    scales: { globalScales: {} },
    display: { xChannel: "FSC-A", yChannel: "FL2-A", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
  } as WorkspaceFile;
}

async function openWorkspace(ws: WorkspaceFile, fcs: Uint8Array): Promise<void> {
  const file = new File([Uint8Array.from([80, 75])], "analysis.gatelab");
  const handle = { kind: "file", name: "analysis.gatelab", getFile: vi.fn().mockResolvedValue(file) } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([handle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
    raw: ws, fcsByPath: { "data/0_D1.fcs": fcs }, storage: "bundle", portableAssays: null,
  });
  act(() => root.render(<App />));
  const open = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Open Workspace…")!;
  await act(async () => { open.click(); await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

const SPILLOVER = "/$SPILLOVER/2,FL1-A,FL2-A,1,0.5,0,1";

describe("a version 2 workspace saved compensated over values the file states are compensated", () => {
  it.each([
    ["GATELABR_COMPENSATED_VALUES", "compensated: the assay compcounts, written as drawn, compensation off"],
    ["GATELAB_ASSAY", "compensated"],
  ])("opens on the values as stored, with a warning naming the file and %s", async (keyword, value) => {
    await openWorkspace(workspace(), flowFile(`/${keyword}/${value}${SPILLOVER}`));
    expect(shown(host)).toContain("Opened analysis.gatelab · 1 sample");
    expect(host.textContent).toContain(
      `D1.fcs was saved with compensation on, but its values are already compensated (its FCS keyword ${keyword} is "${value}"): ` +
      "it opens on its values as stored, not compensated again, and compensating them is refused.");
    // As stored: 3 of 4 events, not the 2 the $SPILLOVER applied over them would give.
    expect(host.textContent).toMatch(/FL2_positive[\s\S]{0,60}?3 \(75%\)/);
    expect(host.querySelector(".gl-header-assay-stored")?.textContent).toBe("Compensated as stored");
  });

  it("compensates as before a file that states nothing of the kind", async () => {
    await openWorkspace(workspace(), flowFile(SPILLOVER));
    expect(host.textContent).not.toContain("already compensated");
    expect(host.textContent).toMatch(/FL2_positive[\s\S]{0,60}?2 \(50%\)/);
  });
});
