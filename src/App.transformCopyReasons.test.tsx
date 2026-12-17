// @vitest-environment jsdom
// The copy of the tree that opening a workspace of legacy CyTOF gates makes for a file at another
// cofactor gives each of its gates a tailoring reason (withTransformCopyReasons), which the
// workspace saves; reopened, the copy is not made again and the reasons come back as saved.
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

import { TAILORING_REASONS_FIELD } from "./reports/tailoringReport";

/** The workspace of the last "before-revert" checkpoint: what the app saved when the revert began. */
function savedBeforeLastRevert(): WorkspaceFile {
  const calls = vi.mocked(saveWorkspaceCheckpoint).mock.calls.filter((call) => call[2] === "before-revert");
  return calls[calls.length - 1][1] as WorkspaceFile;
}

/** The reasons a saved workspace holds for the gates of D2's copy, by gate name. */
function copyReasons(ws: WorkspaceFile): Record<string, string> {
  const copy = ws.gating.hierarchies!.find((h) => h.owner_sample_id === "file-D2")!;
  expect(copy, "D2's copy").toBeTruthy();
  const stored = ws.gating.stored_hierarchies!.find((h) => h.id === copy.id)!;
  const reasons = ((ws as unknown as Record<string, unknown>)[TAILORING_REASONS_FIELD] ?? {}) as Record<string, Record<string, string>>;
  return Object.fromEntries(Object.entries(reasons[copy.id] ?? {}).map(([gateId, reason]) => [stored.gates![gateId]?.name ?? gateId, reason]));
}

const LIVE_REASON = "Given its own copy when the workspace was opened, so that its count stays as it was: this file reads Nd142Di at arcsinh cofactor 10 (the tree: arcsinh cofactor 5), Nd144Di at arcsinh cofactor 10 (the tree: arcsinh cofactor 5).";

describe("the copies opening makes for legacy CyTOF gates carry tailoring reasons", () => {
  it("saved after the open, and back as saved when the workspace is reopened", async () => {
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

    const revertToFirst = async () => {
      await clickButton("Revert workspace…");
      const row = host.querySelector<HTMLElement>(".gl-modal-history-list label")!;
      act(() => { row.querySelector("input")!.click(); });
      await clickButton("Revert to this checkpoint");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    };

    // After the open: the workspace as saved holds a reason for every gate of D2's copy.
    await revertToFirst();
    const opened = savedBeforeLastRevert();
    const reasons = copyReasons(opened);
    expect(Object.keys(reasons).sort()).toEqual(["Blob", "Live", "Mixed", "Quad"]);
    expect(reasons.Live).toBe(LIVE_REASON);
    for (const reason of Object.values(reasons)) expect(reason).toMatch(/^Given its own copy when the workspace was opened, so that its count stays as it was: this file reads .+ \(the tree: .+\)\.$/);

    // Reopened as saved (the copy exists already, so opening makes none): the reasons come back
    // from the workspace, and the next save holds them again.
    history.checkpoints = [{
      id: "cp-saved", workspaceId: "workspace-cytof-transforms", createdAt: new Date(Date.now() - 60_000).toISOString(),
      reason: "after-workspace-open", workspace: opened, summary: { samples: 3, gates: 5, populations: 9, bytes: 500 },
    } satisfies WorkspaceCheckpoint];
    await revertToFirst();
    await revertToFirst();
    expect(copyReasons(savedBeforeLastRevert())).toEqual(reasons);
  });
});
