// @vitest-environment jsdom
// Switching a file's instrument in the app first gives each legacy CyTOF gate of a saved gating
// state the transform it is read in now, and says so in one line naming the gates (TI-2,
// gating/legacyTransformChange.ts; memberships are compared event by event in
// gating/legacyTransformChange.test.ts, on the function this calls). Synthetic file D1.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFile } from "./engine/workspace";
import type { WorkspaceCheckpoint } from "./engine/workspaceHistory";
import { cytofFcsFile, legacyTree } from "./gating/cytofGateTransforms.fixture";
import type { SavedGatingState } from "./gatingStates";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => cytofFcsFile(1, 300) };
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

/** A workspace on D1 at cofactor 5, whose gating state "State 1" holds legacy CyTOF gates. */
function workspaceWithLegacyState(): WorkspaceFile {
  const t = legacyTree();
  const gating = { ...t, active_population_id: t.root_population_id, selected_gate_id: null };
  const saved: SavedGatingState = {
    id: "state-1", name: "State 1", savedAt: "2026-12-15T00:00:00.000Z",
    gating: { ...gating, hierarchies: [{ id: "main", name: "Main" }], active_hierarchy_id: "main", stored_hierarchies: [] },
    files: ["file-D1"], file_hierarchies: {}, file_groups: {},
  };
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "workspace-legacy-change",
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    samples: [{ sampleId: "file-D1", fileName: "D1.fcs", dataPath: "data/0_D1.fcs", logicleW: {}, compensationOn: false, instrumentMode: "cytof", cytofCofactor: 5 }],
    activeSample: 0,
    gating,
    scales: { globalScales: {} },
    display: { xChannel: "Nd142Di", yChannel: "Nd144Di", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
    gatingStates: [saved],
  } as unknown as WorkspaceFile;
}

function testFile(name: string): File {
  const bytes = Uint8Array.from([70, 67, 83]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { configurable: true, value: async () => bytes.slice().buffer });
  return file;
}

async function click(button: HTMLElement | undefined, what: string): Promise<void> {
  expect(button, what).toBeTruthy();
  await act(async () => {
    button!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
const buttonByText = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);

describe("switching a file's instrument keeps its legacy CyTOF gates", () => {
  it("records the saved state's gates before the switch, and names them in one line", async () => {
    const workspaceHandle = { kind: "file", name: "cytof.gatelab", getFile: vi.fn().mockResolvedValue(testFile("cytof.gatelab")) } as unknown as FileSystemFileHandle;
    Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([workspaceHandle]) });
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
    Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
    vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({ raw: workspaceWithLegacyState(), fcsByPath: { "data/0_D1.fcs": Uint8Array.from([1]) }, storage: "bundle", portableAssays: null });
    history.checkpoints = [{
      id: "cp-opened", workspaceId: "workspace-legacy-change", createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      reason: "after-workspace-open", workspace: workspaceWithLegacyState(), summary: { samples: 1, gates: 5, populations: 9, bytes: 500 },
    } satisfies WorkspaceCheckpoint];

    act(() => root.render(<App />));
    await click(buttonByText("Open Workspace…"), "Open Workspace…");
    expect(host.textContent).toContain("Opened cytof.gatelab");

    await click(host.querySelector<HTMLButtonElement>(".gl-instrument-menu .gl-menu-trigger") ?? undefined, "instrument menu");
    const flow = [...host.querySelectorAll<HTMLButtonElement>(".gl-menu-item")].find((b) => b.textContent?.trim() === "Flow");
    await click(flow, "Flow");
    expect(host.textContent).toContain("Before switching D1.fcs to Flow, Cells, Live, Blob, Quad and Mixed were given the transform they are read in, so their events stay as they were.");

    // The gating as it is now goes into the "before-revert" checkpoint.
    await click(buttonByText("Revert workspace…"), "Revert workspace…");
    const row = host.querySelector<HTMLElement>(".gl-modal-history-list label")!;
    act(() => { row.querySelector("input")!.click(); });
    await click(buttonByText("Revert to this checkpoint"), "Revert to this checkpoint");
    const calls = vi.mocked(saveWorkspaceCheckpoint).mock.calls.filter((call) => call[2] === "before-revert");
    const ws = calls[calls.length - 1][1] as WorkspaceFile & { gatingStates: SavedGatingState[] };
    expect(ws.samples[0].instrumentMode).toBe("flow");
    const gates = ws.gatingStates[0].gating.gates;
    expect(gates["g-live"]).toMatchObject({ space: "display", transforms: { Nd142Di: { kind: "asinh", cofactor: 5 }, Nd144Di: { kind: "asinh", cofactor: 5 } } });
    expect(gates["g-cells"]).toMatchObject({ space: "display", transforms: { Time: { kind: "identity" }, Event_length: { kind: "identity" } } });
  });
});
