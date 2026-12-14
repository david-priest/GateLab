// @vitest-environment jsdom
//
// Ctrl-Z on the Plotting, Layout or Illustration tab never undoes a gating edit made out of sight,
// whether the key comes from a <select> or a button; where the tab has its own undo, that takes
// it (review finding U16, 2026-12-10). On the Gating tab, an open dialog keeps the key from the
// gating behind it (CORE-2, 2026-12-12). Synthetic D1/D2, channels FSC-A/SSC-A.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";
import type { NewGate } from "./plots/GatingPlot";

interface CapturedPlotProps {
  payload: { gates: { gate_id: string; name: string }[] };
  onNewGate: (gate: NewGate) => void;
}
const plotHarness = vi.hoisted(() => ({ props: null as CapturedPlotProps | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: CapturedPlotProps) => {
    plotHarness.props = props;
    return <div data-testid="gating-plot" />;
  },
}));

vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));

function syntheticFcs(seed: number): FcsFile {
  const count = 4;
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

import App from "./App";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  plotHarness.props = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  plotHarness.props = null;
  uuid = 0;
});

function testFile(name: string, seed: number): File {
  const bytes = Uint8Array.from([seed]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}
async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
const buttonWithText = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")].find((b) => b.textContent?.trim() === text);

async function openTwoFilesWithGate(): Promise<void> {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')]
    .find((candidate) => !candidate.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: [testFile("D1.fcs", 1), testFile("D2.fcs", 2)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
  act(() => plotHarness.props!.onNewGate({ gate_type: "rectangle", vertices: [[0, 0], [1000, 1000]], x_channel: "FSC-A", y_channel: "SSC-A" }));
  const createPopulation = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find((el) => el.parentElement?.textContent?.includes("Also create a population"))!;
  act(() => createPopulation.click());
  act(() => buttonWithText("Create")!.click());
  await settle();
  expect(plotHarness.props!.payload.gates).toHaveLength(1);
  expect(host.querySelectorAll(".pop-row").length).toBe(2);
}

function ctrlZ(target: Element): void {
  act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true })); });
}

async function backToGatingAndCount(): Promise<{ gates: number; populations: number }> {
  act(() => buttonWithText("Gating")!.click());
  await settle();
  return { gates: plotHarness.props!.payload.gates.length, populations: host.querySelectorAll(".pop-row").length };
}

describe("U16: Ctrl-Z on another tab leaves the gating alone", () => {
  it("Plotting: from a chart <select>", async () => {
    await openTwoFilesWithGate();
    act(() => buttonWithText("Plotting")!.click());
    await settle();
    const chartSelects = () => [...host.querySelectorAll<HTMLSelectElement>(".gl-plotting-workspace select")]
      .filter((each) => !each.disabled && each.options.length > 1);
    const select = chartSelects()[0];
    expect(select).toBeDefined();
    const label = select.getAttribute("aria-label");
    const chartSelect = () => chartSelects().find((each) => each.getAttribute("aria-label") === label) ?? chartSelects()[0];
    // A chart setting changed from the select, then backed out from it: the chart's undo takes the key.
    const before = select.value;
    const other = [...select.options].find((option) => option.value !== before)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, other.value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    const changed = chartSelect();
    expect(changed.value).toBe(other.value);
    changed.focus();
    ctrlZ(changed);
    await settle();
    expect(chartSelect().value).toBe(before);
    expect(await backToGatingAndCount()).toEqual({ gates: 1, populations: 2 });
  });

  it("Layout: from a <select>", async () => {
    await openTwoFilesWithGate();
    act(() => buttonWithText("Layout")!.click());
    // The Layout tab is a lazy chunk.
    for (let i = 0; i < 100 && !host.querySelector(".gl-layout-tab"); i++) await settle();
    const select = host.querySelector<HTMLSelectElement>(".gl-layout-tab select");
    expect(select).not.toBeNull();
    select!.focus();
    ctrlZ(select!);
    await settle();
    expect(await backToGatingAndCount()).toEqual({ gates: 1, populations: 2 });
  });

  it("Illustration: after adding Plot 2, from the New plot button", async () => {
    await openTwoFilesWithGate();
    act(() => buttonWithText("Illustration")!.click());
    await settle();
    const plotTabs = () => host.querySelectorAll(".gl-figure-workspace .gl-layout-sheet-tab").length;
    const newPlot = host.querySelector<HTMLButtonElement>('.gl-figure-workspace button[aria-label="New plot"]')!;
    const before = plotTabs();
    act(() => newPlot.click());
    await settle();
    expect(plotTabs()).toBe(before + 1);
    expect(buttonWithText("Undo")!.disabled).toBe(false);
    newPlot.focus();
    ctrlZ(newPlot);
    await settle();
    // The figure's own undo takes the key: Plot 2 goes, and the gating is untouched.
    expect(plotTabs()).toBe(before);
    expect(await backToGatingAndCount()).toEqual({ gates: 1, populations: 2 });
  });
});

describe("CORE-2: Ctrl-Z inside the new-gate dialog leaves the gating behind it alone", () => {
  // Depth of a population row in the tree: its connector strip is one segment wide per level.
  const rowDepthWidth = (row: Element) => {
    const strip = row.querySelector<HTMLElement>(".tree-connectors-fill");
    return strip ? Number.parseFloat(strip.style.width) : 0;
  };
  const rowNamed = (name: string) => [...host.querySelectorAll(".pop-row")].find((row) => row.textContent?.includes(name))!;

  for (const focus of ["Parent population select", "Also create a population checkbox"] as const) {
    it(`from the ${focus}: no gate is undone, and the new population goes under the parent shown`, async () => {
      await openTwoFilesWithGate();
      // A second gate drawn while the first gate's population is active: the dialog offers it as the parent.
      act(() => plotHarness.props!.onNewGate({ gate_type: "rectangle", vertices: [[0, 0], [150, 150]], x_channel: "FSC-A", y_channel: "SSC-A" }));
      const nameInput = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))!.querySelector("input")!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Small");
        nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const createPopulation = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
        .find((el) => el.parentElement?.textContent?.includes("Also create a population"))!;
      if (!createPopulation.checked) act(() => createPopulation.click());
      const parentSelect = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Parent population:"))!.querySelector("select")!;
      const parentShown = parentSelect.selectedOptions[0]?.textContent ?? "";
      expect(parentShown).not.toBe("");
      expect(parentShown).not.toBe("All events");

      const target = focus === "Parent population select" ? parentSelect : createPopulation;
      target.focus();
      ctrlZ(target);
      await settle();
      // The dialog is still open and nothing behind it changed.
      expect(host.querySelector(".gl-modal-backdrop")).not.toBeNull();
      expect(plotHarness.props!.payload.gates).toHaveLength(1);
      expect(host.querySelectorAll(".pop-row").length).toBe(2);

      act(() => buttonWithText("Create")!.click());
      await settle();
      const rows = host.querySelectorAll(".pop-row");
      expect(rows.length).toBe(3);
      // All events (depth 0) > the first gate's population (depth 1) > Small (depth 2).
      const parentDepth = rowDepthWidth(rowNamed(parentShown));
      expect(parentDepth).toBeGreaterThan(0);
      expect(rowDepthWidth(rowNamed("Small"))).toBe(2 * parentDepth);
    });
  }

  it("once the dialog is closed, Ctrl-Z undoes the gating again", async () => {
    await openTwoFilesWithGate();
    expect(host.querySelector(".gl-modal-backdrop")).toBeNull();
    ctrlZ(document.body);
    await settle();
    expect(plotHarness.props!.payload.gates).toHaveLength(0);
  });
});
