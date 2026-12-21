// @vitest-environment jsdom
// Position-join property (proposal B2) of the Statistics tab's comparison ("All samples
// (compare)"), whose columns are the files App hands the tab (statsSamples). The Statistics
// wiring says the comparison is of the checked files; the first code review's U19: App adds the
// viewed file to that list when it is not checked, so it may tabulate the file on its own, and the
// comparison then has a column for it, which file depending on which was viewed last. Checked
// here: the comparison's columns are the checked files, in the file list's order, whichever file
// is viewed. App is mounted whole (the list is built inside it); the gating plot is stood in for.
// Synthetic files D1.fcs to D4.fcs of 4 to 7 events; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import { forCasesAsync, type PropCase } from "./positionJoin/prop";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

/** File `seed`: 3 + seed events on FSC-A and SSC-A. */
function syntheticFcs(seed: number): FcsFile {
  const count = 3 + seed;
  return {
    version: "FCS3.1",
    nEvents: count,
    instrument: "flow",
    keywords: {},
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from({ length: count }, (_, i) => seed * 100 + i), Float32Array.from({ length: count }, (_, i) => seed * 100 + i + 10)],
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
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uuid = 0;
});

const NAMES = ["D1.fcs", "D2.fcs", "D3.fcs", "D4.fcs"];

function testFile(name: string, seed: number): File {
  const bytes = Uint8Array.from([seed]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}
async function settle(ms = 20): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}
const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((row) => row.textContent?.includes(name))!;
function selectAll(on: boolean): void {
  const box = () => host.querySelector<HTMLInputElement>(".gl-sample-select-all input")!;
  if (box().checked !== on || box().indeterminate) act(() => box().click());
  if (!on && box().checked) act(() => box().click());
}
const toggleFile = (name: string) => act(() => fileRow(name).dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true })));
async function view(name: string): Promise<void> {
  act(() => fileRow(name).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
  await settle();
}
async function tab(label: string): Promise<void> {
  act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("role") === "tab" && b.textContent === label)!.click());
  await settle();
}

/** Opens D1 to D4, checks `checked`, views `viewed`, and reads the comparison's file columns on the Statistics tab. */
async function compareColumns(checked: readonly string[], viewed: string): Promise<string[]> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  try {
    act(() => root.render(<App />));
    const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
    Object.defineProperty(input, "files", { configurable: true, value: NAMES.map((name, i) => testFile(name, i + 1)) });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    for (let i = 0; i < 100 && host.querySelectorAll(".gl-sample-row").length < NAMES.length; i++) await settle();
    expect(host.querySelectorAll(".gl-sample-row")).toHaveLength(NAMES.length);
    selectAll(false);
    for (const name of checked) toggleFile(name);
    await settle();
    await view(viewed);
    // The selection is as asked, and the viewed file is the one asked for.
    const included = [...host.querySelectorAll<HTMLElement>(".gl-sample-row.included")].map((row) => NAMES.find((name) => row.textContent?.includes(name)));
    expect(included, "the files checked").toEqual(checked);
    expect(NAMES.find((name) => host.querySelector(".gl-sample-row.active")?.textContent?.includes(name)), "the file viewed").toBe(viewed);
    await tab("Statistics");
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Statistics file"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "__all__");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    const header = [...host.querySelectorAll(".gl-stats-table thead th")].map((th) => th.textContent!.trim());
    return header.filter((title) => NAMES.includes(title));
  } finally {
    act(() => root.unmount());
    host.remove();
  }
}

/** A case: two or three checked files, in the file list's order, and a viewed file (checked or not, as asked). */
function draw({ rng }: PropCase, viewedChecked: boolean): { checked: string[]; viewed: string } {
  // rng.subset keeps the file list's order.
  const checked = rng.subset(NAMES, 2).slice(0, 3);
  const unchecked = NAMES.filter((name) => !checked.includes(name));
  return { checked, viewed: rng.pick(viewedChecked ? checked : unchecked) };
}

describe("Statistics comparison: the checked files, by identity, whichever file is viewed", () => {
  it("compares exactly the checked files, in the file list's order, when the viewed file is one of them", async () => {
    await forCasesAsync(2, 81, async (c) => {
      const { checked, viewed } = draw(c, true);
      expect(await compareColumns(checked, viewed), `${c.tag} checked ${checked.join(",")}, viewing ${viewed}`).toEqual(checked);
    });
  }, 60_000);

  // U19 (first code review, 2026-12-10): App's statsSamples puts the viewed file first in the list
  // when it is not checked (App.tsx, `[active, ...analysisSamples]`), and StatsTab's comparison
  // takes every file in that list (StatsTab.tsx, `fileViews(samples)`), so the comparison gains a
  // column for whichever unchecked file was viewed last. Case 0 is the review's: D1 and D2 checked,
  // D3 viewed, giving columns D3, D1, D2.
  it.fails("[XF:U19] U19: the comparison adds the viewed file when it is not checked", async () => {
    expect(await compareColumns(["D1.fcs", "D2.fcs"], "D3.fcs"), "fixed case: checked D1, D2; viewing D3").toEqual(["D1.fcs", "D2.fcs"]);
    await forCasesAsync(2, 82, async (c) => {
      const { checked, viewed } = draw(c, false);
      expect(await compareColumns(checked, viewed), `${c.tag} checked ${checked.join(",")}, viewing ${viewed}`).toEqual(checked);
    });
  }, 60_000);
});
