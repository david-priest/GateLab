// @vitest-environment jsdom
// Gating's Colour by → Division must leave events outside the population the profile was
// fitted in (and events with no dye value) unassigned, not give them a division. The workspace
// holds a profile on D1 fitted in CD4_positive; All Events is shown. Synthetic files D1 and D2.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFile } from "./engine/workspace";
import { decodeUint8Base64 } from "./engine/encode";
import { UNGATED_COLOR } from "./engine/palettes";

interface Payload { n_events: number; color_b64?: string; color_labels?: string[]; color_palette?: string[] }
const drawn = vi.hoisted(() => ({ payload: null as Payload | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: { payload: Payload | null }) => {
    drawn.payload = props.payload;
    return <div data-testid="gating-plot" />;
  },
}));
vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));
vi.mock("./engine/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspace")>();
  return { ...actual, readWorkspaceEnvelopeFromFile: vi.fn() };
});
const fitted = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./engine/proportionsModel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/proportionsModel")>();
  return { ...actual, divisionFittedPopulation: (...args: Parameters<typeof actual.divisionFittedPopulation>) => { fitted.calls++; return actual.divisionFittedPopulation(...args); } };
});
vi.mock("./engine/workspaceHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspaceHistory")>();
  return { ...actual, listWorkspaceCheckpoints: vi.fn(async () => []), saveWorkspaceCheckpoint: vi.fn(async () => "saved"), requestPersistentWorkspaceHistory: vi.fn(async () => null) };
});

import App from "./App";
import { readWorkspaceEnvelopeFromFile } from "./engine/workspace";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  drawn.payload = null;
  fitted.calls = 0;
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

// Events are [FSC-A (the dye), CD3, CD4]. CD4_positive is CD4 from 500: events 2 and 3.
const ROWS = [[100, 10, 20], [200, 500, 40], [300, 600, 900], [400, 700, 1000]];
const IN_CD4 = [false, false, true, true];

function fcsBytes(rows: number[][]): Uint8Array {
  const data = new Uint8Array(rows.length * 12);
  const dv = new DataView(data.buffer);
  rows.forEach((row, e) => row.forEach((v, c) => dv.setFloat32(e * 12 + c * 4, v, true)));
  const textStart = 64;
  let begin = 0;
  let text = new Uint8Array(0);
  for (let i = 0; i < 4; i++) {
    text = new TextEncoder().encode(
      `/$BYTEORD/1,2,3,4/$DATATYPE/F/$MODE/L/$NEXTDATA/0/$PAR/3/$TOT/${rows.length}` +
      "/$P1N/FSC-A/$P1B/32/$P1E/0,0/$P1R/1024" +
      "/$P2N/FITC-A/$P2S/CD3/$P2B/32/$P2E/0,0/$P2R/1024" +
      "/$P3N/PE-A/$P3S/CD4/$P3B/32/$P3E/0,0/$P3R/1024" +
      `/$BEGINDATA/${begin}/$ENDDATA/${begin + data.length - 1}/`);
    begin = textStart + text.length;
  }
  const out = new Uint8Array(begin + data.length);
  const head = "FCS3.1    " + [textStart, textStart + text.length - 1, begin, begin + data.length - 1, 0, 0].map((n) => String(n).padStart(8)).join("");
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(text, textStart);
  out.set(data, begin);
  return out;
}

function workspace(viewState?: unknown): WorkspaceFile {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "u20",
    savedAt: "2026-12-10T00:00:00.000Z",
    app: "GateLab",
    samples: [
      // D1's profile was fitted in CD4_positive: one boundary on FSC-A between its two events.
      { sampleId: "file-d1", fileName: "D1.fcs", dataPath: "data/0_D1.fcs", logicleW: {}, compensationOn: false, metadata: {}, division: { channelKey: "FSC-A", boundaries: [350], n: 1, colName: "div", populationId: "p1", hierarchyId: "main" } },
      { sampleId: "file-d2", fileName: "D2.fcs", dataPath: "data/1_D2.fcs", logicleW: {}, compensationOn: false, metadata: {} },
    ],
    activeSample: 0,
    gating: {
      gates: { g1: { gate_id: "g1", name: "CD4_positive", gate_type: "rectangle", x_channel: "CD3", y_channel: "CD4", vertices: [[0, 500], [1100, 1100]], color: "#000000", label_offset: null } },
      gate_order: ["g1"],
      populations: {
        root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["p1"], event_count: null, percent_of_parent: 100 },
        p1: { population_id: "p1", name: "CD4_positive", gate_refs: [{ gate_id: "g1", include: true }], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
      },
      root_population_id: "root",
      active_population_id: "root",
      selected_gate_id: null,
    },
    scales: { globalScales: {} },
    display: { xChannel: "CD3", yChannel: "CD4", mode: "dots", maxEvents: 50000, contourThreshold: 5 },
    ...(viewState === undefined ? {} : { viewState }),
  } as unknown as WorkspaceFile;
}

