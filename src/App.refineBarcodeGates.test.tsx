// @vitest-environment jsdom
//
// Refine gates offered after a barcode table import (David, 2026-12-15): the import's result line
// carries "Refine barcode gates…", which opens Refine gates with the barcode
// gates the import created ticked; Apply moves them onto the events of their samples as one Undo
// step. The import dialog itself says nothing of refining (David, 2026-12-16).
//
// Synthetic mass cytometry file: seven samples of 700 events, each positive for two of five
// barcode channels, 300 unstained events and 300 doublets of two samples. Half the negative values
// are exactly zero, as zero counts are, piled on the axes; the rest lie between about 0.1 and 1.
// Two channels are weak (positives near 2.1 and 2.3 in arcsinh units), so the default gates, whose
// positive side starts at 1.8, leave the samples that carry them short of their 700 events.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const CODES: readonly (readonly number[])[] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 4], [2, 3], [3, 4]];
const PER_SAMPLE = 700;
const TABLE = [
  "# plane: 115In x 113In",
  "# plane: 195Pt x 194Pt",
  "# plane: 103Rh(display) x 89Y",
  "name,file_name,113In,115In,194Pt,195Pt,89Y",
  ...CODES.map((code, k) => `S${k + 1},S${k + 1}.fcs,${[0, 1, 2, 3, 4].map((c) => (code.includes(c) ? 1 : 0)).join(",")}`),
].join("\n");

function syntheticFcs(): FcsFile {
  let a = 23;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
  const n = CODES.length * PER_SAMPLE + 600;
  const columns = Array.from({ length: 6 }, () => new Float32Array(n));
  const strength = [4.2, 4.5, 2.3, 4.0, 2.1];
  const write = (i: number, positive: ReadonlySet<number>) => {
    for (let c = 0; c < 5; c++) {
      const shown = positive.has(c) ? strength[c] + 0.3 * normal() : random() < 0.5 ? 0 : 0.1 + 0.35 * Math.abs(normal());
      columns[c][i] = 5 * Math.sinh(shown);
    }
    columns[5][i] = 5 * Math.sinh(6 + 0.4 * normal());
  };
  let i = 0;
  for (const code of CODES) for (let e = 0; e < PER_SAMPLE; e++, i++) write(i, new Set(code));
  for (let e = 0; e < 300; e++, i++) write(i, new Set());
  for (let e = 0; e < 300; e++, i++) {
    const x = Math.floor(random() * CODES.length), y = (x + 1 + Math.floor(random() * (CODES.length - 1))) % CODES.length;
    write(i, new Set([...CODES[x], ...CODES[y]]));
  }
  const names = [["In113Di", "113In_CD45"], ["In115Di", "115In_CD45"], ["Pt194Di", "194Pt_CD45"], ["Pt195Di", "195Pt_CD45"], ["Y89Di", "89Y_CD45"], ["Rh103Di", "103Rh_DNA"]];
  return {
    version: "FCS3.1",
    nEvents: n,
    instrument: "cytof",
    keywords: {},
    channels: names.map(([name, marker], index) => ({ index, name, marker, bits: 32, range: 100_000 })),
    columns,
    spillover: null,
  };
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs() };
});

import App from "./App";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  // jsdom has no canvas; the dialog's previews draw nothing here.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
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

async function settle(ms = 20): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function until(what: string, predicate: () => boolean): Promise<void> {
  for (let k = 0; k < 200 && !predicate(); k++) await settle();
  if (!predicate()) throw new Error(`Timed out waiting for ${what}`);
}

