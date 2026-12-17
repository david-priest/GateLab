// @vitest-environment jsdom
// The tree manager in the app. A workspace may hold several trees; one is current and every file
// is gated with it, each through its own tailoring. Opened from the tree's name in the Populations
// header: a duplicate carries D1's tailoring, a new tree carries none, and making a tree current
// gives each file its tailoring of that tree back, the other trees' kept and not shown as the
// file's. Import adds a gating template as a tree beside the current one; Export writes the
// selected tree. Synthetic FCS files: seed 1 holds three events at 100 to 112.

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
const downloads: { name: string; blob: Blob }[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  downloads.length = 0;
  URL.createObjectURL = (blob: Blob) => { downloads.push({ name: "", blob }); return "blob:export"; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads[downloads.length - 1].name = this.download;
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
function textFile(name: string, text: string): File {
  const bytes = new TextEncoder().encode(text);
  const f = new File([bytes], name);
  Object.defineProperty(f, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return f;
}
async function settle(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((r) => r.textContent?.includes(name))!;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")].find((b) => b.textContent?.trim() === label);
const cells = () => plotHarness.props!.payload.gates.find((g: { name: string }) => g.name.startsWith("Cells"));
const cellsSwitch = () => host.querySelector<HTMLInputElement>(".gate-card .gate-tailor-switch input")!;
const badge = (name: string) => fileRow(name).querySelector(".gl-sample-tailored")?.textContent ?? null;
async function view(name: string) { act(() => fileRow(name).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }))); await settle(); }
async function drag(vertices: [number, number][]) { act(() => plotHarness.props!.onGateEdit({ gate_id: cells().gate_id, vertices })); await settle(); }
async function countOf(name: string): Promise<number | null> {
  await view(name);
  const row = [...host.querySelectorAll(".pop-row")].find((r) => r.textContent?.includes("Cells"));
  if (!row) return null;
  return Number(/\+([\d,]+)\(/.exec(row.textContent!.replace(/\s+/g, ""))![1].replace(/,/g, ""));
}

async function load(files: [string, number][]) {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: files.map(([name, seed]) => fcsFile(name, seed)) });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 200 && host.querySelectorAll(".gl-sample-row").length < files.length; i++) await settle();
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
const treeNames = () => [...manager()!.querySelectorAll(".gl-tree-row-name")].map((n) => n.textContent);
const managerButton = (cls: string) => manager()!.querySelector<HTMLButtonElement>(`.${cls}`)!;
async function makeCurrent(name: string) {
  act(() => treeRow(name).click());
  act(() => managerButton("gl-tree-make-current").click());
  await settle();
}
async function nameAndCreate(cls: string, name: string) {
  act(() => managerButton(cls).click());
  const input = host.querySelector<HTMLInputElement>(".gl-modal-field input")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name); input.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => button("Create")!.click());
  await settle();
}

/** A template with one rectangle on FSC-A and SSC-A, holding D1's three events. */
const TEMPLATE = {
  format: "gatelab-gating-template", version: 1, app: "GateLab test", savedAt: "2026-12-05T00:00:00Z",
  source: { workspaceId: null, fileName: "old.fcs", files: 1, instrument: "flow" },
  tree: {
    name: "Sort",
    gates: {
      r: { gate_id: "r", name: "CD4_positive", gate_type: "rectangle", x_channel: "FSC-A", y_channel: "SSC-A", space: "raw",
        vertices: [[0, 0], [150, 150]], color: "#000", label_offset: null },
    },
    gate_order: ["r"],
    populations: {
      root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["p"], event_count: null, percent_of_parent: 100 },
      p: { population_id: "p", name: "CD4_positive", gate_refs: [{ gate_id: "r", include: true }], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
    },
    root_population_id: "root",
  },
  channels: [{ key: "FSC-A", pnn: "FSC-A", marker: null }, { key: "SSC-A", pnn: "SSC-A", marker: null }],
  scales: null, cytof_cofactor: null, compensation: null, fixed_transforms: [], notes: [],
};

