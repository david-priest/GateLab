// @vitest-environment jsdom
//
// Revert made while the local reference-workspace autosave is still writing: the reverted
// workspace is not marked saved by that write, and the next autosave writes it (review finding
// PERS-4, 2026-12-12, a gap in U1). Before, Revert set dirty without a new edit revision, so the
// autosave's revision check passed when its write of the pre-revert state landed: the file held
// FIRST, the screen CD4_positive, and the header said saved. Synthetic D1/D2, population
// CD4_positive renamed FIRST, then reverted to the "As opened" checkpoint.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFile } from "./engine/workspace";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));
vi.mock("./engine/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspace")>();
  return { ...actual, readWorkspaceEnvelopeFromFile: vi.fn() };
});
const history = vi.hoisted(() => ({ checkpoints: [] as unknown[] }));
vi.mock("./engine/workspaceHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspaceHistory")>();
  return {
    ...actual,
    listWorkspaceCheckpoints: vi.fn(async () => history.checkpoints),
    saveWorkspaceCheckpoint: vi.fn(async () => "saved"),
    requestPersistentWorkspaceHistory: vi.fn(async () => null),
  };
});

import App from "./App";
import { readWorkspaceEnvelopeFromFile } from "./engine/workspace";

let root: Root;
let container: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
});

const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
async function advance(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/** FSC-A, CD3 (FITC-A) and CD4 (PE-A): four events. */
function fcsBytes(offset: number): Uint8Array {
  const rows = [[100, 10, 20], [200, 500, 40], [300, 600, 900], [400, 700, 1000]].map((row) => row.map((v) => v + offset));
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
  const head = "FCS3.1    " + [textStart, textStart + text.length - 1, begin, begin + data.length - 1, 0, 0]
    .map((n) => String(n).padStart(8)).join("");
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(text, textStart);
  out.set(data, begin);
  return out;
}

const workspaceFile = {
  format: "gatelab-workspace",
  version: 2,
  workspaceId: "workspace-pers4",
  savedAt: "2026-12-07T00:00:00.000Z",
  app: "GateLab",
  samples: [
    { sampleId: "file-d1", fileName: "D1.fcs", dataPath: "data/0_D1.fcs", logicleW: {}, compensationOn: false, metadata: {} },
    { sampleId: "file-d2", fileName: "D2.fcs", dataPath: "data/1_D2.fcs", logicleW: {}, compensationOn: false, metadata: {} },
  ],
  activeSample: 0,
  gating: {
    gates: {
      g1: { gate_id: "g1", name: "CD4_positive", gate_type: "rectangle", x_channel: "CD3", y_channel: "CD4", vertices: [[0, 500], [1100, 1100]], color: "#000000", label_offset: null },
    },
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
} as unknown as WorkspaceFile;

async function renamePopulation(name: string): Promise<void> {
  const label = container.querySelector<HTMLElement>('.pop-row[data-pop-id="p1"] .pop-row-name')!;
  await act(async () => { label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  const input = container.querySelector<HTMLInputElement>(".pop-row-name-input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}

/** A writable handle that records each committed write; `hold(n)` holds the n-th writable at close(). */
function recordingHandle() {
  const committed: string[] = [];
  const held = new Map<number, () => void>();
  const holds = new Set<number>();
  let opened = 0;
  const handle = {
    kind: "file",
    name: "analysis.gatelab",
    getFile: vi.fn().mockResolvedValue(new File(["{}"], "analysis.gatelab")),
    queryPermission: vi.fn(async () => "granted"),
    requestPermission: vi.fn(async () => "granted"),
    createWritable: vi.fn(async () => {
      const index = ++opened;
      let pending = "";
      return {
        write: vi.fn(async (data: BlobPart) => {
          pending = typeof data === "string" ? data : data instanceof Blob ? await data.text() : new TextDecoder().decode(data as Uint8Array);
        }),
        close: vi.fn(() => {
          const commit = () => { committed.push(pending); };
          if (!holds.has(index)) { commit(); return Promise.resolve(); }
          return new Promise<void>((resolve) => { held.set(index, () => { commit(); resolve(); }); });
        }),
        abort: vi.fn(async () => undefined),
      };
    }),
  } as unknown as FileSystemFileHandle;
  return { handle, committed, hold: (n: number) => holds.add(n), release: (n: number) => held.get(n)?.(), isHeld: (n: number) => held.has(n) };
}
const populationName = (written: string) => (JSON.parse(written) as { gating: { populations: Record<string, { name: string }> } }).gating.populations.p1.name;
async function clickButton(text: string): Promise<void> {
  const button = buttons().find((candidate) => candidate.textContent === text);
  expect(button, text).toBeTruthy();
  await act(async () => { button!.click(); await vi.advanceTimersByTimeAsync(20); });
}

describe("PERS-4: Revert while the local autosave is writing", () => {
  it("leaves the reverted workspace unsaved until an autosave writes it", async () => {
    const file = recordingHandle();
    Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([file.handle]) });
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
    Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
    vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
      raw: workspaceFile, fcsByPath: { "data/0_D1.fcs": fcsBytes(0), "data/1_D2.fcs": fcsBytes(5) }, storage: "reference", portableAssays: null,
    });
    history.checkpoints = [{
      id: "cp-opened", workspaceId: "workspace-pers4", createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      reason: "after-workspace-open", workspace: structuredClone(workspaceFile), summary: { samples: 2, gates: 1, populations: 2, bytes: 500 },
    }];

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => root.render(<App />));
    await clickButton("Open Workspace…");
    await advance(300);
    expect(container.textContent).toContain("Opened analysis.gatelab");

    await renamePopulation("FIRST");
    // The 15 s autosave starts; its write of FIRST is held at close().
    file.hold(1);
    await advance(15001);
    expect(file.isHeld(1)).toBe(true);

    await clickButton("Revert workspace…");
    act(() => { container.querySelector<HTMLInputElement>(".gl-modal-history-list label input")!.click(); });
    await clickButton("Revert to this checkpoint");
    await advance(300);
    expect(container.textContent).toContain("Reverted to As opened");
    expect(container.querySelector('.pop-row[data-pop-id="p1"] .pop-row-name')!.textContent).toBe("CD4_positive");

    // The autosave's FIRST lands after the revert: the workspace is still unsaved.
    await act(async () => { file.release(1); await Promise.resolve(); });
    await advance(0);
    expect(file.committed.map(populationName)).toEqual(["FIRST"]);
    expect(container.textContent).toContain("analysis.gatelab (unsaved)");

    // The next autosave writes the reverted workspace and marks it saved.
    await advance(15001);
    expect(file.committed.map(populationName)).toEqual(["FIRST", "CD4_positive"]);
    expect(container.textContent).not.toContain("analysis.gatelab (unsaved)");
  });
});
