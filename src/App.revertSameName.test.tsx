// @vitest-environment jsdom
//
// Revert workspace… gives each sample back its own loaded file when two loaded files share a name
// (review finding PERS-3, 2026-12-12). Two D1.fcs from batches B1 and B2 ($BTIM 09:00:00 and
// 15:00:00) used to be paired with the checkpoint's declarations by name alone, so both samples
// were rebuilt from the last D1.fcs loaded, and the next save recorded B2's acquisition for the B1
// sample. Pairing is now by the sample the declaration was saved as, else by acquisition identity,
// as opening a workspace pairs them. Synthetic files and population CD4_positive.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

async function clickButton(text: string): Promise<void> {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === text)!;
  expect(button, text).toBeTruthy();
  await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
}

/** FSC-A, CD3 (FITC-A) and CD4 (PE-A): four events, each value + offset. */
function fcsBytes(offset: number, order: "FSC,FITC,PE" | "FSC,PE,FITC" = "FSC,FITC,PE", extraText = ""): Uint8Array {
  const base = [[100, 10, 20], [200, 500, 40], [300, 600, 900], [400, 700, 1000]].map((row) => row.map((v) => v + offset));
  // Columns stored in the order the parameters are declared.
  const rows = order === "FSC,FITC,PE" ? base : base.map(([f, cd3, cd4]) => [f, cd4, cd3]);
  const data = new Uint8Array(rows.length * 12);
  const dv = new DataView(data.buffer);
  rows.forEach((row, e) => row.forEach((v, c) => dv.setFloat32(e * 12 + c * 4, v, true)));
  const params = order === "FSC,FITC,PE"
    ? "/$P1N/FSC-A/$P1B/32/$P1E/0,0/$P1R/1024/$P2N/FITC-A/$P2S/CD3/$P2B/32/$P2E/0,0/$P2R/1024/$P3N/PE-A/$P3S/CD4/$P3B/32/$P3E/0,0/$P3R/1024"
    : "/$P1N/FSC-A/$P1B/32/$P1E/0,0/$P1R/1024/$P2N/PE-A/$P2S/CD4/$P2B/32/$P2E/0,0/$P2R/1024/$P3N/FITC-A/$P3S/CD3/$P3B/32/$P3E/0,0/$P3R/1024";
  const textStart = 64;
  let begin = 0;
  let text = new Uint8Array(0);
  for (let i = 0; i < 4; i++) {
    text = new TextEncoder().encode(
      `/$BYTEORD/1,2,3,4/$DATATYPE/F/$MODE/L/$NEXTDATA/0/$PAR/3/$TOT/${rows.length}` + params + extraText +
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

function twoFileWorkspace(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "workspace-pers3",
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
    ...extra,
  };
}

/**
 * A writable file handle that records every committed write. `holdClose(n)` makes the n-th
 * writable's close() wait until the returned release function is called.
 */
function recordingHandle(name = "analysis.gatelab") {
  const committed: string[] = [];
  const held = new Map<number, () => void>();
  const holds = new Set<number>();
  let opened = 0;
  const handle = {
    kind: "file",
    name,
    getFile: vi.fn().mockResolvedValue(new File(["{}"], name)),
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
  return {
    handle,
    committed,
    holdClose: (n: number) => holds.add(n),
    release: (n: number) => held.get(n)?.(),
    isHeld: (n: number) => held.has(n),
  };
}


/** B1's D1.fcs and B2's D1.fcs (every value + 300), told apart by $BTIM. */
const b1 = () => fcsBytes(0, "FSC,FITC,PE", "/$BTIM/09:00:00/$ETIM/09:10:00/$DATE/01-DEC-2026");
const b2 = () => fcsBytes(300, "FSC,FITC,PE", "/$BTIM/15:00:00/$ETIM/15:10:00/$DATE/01-DEC-2026");

/** Two declarations of D1.fcs, with or without the acquisition identity each was saved with. */
function sameNameWorkspace(withIdentity: boolean): Record<string, unknown> {
  const ws = twoFileWorkspace();
  const samples = ws.samples as Record<string, unknown>[];
  samples[0] = { ...samples[0], sampleId: "file-b1", fileName: "D1.fcs", dataPath: "data/0_D1.fcs", ...(withIdentity ? { identity: { $BTIM: "09:00:00", $ETIM: "09:10:00", $DATE: "01-DEC-2026" } } : {}) };
  samples[1] = { ...samples[1], sampleId: "file-b2", fileName: "D1.fcs", dataPath: "data/1_D1.fcs", ...(withIdentity ? { identity: { $BTIM: "15:00:00", $ETIM: "15:10:00", $DATE: "01-DEC-2026" } } : {}) };
  return ws;
}

/** Open `ws`, revert to the checkpoint (`ws` as opened by default), Save, and read back each sample's $BTIM by id. */
async function revertAndSave(ws: Record<string, unknown>, checkpoint = ws): Promise<Record<string, string | undefined>> {
  const file = recordingHandle();
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([file.handle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({
    raw: ws, fcsByPath: { "data/0_D1.fcs": b1(), "data/1_D1.fcs": b2() }, storage: "reference", portableAssays: null,
  });
  history.checkpoints = [{
    id: "cp-opened", workspaceId: "workspace-pers3", createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    reason: "after-workspace-open", workspace: structuredClone(checkpoint), summary: { samples: 2, gates: 1, populations: 2, bytes: 500 },
  }];

  act(() => root.render(<App />));
  await clickButton("Open Workspace…");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
  expect(container.textContent).toContain("Opened analysis.gatelab");

  await clickButton("Revert workspace…");
  act(() => { container.querySelector<HTMLInputElement>(".gl-modal-history-list label input")!.click(); });
  await clickButton("Revert to this checkpoint");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
  expect(container.textContent).toContain("Reverted to As opened");

  await act(async () => { container.querySelector<HTMLButtonElement>(".gl-side-save")!.click(); await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(file.committed.length).toBeGreaterThan(0);
  const saved = JSON.parse(file.committed.at(-1)!) as { samples: { sampleId: string; identity?: Record<string, string> }[] };
  return Object.fromEntries(saved.samples.map((s) => [s.sampleId, s.identity?.$BTIM]));
}

describe("PERS-3: Revert with two loaded files of one name", () => {
  it("gives each sample back its own file, by the identity each declaration was saved with", async () => {
    expect(await revertAndSave(sameNameWorkspace(true))).toEqual({ "file-b1": "09:00:00", "file-b2": "15:00:00" });
  });

  it("gives each sample back its own file, by sample, when the declarations carry no identity", async () => {
    expect(await revertAndSave(sameNameWorkspace(false))).toEqual({ "file-b1": "09:00:00", "file-b2": "15:00:00" });
  });

  it("pairs by acquisition identity when the checkpoint's samples are not the ones loaded", async () => {
    // The checkpoint declares the two files as samples since removed and added again: B2's first.
    const checkpoint = sameNameWorkspace(true);
    const [first, second] = checkpoint.samples as Record<string, unknown>[];
    checkpoint.samples = [
      { ...second, sampleId: "file-earlier-b2", dataPath: "data/0_D1.fcs" },
      { ...first, sampleId: "file-earlier-b1", dataPath: "data/1_D1.fcs" },
    ];
    expect(await revertAndSave(sameNameWorkspace(true), checkpoint)).toEqual({ "file-earlier-b2": "15:00:00", "file-earlier-b1": "09:00:00" });
  });
});