describe("the tree manager in the app", () => {
  it("opens from the tree's name; a duplicate carries tailoring, and each tree keeps its own while another is current", async () => {
    await load([["D1.fcs", 1], ["D2.fcs", 1]]);
    // D1 tailors Cells to hold none of its events.
    await view("D1.fcs");
    act(() => cellsSwitch().click()); await settle();
    await drag([[0, 0], [1, 1]]);
    expect(await countOf("D1.fcs")).toBe(0);
    expect(await countOf("D2.fcs")).toBe(3);
    expect(badge("D1.fcs")).toBe("1");

    // The header names the tree after "Tree:"; a click opens the manager with that tree current.
    expect(host.querySelector(".gl-pane-tree-name")!.previousElementSibling!.textContent).toBe("Tree:");
    expect(host.querySelector(".gl-pane-tree-name")!.textContent).toBe("Main");
    // Population review is a ⋯ menu item, not a header button.
    expect([...host.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "Open population review" || b.textContent === "Review")).toBe(false);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Populations actions"]')!.click());
    const review = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.trim() === "Population review…");
    expect(review).toBeDefined();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Populations actions"]')!.click());
    await openManager();
    expect(treeNames()).toEqual(["Main"]);
    expect(treeRow("Main").className).toContain("is-current");
    expect(treeRow("Main").textContent).toContain("1 files tailored");

    // Duplicate: the copy carries D1's tailoring and does not become current.
    await nameAndCreate("gl-tree-duplicate", "Main copy");
    expect(treeNames()).toEqual(["Main", "Main copy"]);
    expect(treeRow("Main copy").textContent).toContain("1 files tailored");
    expect(treeRow("Main").className).toContain("is-current");
    await makeCurrent("Main copy");
    expect(treeRow("Main copy").className).toContain("is-current");
    expect(host.querySelector(".gl-pane-tree-name")!.textContent).toBe("Main copy");
    act(() => managerButton("gl-tree-close").click());
    expect(manager()).toBeNull();
    // Every file is gated with the copy, D1 with its tailoring of it; moving between files keeps
    // Main's copy for D1 (it is not a copy of a removed file).
    expect(await countOf("D2.fcs")).toBe(3);
    expect(await countOf("D1.fcs")).toBe(0);
    expect(badge("D1.fcs")).toBe("1");

    // A new tree has no gates and no tailoring: made current, no file shows another tree's.
    await openManager();
    expect(treeRow("Main").textContent).toContain("1 files tailored");
    await nameAndCreate("gl-tree-new", "control");
    expect(treeRow("control").textContent).toContain("0 populations");
    await makeCurrent("control");
    expect(badge("D1.fcs")).toBeNull();
    expect(host.querySelector(".gl-pane-tree-name")!.textContent).toBe("control");
    // Main back: D1's tailoring of it is there again.
    await makeCurrent("Main");
    expect(treeRow("Main").className).toContain("is-current");
    act(() => managerButton("gl-tree-close").click());
    expect(badge("D1.fcs")).toBe("1");
    expect(await countOf("D1.fcs")).toBe(0);
    expect(await countOf("D2.fcs")).toBe(3);

    // Delete, after its confirmation; the current tree stays.
    await openManager();
    act(() => treeRow("control").click());
    act(() => managerButton("gl-tree-delete").click());
    expect(host.textContent).toContain("Delete the tree \"control\"?");
    act(() => button("Delete")!.click());
    await settle();
    expect(treeNames()).toEqual(["Main", "Main copy"]);
    expect(treeRow("Main").className).toContain("is-current");
  });

  it("imports a gating template as a tree beside the current one, and exports the selected tree", async () => {
    await load([["D1.fcs", 1]]);
    await openManager();
    act(() => managerButton("gl-tree-import").click());
    await settle();
    // The manager steps aside for the channel dialog; the browser here has no file picker, so the file input takes it.
    expect(manager()).toBeNull();
    const inputs = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".gatelabtree,.gatelab,.json,application/json,application/zip"]')];
    const input = inputs[inputs.length - 1];
    Object.defineProperty(input, "files", { configurable: true, value: [textFile("sort.gatelabtree", JSON.stringify(TEMPLATE))] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Add a tree from a gating template"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("does not become current");
    act(() => [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Continue")!.click());
    await settle(2);

    // Added, not current: the tree in view is still Main, with Cells and no CD4_positive.
    expect(host.querySelector(".gl-pane-tree-name")!.textContent).toBe("Main");
    expect([...host.querySelectorAll(".pop-row")].some((r) => r.textContent?.includes("CD4_positive"))).toBe(false);
    await openManager();
    expect(treeNames()).toEqual(["Main", "Sort"]);
    expect(treeRow("Sort").className).not.toContain("is-current");
    expect(treeRow("Sort").textContent).toContain("1 populations");

    // Export writes the selected tree, not the current one.
    act(() => treeRow("Sort").click());
    act(() => managerButton("gl-tree-export").click());
    await settle();
    expect(downloads.map((d) => d.name)).toEqual([expect.stringMatching(/\.gatelabtree$/)]);
    const written = JSON.parse(await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(downloads[0].blob);
    }));
    expect(written.tree.name).toBe("Sort");
    expect(Object.values(written.tree.populations).map((p) => (p as { name: string }).name).sort()).toEqual(["All Events", "CD4_positive"]);

    // Made current, the imported tree gates the file: its gate holds D1's three events.
    await makeCurrent("Sort");
    act(() => managerButton("gl-tree-close").click());
    const row = [...host.querySelectorAll(".pop-row")].find((r) => r.textContent?.includes("CD4_positive"))!;
    expect(Number(/\+([\d,]+)\(/.exec(row.textContent!.replace(/\s+/g, ""))![1])).toBe(3);
  });
});
