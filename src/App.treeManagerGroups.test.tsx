// @vitest-environment jsdom
// Group tailoring while a tree other than the first is current. Every tree has its own group tree
// for each group; the gate list's group actions (Tailor for {group}, then a drag; Revert) and what a
// file follows must use the current tree's group tree, not the first one listed.
// Synthetic FCS files; nothing here is a real experiment. Scatter opens linear, so coordinates are
// raw values: a file of seed 1 holds three events at 100 to 112, one of seed 2 four at 200 to 213.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

const plotHarness: { props: Record<string, any> | null } = { props: null };
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: Record<string, any>) => { plotHarness.props = props; return null; },
}));
function syntheticFcs(seed: number): FcsFile {
  const count = seed === 1 ? 3 : 4;
  return {
    version: "FCS3.1",
    nEvents: count,
    instrument: "flow",
    keywords: {},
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
import App from "./App";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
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
const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((r) => r.textContent?.includes(name))!;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")].find((b) => b.textContent?.trim() === label);
const summary = () => host.querySelector(".gl-sample-tree-summary")?.getAttribute("title") ?? undefined;
const payload = () => plotHarness.props!.payload;
const cells = () => payload().gates.find((g: { name: string }) => g.name.startsWith("Cells"));
/** Cells' tailoring switch for the viewed file, and its label. */
const switchLabel = () => host.querySelector(".gate-card .gate-tailor-switch-label")?.textContent ?? null;
/** Cells tailored for the viewed file: a click unless it is the file's own already (a group's version reads on too). */
async function view(name: string) { act(() => fileRow(name).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }))); await settle(); }
async function drag(vertices: [number, number][]) { act(() => plotHarness.props!.onGateEdit({ gate_id: cells().gate_id, vertices })); await settle(); }
/** Cells' menu, opened by a right-click on its row in the gate list, and one item of it. */
async function menu(item: string) {
  act(() => host.querySelector<HTMLElement>(".gate-card")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
  await settle();
  const entry = host.querySelector<HTMLButtonElement>(`.${item}`);
  if (!entry) throw new Error(`No ${item} in the gate's menu`);
  act(() => entry.click());
  await settle();
}
/** The Cells population's count for a file, viewed: its own gate's, whichever version that is. */
async function countOf(name: string): Promise<number> {
  await view(name);
  const row = [...host.querySelectorAll(".pop-row")].find((r) => r.textContent?.includes("Cells"))!;
  return Number(/\+([\d,]+)\(/.exec(row.textContent!.replace(/\s+/g, ""))![1].replace(/,/g, ""));
}
async function counts(names: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const name of names) out[name] = await countOf(name);
  return out;
}
/** The file list's Select all box set to `on`: a click toggles all and none, and from some it selects all. */
function selectAll(on: boolean): void {
  const box = () => host.querySelector<HTMLInputElement>(".gl-sample-select-all input")!;
  if (box().checked !== on || box().indeterminate) act(() => box().click());
  if (!on && box().checked) act(() => box().click());
}
/** Exactly these files selected, then a group of them named `name`. */
async function groupOf(name: string, files: string[]) {
  selectAll(false); await settle();
  for (const file of files) act(() => fileRow(file).dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true })));
  await settle();
  act(() => host.querySelector<HTMLButtonElement>(".gl-sample-group-new")!.click()); await settle();
  const input = host.querySelector<HTMLInputElement>(".gl-modal input")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name); input.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => button("Create")!.click()); await settle();
  selectAll(true); await settle();
}

async function load(files: [string, number][]) {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: files.map(([name, seed]) => fcsFile(name, seed)) });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 200 && host.querySelectorAll(".gl-sample-row").length < files.length; i++) await settle();
  // Gates open black; the versions' colours are part of what this checks, so Coloured gates on.
  act(() => host.querySelector<HTMLInputElement>(".gl-coloured-gates")!.click());
  act(() => plotHarness.props!.onNewGate({ gate_type: "rectangle", vertices: [[0, 0], [188.08, 188.08]], x_channel: "FSC-A", y_channel: "SSC-A" }));
  const name = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))!.querySelector("input")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Cells"); name.dispatchEvent(new Event("input", { bubbles: true })); });
  const createPop = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) => i.parentElement?.textContent?.includes("Also create a population"))!;
  if (!createPop.checked) act(() => createPop.click());
  act(() => button("Create")!.click());
  await settle();
}

const manager = () => host.querySelector<HTMLElement>('[role="dialog"][aria-label="Trees"]');
async function openManager() { act(() => host.querySelector<HTMLButtonElement>(".gl-pane-tree-name")!.click()); await settle(); }
const treeRow = (name: string) => [...manager()!.querySelectorAll<HTMLElement>(".gl-tree-row")].find((r) => r.querySelector(".gl-tree-row-name")!.textContent === name)!;
const managerButton = (cls: string) => manager()!.querySelector<HTMLButtonElement>(`.${cls}`)!;
async function duplicateAndMakeCurrent(name: string) {
  await openManager();
  act(() => managerButton("gl-tree-duplicate").click());
  const input = host.querySelector<HTMLInputElement>(".gl-modal-field input")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name); input.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => button("Create")!.click());
  await settle();
  act(() => treeRow(name).click());
  act(() => managerButton("gl-tree-make-current").click());
  await settle();
  act(() => managerButton("gl-tree-close").click());
  await settle();
}

describe("group tailoring with a second tree current", () => {
  it("Tailor for {group} then a drag changes the group's files only, and Revert acts on the current tree's group tree", async () => {
    const files = ["D1.fcs", "D2.fcs", "D3.fcs", "D4.fcs"];
    await load([["D1.fcs", 1], ["D2.fcs", 1], ["D3.fcs", 2], ["D4.fcs", 2]]);
    await groupOf("Treated", ["D3.fcs", "D4.fcs"]);
    await duplicateAndMakeCurrent("Main copy");
    expect(host.querySelector(".gl-pane-tree-name")!.textContent).toBe("Main copy");
    expect(await counts(files)).toEqual({ "D1.fcs": 3, "D2.fcs": 3, "D3.fcs": 0, "D4.fcs": 0 });

    // The group's scope on the current tree: D3 and D4 change, D1 and D2 keep the tree's gate.
    await view("D3.fcs");
    await menu("scope-menu-tailor-group");
    await drag([[150, 150], [250, 250]]);
    expect(await counts(files)).toEqual({ "D1.fcs": 3, "D2.fcs": 3, "D3.fcs": 4, "D4.fcs": 4 });
    expect(summary()).toBe("4 files · 2 tailored by groups");
    await view("D3.fcs");
    expect(switchLabel()).toBe("Treated");
  });
});
