// @vitest-environment jsdom
//
// Removing a file that tailors a gate takes its file-owned copy of the tree with it, from the undo
// history too, so the remaining workspace still saves: the workspace validator refuses a copy that
// names an owner that is no longer a sample (review finding U17, 2026-12-10). A gating state saved
// while the file tailored, restored after the file was removed, leaves the copy out too (CORE-1,
// 2026-12-12). Synthetic D1/D2, channels FSC-A/SSC-A; D1 holds events at 100..102, D2 at 200..203.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import { readWorkspaceEnvelope } from "./engine/workspace";

const plotHarness: { props: Record<string, any> | null } = { props: null };
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: Record<string, any>) => { plotHarness.props = props; return null; },
}));
function syntheticFcs(seed: number): FcsFile {
  const count = seed === 1 ? 3 : 4;
  return {
    version: "FCS3.1", nEvents: count, instrument: "flow", keywords: {},
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [
      Float32Array.from({ length: count }, (_, index) => seed * 100 + index),
      Float32Array.from({ length: count }, (_, index) => seed * 100 + index + 10),
    ],
    spillover: null,
  };
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: (buffer: ArrayBuffer) => syntheticFcs(new Uint8Array(buffer)[0]) };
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

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
const downloads: { name: string; blob: Blob }[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  downloads.length = 0;
  URL.createObjectURL = (blob: Blob) => { downloads.push({ name: "", blob }); return "blob:save"; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (downloads.length) downloads[downloads.length - 1].name = this.download;
  });
  plotHarness.props = null;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); plotHarness.props = null; uuid = 0; });

function fcsFile(name: string, seed: number): File {
  const bytes = Uint8Array.from([seed]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}
async function settle(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
const text = () => host.textContent?.replace(/\s+/g, " ") ?? "";
const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((r) => r.textContent?.includes(name))!;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")].find((b) => b.textContent?.trim() === label);
const card = (name: string) => [...host.querySelectorAll<HTMLElement>(".gate-card")].find((c) => c.textContent?.startsWith(name))!;
async function view(name: string) { act(() => fileRow(name).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }))); await settle(); }

describe("U17: removing a file that tailors a gate", () => {
  it("leaves a workspace that still saves, with only the remaining file", async () => {
    act(() => root.render(<App />));
    const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
    Object.defineProperty(input, "files", { configurable: true, value: [fcsFile("D1.fcs", 1), fcsFile("D2.fcs", 2)] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    for (let i = 0; i < 100 && host.querySelectorAll(".gl-sample-row").length < 2; i++) await settle();

    // Gate "Cells" for the tree, with its population.
    act(() => plotHarness.props!.onNewGate({ gate_type: "rectangle", vertices: [[0, 0], [188, 188]], x_channel: "FSC-A", y_channel: "SSC-A" }));
    const nameInput = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))!.querySelector("input")!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Cells"); nameInput.dispatchEvent(new Event("input", { bubbles: true })); });
    const createPop = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) => i.parentElement?.textContent?.includes("Also create a population"))!;
    if (!createPop.checked) act(() => createPop.click());
    act(() => button("Create")!.click());
    await settle();

    // D2 tailors it.
    await view("D2.fcs");
    act(() => card("Cells").querySelector<HTMLInputElement>(".gate-tailor-switch input")!.click());
    await settle();
    const gateId = plotHarness.props!.payload.gates.find((g: { name: string }) => g.name.startsWith("Cells")).gate_id;
    act(() => plotHarness.props!.onGateEdit({ gate_id: gateId, vertices: [[150, 150], [250, 250]] }));
    await settle();
    expect(host.querySelector(".gl-sample-tree-summary")?.getAttribute("title")).toBe("2 files · 1 tailored");

    // Manage files → select D2 → Remove.
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Manage files…")!.click());
    act(() => host.querySelector<HTMLInputElement>('input[aria-label="Select D2.fcs for management"]')!.click());
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove selected…")!.click());
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(2);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await settle();
    expect(host.querySelectorAll(".gl-sample-row")).toHaveLength(1);
    expect(fileRow("D1.fcs")).toBeDefined();

    // Save (no File System Access here, so it downloads).
    await act(async () => { host.querySelector<HTMLButtonElement>(".gl-side-save")!.click(); });
    await settle(4);

    expect(text().match(/[^.]*names a file owner that is not in the workspace[^.]*\./)?.[0] ?? null).toBeNull();
    expect(downloads).toHaveLength(1);
    // The saved file reopens (readWorkspaceEnvelope validates it) and holds D1 only.
    const { raw } = readWorkspaceEnvelope(new Uint8Array(await downloads[0].blob.arrayBuffer()));
    expect(JSON.stringify(raw).match(/D\d\.fcs/g)?.filter((n, i, all) => all.indexOf(n) === i)).toEqual(["D1.fcs"]);

    // Undo and Redo after the removal cannot bring the removed file's copy back: each state still saves.
    const key = (init: KeyboardEventInit) => act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, ...init })); });
    for (const step of [{ key: "z" }, { key: "z" }, { key: "z" }, { key: "z", shiftKey: true }, { key: "z", shiftKey: true }]) {
      key(step);
      await settle();
      const before = downloads.length;
      await act(async () => { host.querySelector<HTMLButtonElement>(".gl-side-save")!.click(); });
      await settle(4);
      expect(text().match(/[^.]*names a file owner that is not in the workspace[^.]*\./)?.[0] ?? null).toBeNull();
      expect(downloads).toHaveLength(before + 1);
      const saved = readWorkspaceEnvelope(new Uint8Array(await downloads.at(-1)!.blob.arrayBuffer())).raw;
      expect(JSON.stringify(saved)).not.toContain("D2.fcs");
    }
  });
});

