// @vitest-environment jsdom
// A version 3 workspace with every registered key set (engine/workspaceKeys.ts) opens in the app
// and comes back on Revert, and what the app saves of it holds only registered keys. Every key
// the saver wrote that the version 3 reader did not list made every workspace with a compensation
// profile refuse to reopen (PERS-1: viewState). The readers that run without the app are in
// workspaceKeys.roundTrip.test.ts. Synthetic files D1 and D2.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceCheckpoint } from "./engine/workspaceHistory";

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
import { saveWorkspaceCheckpoint } from "./engine/workspaceHistory";
import { WORKSPACE_KEYS, WORKSPACE_SAMPLE_KEYS } from "./engine/workspaceKeys";
import { GATING_STATES_FIELD } from "./gatingStates";
import { MIFLOWCYT_AUTHOR_FIELD } from "./reports/miflowcytAuthor";
import { MIN_EVENTS_FIELD } from "./reports/populationChecks";
import { VIEW_STATE_FIELD } from "./workspaceViewState";
import { fullWorkspaceFcs, fullWorkspaceV3 } from "./workspaceKeys.fixture";

const webCrypto = globalThis.crypto;
let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The compensation profile's hashes need Web Crypto's digest.
  vi.stubGlobal("crypto", { subtle: webCrypto.subtle, randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  history.checkpoints = [];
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

async function clickButton(text: string): Promise<void> {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === text);
  expect(button, text).toBeTruthy();
  await act(async () => {
    button!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function openEveryKeyWorkspace(): Promise<Record<string, unknown>> {
  const saved = JSON.parse(JSON.stringify(await fullWorkspaceV3())) as Record<string, unknown>;
  const file = new File([Uint8Array.from([80, 75])], "analysis.gatelab");
  const handle = { kind: "file", name: "analysis.gatelab", getFile: vi.fn().mockResolvedValue(file) } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn().mockResolvedValue([handle]) });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn() });
  vi.mocked(readWorkspaceEnvelopeFromFile).mockResolvedValue({ raw: saved, fcsByPath: fullWorkspaceFcs(), storage: "bundle", portableAssays: null });
  act(() => root.render(<App />));
  await clickButton("Open Workspace…");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  return saved;
}

/** The workspace the app built for its latest checkpoint (workflows/buildWorkspace.ts buildWorkspaceFile). */
function lastBuilt(reason: string): Record<string, unknown> {
  const call = vi.mocked(saveWorkspaceCheckpoint).mock.calls.filter((candidate) => candidate[2] === reason).at(-1);
  expect(call, reason).toBeTruthy();
  return call![1] as unknown as Record<string, unknown>;
}

describe("a version 3 workspace with every key set", () => {
  it("opens, and what the app saves of it holds only registered keys", async () => {
    const saved = await openEveryKeyWorkspace();
    expect(host.textContent).toContain("Opened analysis.gatelab");
    expect(host.textContent).not.toContain("Invalid GateLab workspace");

    const built = lastBuilt("after-workspace-open");
    const registered = Object.keys(WORKSPACE_KEYS);
    // A key the saver writes that the registry does not hold would make the version 3 reader refuse the file.
    expect(Object.keys(built).filter((key) => !registered.includes(key))).toEqual([]);
    const sampleKeys = Object.keys(WORKSPACE_SAMPLE_KEYS);
    for (const sample of built.samples as Record<string, unknown>[]) {
      expect(Object.keys(sample).filter((key) => !sampleKeys.includes(key))).toEqual([]);
    }
    // Saved again as version 3, with every key but those only a hosted session writes and the
    // features, which are stamped when the file is packed.
    expect(built.version).toBe(3);
    const notWritten = ["hostedAssayId", "hostedChannelTransforms", "requiredFeatures"];
    expect(registered.filter((key) => !notWritten.includes(key) && !(key in built))).toEqual([]);
    // The fields the app reads back and writes again, as opened.
    for (const key of ["workspaceId", "strategy", "metadataColumns", "populationMetadata", "populationMetaColumns", MIN_EVENTS_FIELD, MIFLOWCYT_AUTHOR_FIELD]) {
      expect(built[key], key).toEqual(saved[key]);
    }
    expect(built[GATING_STATES_FIELD]).toHaveLength(1);
    expect(built[VIEW_STATE_FIELD]).toMatchObject({ activeTab: "gating", selectedSampleIds: ["file-d1", "file-d2"] });
  });

  it("comes back on Revert", async () => {
    const saved = await openEveryKeyWorkspace();
    expect(host.textContent).toContain("Opened analysis.gatelab");
    const checkpoint: WorkspaceCheckpoint = {
      id: "cp-every-key", workspaceId: String(saved.workspaceId), createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      reason: "after-workspace-open", workspace: saved as never, summary: { samples: 2, gates: 1, populations: 2, bytes: 500 },
    };
    history.checkpoints = [checkpoint];

    await clickButton("Revert workspace…");
    const row = host.querySelector<HTMLElement>(".gl-modal-history-list label");
    expect(row).toBeTruthy();
    act(() => { row!.querySelector("input")!.click(); });
    await clickButton("Revert to this checkpoint");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(host.textContent).not.toContain("Invalid GateLab workspace");
    expect(host.textContent).toContain("Reverted to As opened");
  });
});
