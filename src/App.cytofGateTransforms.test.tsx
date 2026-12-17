// @vitest-environment jsdom
// Opening a workspace of legacy CyTOF gates in the app, and reverting to a checkpoint of it, give
// each gate its files' transform, with a copy of the tree for the file at another cofactor, and
// say so in the side pane (gating/cytofGateTransforms.ts; the memberships are compared event by
// event in workflows/sessionFromWorkspace.cytofTransforms.test.ts, on the function both paths call).
// Synthetic files D1/D2/D3.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFile } from "./engine/workspace";
import type { WorkspaceCheckpoint } from "./engine/workspaceHistory";
import { cytofFcsFile, legacyTree } from "./gating/cytofGateTransforms.fixture";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
// Each FCS file's first byte names its donor.
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: (buffer: ArrayBuffer) => cytofFcsFile(new Uint8Array(buffer)[0] || 1, 300) };
});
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
import { saveWorkspaceCheckpoint } from "./engine/workspaceHistory";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function legacyWorkspace(): WorkspaceFile {
  const t = legacyTree();
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "workspace-cytof-transforms",
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    samples: [1, 2, 3].map((d, i) => ({
      sampleId: `file-D${d}`, fileName: `D${d}.fcs`, dataPath: `data/${i}_D${d}.fcs`, logicleW: {}, compensationOn: false,
      instrumentMode: "cytof", cytofCofactor: d === 2 ? 10 : 5,
    })),
    activeSample: 0,
    gating: { ...t, active_population_id: t.root_population_id, selected_gate_id: null },
    scales: { globalScales: {} },
    display: { xChannel: "Nd142Di", yChannel: "Nd144Di", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
  } as WorkspaceFile;
}
const fcsByPath = () => Object.fromEntries([1, 2, 3].map((d, i) => [`data/${i}_D${d}.fcs`, Uint8Array.from([d])]));

function testFile(name: string): File {
  const bytes = Uint8Array.from([70, 67, 83]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { configurable: true, value: async () => bytes.slice().buffer });
  return file;
}

async function clickButton(text: string): Promise<void> {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === text)!;
  expect(button, text).toBeTruthy();
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

const NOTE = "D2.fcs is shown at another arcsinh cofactor than the other files, so it now has its own copy of Live, Blob, Quad and Mixed, read at its own cofactor; no count changes.";

/** The gating of the last "before-revert" checkpoint: the app's gating when the revert began. */
function gatingBeforeLastRevert(): WorkspaceFile {
  const calls = vi.mocked(saveWorkspaceCheckpoint).mock.calls.filter((call) => call[2] === "before-revert");
  return calls[calls.length - 1][1] as WorkspaceFile;
}

function expectMigrated(ws: WorkspaceFile): void {
  const g = ws.gating;
  expect(g.gates["g-live"].transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor: 5 }, Nd144Di: { kind: "asinh", cofactor: 5 } });
  expect(g.gates["g-cells"].transforms).toEqual({ Time: { kind: "identity" }, Event_length: { kind: "identity" } });
  const copy = g.hierarchies!.find((h) => h.owner_sample_id === "file-D2")!;
  expect(copy).toMatchObject({ name: "D2.fcs · Main", source_hierarchy_id: "main" });
  const stored = g.stored_hierarchies!.find((h) => h.id === copy.id)!;
  const live = Object.values(stored.gates!).find((gate) => gate.name === "Live")!;
  expect(live.transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor: 10 }, Nd144Di: { kind: "asinh", cofactor: 10 } });
  expect(ws.samples.map((s) => s.hierarchyId === copy.id)).toEqual([false, true, false]);
}

describe("the app opens legacy CyTOF gates with their files' transforms", () => {
  it("on a workspace file open, and on Revert to a checkpoint", async () => {
    const workspaceHandle = { kind: "file", name: "cytof.gatelab", getFile: vi.fn().mockResolvedValue(testFile("cytof.gatelab")) } as unknown as FileSystemFileHandle;
    Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([workspaceHandle]) });
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
    Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
    vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({ raw: legacyWorkspace(), fcsByPath: fcsByPath(), storage: "bundle", portableAssays: null });
    history.checkpoints = [{
      id: "cp-opened", workspaceId: "workspace-cytof-transforms", createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      reason: "after-workspace-open", workspace: legacyWorkspace(), summary: { samples: 3, gates: 5, populations: 9, bytes: 500 },
    } satisfies WorkspaceCheckpoint];

    act(() => root.render(<App />));
    await clickButton("Open Workspace…");
    expect(host.textContent).toContain("Opened cytof.gatelab");
    expect(host.querySelector(".gl-transform-copies-line")?.textContent).toContain(NOTE);

    // Revert: the gating as opened goes into the "before-revert" checkpoint; the checkpoint's own
    // legacy gating is migrated again as it opens.
    const revert = async () => {
      await clickButton("Revert workspace…");
      const row = host.querySelector<HTMLElement>(".gl-modal-history-list label")!;
      act(() => { row.querySelector("input")!.click(); });
      await clickButton("Revert to this checkpoint");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    };
    await revert();
    expectMigrated(gatingBeforeLastRevert());
    expect(host.querySelector(".gl-transform-copies-line")?.textContent).toContain(NOTE);
    await revert();
    expectMigrated(gatingBeforeLastRevert());

    // The note can be put away.
    await clickButton("Hide");
    expect(host.querySelector(".gl-transform-copies-line")).toBeNull();
  });
});