async function openWorkspace(d1Rows: number[][], viewState?: unknown): Promise<void> {
  const file = new File([Uint8Array.from([80, 75])], "analysis.gatelab");
  const handle = { kind: "file", name: "analysis.gatelab", getFile: vi.fn().mockResolvedValue(file) } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([handle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
    raw: workspace(viewState), fcsByPath: { "data/0_D1.fcs": fcsBytes(d1Rows), "data/1_D2.fcs": fcsBytes(ROWS.map((r) => r.map((v) => v + 5))) }, storage: "bundle", portableAssays: null,
  });
  act(() => root.render(<App />));
  const open = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Open Workspace…")!;
  await act(async () => { open.click(); await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}

async function colourByDivision(): Promise<void> {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Colour by"]')!;
  act(() => trigger.click());
  const list = host.querySelector<HTMLSelectElement>(".gl-searchable-select-panel select")!;
  expect([...list.options].map((o) => o.value)).toContain("division");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(list, "division");
    list.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

/**
 * Whether each plotted event, in payload order, is coloured as a division. The legend labels are
 * kept out of the payload the plot is handed, so an event is "unassigned" when its colour is the
 * ungated grey that the pooled view's "unassigned" level uses.
 */
function assigned(): boolean[] {
  const payload = drawn.payload!;
  expect(payload.color_b64).toBeTypeOf("string");
  return [...decodeUint8Base64(payload.color_b64!)].map((code) => payload.color_palette![code] !== UNGATED_COLOR);
}

describe("Gating colour by Division", () => {
  it("leaves D1's events outside CD4_positive unassigned (single file, All Events)", async () => {
    await openWorkspace(ROWS);
    expect(host.textContent).toContain("Opened analysis.gatelab");
    await colourByDivision();
    // Inside CD4_positive: a division. Outside it: no division.
    expect(assigned()).toEqual(IN_CD4);
  });

  it("leaves an event with no dye value unassigned", async () => {
    // Event 3 is in CD4_positive but has no FSC-A value.
    const rows = ROWS.map((row, e) => (e === 3 ? [NaN, row[1], row[2]] : row));
    await openWorkspace(rows);
    await colourByDivision();
    expect(assigned()).toEqual([false, false, true, false]);
  });

  it("leaves the fitted file's outside events unassigned in the pooled view", async () => {
    await openWorkspace(ROWS, { pooled: true, selectedSampleIds: ["file-d1", "file-d2"] });
    expect(host.textContent).toContain("Pooled view · 2 files");
    await colourByDivision();
    const got = assigned();
    expect(got).toHaveLength(8);
    // D2 has no profile: 4 unassigned. D1 has 2 events outside CD4_positive: 2 more. 2 assigned.
    expect(got.filter((a) => !a)).toHaveLength(6);
  });

  it("does no division work until Division is the colouring, and none when only the selected population changes", async () => {
    await openWorkspace(ROWS);
    expect(fitted.calls).toBe(0);
    await colourByDivision();
    const after = fitted.calls;
    expect(after).toBeGreaterThan(0);
    const row = [...host.querySelectorAll<HTMLElement>(".pop-row")].find((r) => r.textContent?.includes("CD4_positive"))!;
    await act(async () => { row.click(); await new Promise((r) => setTimeout(r, 20)); });
    expect(drawn.payload!.n_events).toBe(2);
    expect(fitted.calls).toBe(after);
    expect(assigned()).toEqual([true, true]);
  });
});