function textFile(name: string, text: string): File {
  const bytes = new TextEncoder().encode(text);
  const f = new File([bytes], name);
  Object.defineProperty(f, "text", { value: async () => text });
  Object.defineProperty(f, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return f;
}

async function choose(input: HTMLInputElement, file: File): Promise<void> {
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
}

const button = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
const refineDialog = () => host.querySelector<HTMLElement>('[role="dialog"][aria-label="Refine barcode gates"]');
/** The Gates header's ⋯ menu items, opened and closed again. */
function gatesMenuItems(): string[] {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Gates actions"]')!;
  act(() => trigger.click());
  const items = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map((b) => b.textContent?.trim() ?? "");
  act(() => trigger.click());
  return items;
}

/** The event count of each sample population, from the population tree. */
function sampleCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of host.querySelectorAll(".pop-row")) {
    const name = row.querySelector(".pop-row-name")?.textContent?.trim() ?? "";
    if (/^S\d$/.test(name)) out[name] = Number((row.querySelector(".pop-row-count")?.textContent ?? "").replace(/[^0-9]/g, ""));
  }
  return out;
}

/** The file loaded and the barcode table imported (the file has none of the QC chain's channels). */
async function importBarcodes(newTreeName?: string): Promise<void> {
  act(() => root.render(<App />));
  const fcsInput = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((c) => !c.hasAttribute("webkitdirectory"))!;
  const fcs = new File([Uint8Array.from([1])], "D1.fcs");
  Object.defineProperty(fcs, "arrayBuffer", { value: async () => Uint8Array.from([1]).buffer });
  await choose(fcsInput, fcs);
  // No button beside "Show tailoring": Refine barcode gates is a ⋯ menu item only.
  expect(button(host, "Refine…")).toBeUndefined();
  await choose(host.querySelector<HTMLInputElement>('input[accept=".csv,.tsv,.txt"]')!, textFile("barcodes.csv", TABLE));
  const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Import hierarchy"]')!;
  // One page, no steps; nothing about refining.
  expect(dialog.querySelector('[role="tab"]')).toBeNull();
  expect(dialog.textContent).not.toMatch(/[Rr]efin/);
  if (newTreeName !== undefined) {
    const name = dialog.querySelector<HTMLInputElement>(".gl-barcode-import-target input.gl-apply-to-tree-name")!;
    // Named after the scheme file.
    expect(name.value).toBe("barcodes");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(name, newTreeName);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dialog.querySelectorAll<HTMLInputElement>(".gl-barcode-import-target input[type=radio]")[1].checked).toBe(true);
  }
  await act(async () => { button(dialog, "Import")!.click(); });
  await settle();
  await settle();
  expect(host.querySelector('[aria-label="Import hierarchy"]')).toBeNull();
  await until("the seven sample populations", () => Object.keys(sampleCounts()).length === 7);
}

/** The dialog's proposal for the file worked out, then Apply. */
/** Start pressed (2026-12-16: nothing is worked out before it); the run is on the main thread here, in a worker in the browser. */
async function start(): Promise<void> {
  const dialog = refineDialog()!;
  expect(dialog.textContent).toContain("Start works out where the ticked gates go");
  expect(dialog.textContent).not.toMatch(/Apply moves/);
  await act(async () => { button(dialog, "Start")!.click(); });
}
async function applyRefine(): Promise<void> {
  await start();
  await until("the proposal", () => /Apply moves/.test(refineDialog()?.textContent ?? ""));
  const dialog = refineDialog()!;
  await act(async () => { button(dialog, "Apply")!.click(); });
  await settle();
  await until("the dialog to close", () => refineDialog() === null);
  await until("the counts of the refined gates", () => Object.values(sampleCounts()).every((n) => n > 650));
}