describe("CORE-1: restoring a gating state saved while a removed file tailored a gate", () => {
  it("leaves the removed file's copy out, so the workspace still saves", async () => {
    act(() => root.render(<App />));
    const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
    Object.defineProperty(input, "files", { configurable: true, value: [fcsFile("D1.fcs", 1), fcsFile("D2.fcs", 2)] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    for (let i = 0; i < 100 && host.querySelectorAll(".gl-sample-row").length < 2; i++) await settle();

    act(() => plotHarness.props!.onNewGate({ gate_type: "rectangle", vertices: [[0, 0], [188, 188]], x_channel: "FSC-A", y_channel: "SSC-A" }));
    const nameInput = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))!.querySelector("input")!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Cells"); nameInput.dispatchEvent(new Event("input", { bubbles: true })); });
    const createPop = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) => i.parentElement?.textContent?.includes("Also create a population"))!;
    if (!createPop.checked) act(() => createPop.click());
    act(() => button("Create")!.click());
    await settle();

    // D2 tailors Cells.
    await view("D2.fcs");
    act(() => card("Cells").querySelector<HTMLInputElement>(".gate-tailor-switch input")!.click());
    await settle();
    const gateId = plotHarness.props!.payload.gates.find((g: { name: string }) => g.name.startsWith("Cells")).gate_id;
    act(() => plotHarness.props!.onGateEdit({ gate_id: gateId, vertices: [[150, 150], [250, 250]] }));
    await settle();
    expect(host.querySelector(".gl-sample-tree-summary")?.getAttribute("title")).toBe("2 files · 1 tailored");

    // Gating states… → save "With D2".
    act(() => button("Gating states…")!.click());
    const field = host.querySelector<HTMLInputElement>(".gl-modal-gating-states .gl-gating-state-save input")!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "With D2"); field.dispatchEvent(new Event("input", { bubbles: true })); });
    act(() => button("Save the current gating")!.click());
    await settle();
    act(() => button("Close")!.click());

    // The tree's Cells moves after the state was saved, so restoring it changes the gating.
    await view("D1.fcs");
    const treeGateId = plotHarness.props!.payload.gates.find((g: { name: string }) => g.name.startsWith("Cells")).gate_id;
    act(() => plotHarness.props!.onGateEdit({ gate_id: treeGateId, vertices: [[10, 10], [150, 150]] }));
    await settle();

    // Manage files → remove D2.
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Manage files…")!.click());
    act(() => host.querySelector<HTMLInputElement>('input[aria-label="Select D2.fcs for management"]')!.click());
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove selected…")!.click());
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(2);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await settle();
    expect(host.querySelectorAll(".gl-sample-row")).toHaveLength(1);

    // Gating states… → restore "With D2".
    act(() => button("Gating states…")!.click());
    act(() => host.querySelector<HTMLInputElement>(".gl-modal-gating-states .gl-modal-history-list label input[type=\"radio\"]")!.click());
    act(() => button("Restore this state")!.click());
    await settle();
    expect(text()).toContain('Gating state "With D2" restored');

    // Save (downloads): no refusal, and the file reopens with D1 only and the tree's Cells gate.
    await act(async () => { host.querySelector<HTMLButtonElement>(".gl-side-save")!.click(); });
    await settle(4);
    expect(text().match(/[^.]*names a file owner that is not in the workspace[^.]*\./)?.[0] ?? null).toBeNull();
    expect(downloads).toHaveLength(1);
    const { raw } = readWorkspaceEnvelope(new Uint8Array(await downloads[0].blob.arrayBuffer()));
    const saved = raw as { samples: { fileName: string }[]; gating: { gates: Record<string, { name: string; vertices: number[][] }>; hierarchies?: { owner_sample_id?: string }[] } };
    expect(saved.samples.map((sample) => sample.fileName)).toEqual(["D1.fcs"]);
    expect(JSON.stringify(saved.gating)).not.toContain("D2.fcs");
    expect((saved.gating.hierarchies ?? []).filter((tree) => tree.owner_sample_id)).toEqual([]);
    // The tree's Cells, not D2's tailored [[150, 150], [250, 250]].
    expect(Object.values(saved.gating.gates).map((gate) => [gate.name, gate.vertices])).toEqual([["Cells gate", [[0, 0], [188, 188]]]]);
  });
});