describe("Refine gates offered after a barcode import", () => {
  it("offers the refinement on the import's result line, moves the created gates onto their samples' events, and one Undo restores them", async () => {
    await importBarcodes();
    expect(refineDialog()).toBeNull();
    expect(host.textContent).toContain("Barcode scheme: 10 new gates on 3 plane(s), 7 sample population(s) in All Events.");
    const imported = sampleCounts();
    // The default gates leave the samples that carry a weak channel short of the 700 events drawn
    // for each (116 to 615 of them here; 700 for the others).
    expect(Math.min(...Object.values(imported))).toBeLessThan(600);

    const offer = button(host.querySelector(".gl-refine-offer")!, "Refine barcode gates…")!;
    expect(offer).toBeDefined();
    await act(async () => { offer.click(); });
    await settle();
    const dialog = refineDialog()!;
    expect(dialog).not.toBeNull();
    // The ten barcode gates the import created are ticked, on three planes; no method is offered.
    expect(dialog.querySelectorAll("tbody tr.gl-refine-plane-row")).toHaveLength(3);
    const gateBoxes = [...dialog.querySelectorAll<HTMLInputElement>("tbody tr.gl-refine-gate-row input[type=checkbox]")];
    expect(gateBoxes).toHaveLength(10);
    expect(gateBoxes.every((b) => b.checked)).toBe(true);
    expect(dialog.querySelector("select")).toBeNull();
    expect(dialog.textContent).not.toMatch(/by population|tailoring|Least separation/);
    expect([...dialog.querySelectorAll("label.gl-refine-setting")].map((l) => l.textContent)).toEqual(["Honing", "Below zero", "Gap between gates"]);
    // With the barcode gates in the tree: still no button; the ⋯ menu names it "Refine barcode gates…".
    expect(dialog.querySelector(".gl-modal-title")!.textContent).toBe("Refine barcode gates");
    expect(button(host, "Refine…")).toBeUndefined();
    expect(gatesMenuItems()).toContain("Refine barcode gates…");

    await applyRefine();
    const refined = sampleCounts();
    // Every sample now holds close to its 700 events: within 3%.
    for (const [name, count] of Object.entries(refined)) {
      expect(count, name).toBeGreaterThanOrEqual(679);
      expect(count, name).toBeLessThanOrEqual(721);
    }
    expect(Object.values(refined).reduce((s, n) => s + n, 0)).toBeLessThanOrEqual(CODES.length * PER_SAMPLE * 1.03);

    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click(); });
    await settle();
    await until("the imported counts", () => JSON.stringify(sampleCounts()) === JSON.stringify(imported));
    expect(sampleCounts()).toEqual(imported);
  });

  it("applies to a new tree under the name typed, made current, the original tree unchanged, and one Undo takes it back", async () => {
    await importBarcodes();
    const imported = sampleCounts();
    const treeButton = () => host.querySelector<HTMLButtonElement>(".gl-pane-tree-name")!;
    const original = treeButton().textContent?.trim() ?? "";
    expect(original).not.toBe("");
    await act(async () => { button(host.querySelector(".gl-refine-offer")!, "Refine barcode gates…")!.click(); });
    await settle();
    const dialog = refineDialog()!;
    const name = dialog.querySelector<HTMLInputElement>("input.gl-apply-to-tree-name")!;
    // The default name is after the current tree, as Duplicate names a copy.
    expect(name.value).toBe(`${original} refined`);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(name, "D1 barcodes refined");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dialog.querySelectorAll<HTMLInputElement>(".gl-apply-to-tree input[type=radio]")[1].checked).toBe(true);
    await start();
    await until("the proposal", () => /Apply copies this tree as D1 barcodes refined/.test(refineDialog()?.textContent ?? ""));
    await act(async () => { button(refineDialog()!, "Apply")!.click(); });
    await settle();
    await until("the dialog to close", () => refineDialog() === null);
    await until("the counts of the refined gates", () => Object.values(sampleCounts()).every((n) => n > 650));
    expect(treeButton().textContent?.trim()).toBe("D1 barcodes refined");

    // Two trees now, the new one current; making the original current shows its gates as they were.
    await act(async () => { treeButton().click(); });
    const rows = () => [...host.querySelectorAll(".gl-tree-row")].map((row) => [row.querySelector(".gl-tree-row-name")?.textContent, row.classList.contains("is-current")]);
    expect(rows()).toEqual([["D1 barcodes refined", true], [original, false]]);
    await act(async () => { (host.querySelectorAll<HTMLElement>(".gl-tree-row")[1]).click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".gl-tree-make-current")!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".gl-tree-close")!.click(); });
    await settle();
    await until("the original tree's counts", () => JSON.stringify(sampleCounts()) === JSON.stringify(imported));
    expect(treeButton().textContent?.trim()).toBe(original);

    // Undo takes back the Make current, and one more Undo the new tree.
    const undo = () => host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
    await act(async () => { undo().click(); });
    await settle();
    await until("the new tree current again", () => treeButton().textContent?.trim() === "D1 barcodes refined");
    await act(async () => { undo().click(); });
    await settle();
    await until("the original tree current", () => treeButton().textContent?.trim() === original);
    await until("the imported counts", () => JSON.stringify(sampleCounts()) === JSON.stringify(imported));
    await act(async () => { treeButton().click(); });
    expect(rows()).toEqual([[original, true]]);
  });

  it("imports into a new tree, made current with the original tree left as it was; the import and Refine afterwards are two Undo steps", async () => {
    const treeButton = () => host.querySelector<HTMLButtonElement>(".gl-pane-tree-name")!;
    await importBarcodes("D1 scheme");
    expect(treeButton().textContent?.trim()).toBe("D1 scheme");
    expect(host.textContent).toContain('in the new tree "D1 scheme", now the current tree.');
    const imported = sampleCounts();
    // The result line's offer opens Refine gates on the new tree's barcode gates, and its Apply moves them there.
    await act(async () => { button(host.querySelector(".gl-refine-offer")!, "Refine barcode gates…")!.click(); });
    await until("the Refine gates dialog", () => refineDialog() !== null);
    await applyRefine();
    expect(treeButton().textContent?.trim()).toBe("D1 scheme");
    await act(async () => { treeButton().click(); });
    const rows = () => [...host.querySelectorAll(".gl-tree-row")].map((row) => [row.querySelector(".gl-tree-row-name")?.textContent, row.classList.contains("is-current")]);
    const [, original] = rows();
    expect(rows()).toEqual([["D1 scheme", true], [original[0], false]]);
    // The original tree holds All events alone, as before the import.
    expect(host.querySelectorAll(".gl-tree-row-count")[1].textContent).toBe("0 populations");
    await act(async () => { host.querySelector<HTMLButtonElement>(".gl-tree-close")!.click(); });

    const undo = () => host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
    await act(async () => { undo().click(); });
    await settle();
    await until("the counts before Refine", () => JSON.stringify(sampleCounts()) === JSON.stringify(imported));
    expect(treeButton().textContent?.trim()).toBe("D1 scheme");
    await act(async () => { undo().click(); });
    await settle();
    await until("the original tree current", () => treeButton().textContent?.trim() === original[0]);
    await act(async () => { treeButton().click(); });
    expect(rows()).toEqual([[original[0], true]]);
  });
});

describe("Refine gates: nothing worked out on a tick", () => {
  it("leaves the proposal unworked while boxes are ticked, until Start", async () => {
    await importBarcodes();
    await act(async () => { button(host.querySelector(".gl-refine-offer")!, "Refine barcode gates…")!.click(); });
    await settle();
    const dialog = refineDialog()!;
    const boxes = [...dialog.querySelectorAll<HTMLInputElement>("tbody tr.gl-refine-gate-row input[type=checkbox]")];
    for (const box of boxes.slice(0, 4)) await act(async () => { box.click(); });
    for (const box of boxes.slice(0, 2)) await act(async () => { box.click(); });
    await settle(200);
    expect(refineDialog()!.textContent).toContain("Start works out where the ticked gates go");
    expect(refineDialog()!.textContent).not.toMatch(/working…|Apply moves/);
    await start();
    await until("the proposal", () => /Apply moves/.test(refineDialog()?.textContent ?? ""));
    // Two of the ten ticked boxes were left off: their rows say so.
    expect([...refineDialog()!.querySelectorAll("tbody tr.gl-refine-off")].length).toBe(2);
  });
});
