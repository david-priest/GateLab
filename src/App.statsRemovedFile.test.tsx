// @vitest-environment jsdom
//
// After the file chosen in Statistics' own File selector is removed, the selector and the table
// fall back to the same file: before, the controlled <select> showed the first remaining file
// while the table fell back to the viewed (active) file, one file's name above another's counts
// (review finding U18, 2026-12-10). Synthetic D1 (3 events), D2 (4 events), D3 (5 events); channels FSC-A/SSC-A.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
const EVENTS: Record<number, number> = { 1: 3, 2: 4, 3: 5 };
function syntheticFcs(seed: number): FcsFile {
  const count = EVENTS[seed];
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
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); uuid = 0; });

function fcsFile(name: string, seed: number): File {
  const bytes = Uint8Array.from([seed]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}
async function settle(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>(".gl-sample-row")].find((r) => r.textContent?.includes(name))!;
async function view(name: string) { act(() => fileRow(name).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }))); await settle(); }
const statsSelect = () => host.querySelector<HTMLSelectElement>('select[aria-label="Statistics file"]')!;
/** The file the selector shows: its selected option's name, without the "(active)" tag. */
const shownFile = () => statsSelect().selectedOptions[0]?.textContent?.replace(/\s*\(active\)\s*$/, "") ?? null;
/** The All Events count in the single-file Statistics table. */
const allEventsCount = () => {
  const table = host.querySelector<HTMLTableElement>(".gl-stats-table")!;
  const head = [...table.querySelectorAll("thead th")].map((c) => c.textContent?.trim());
  const row = [...table.querySelectorAll("tbody tr")].find((r) => r.querySelector(".gl-stats-name")?.textContent?.includes("All Events"))!;
  const col = head.findIndex((h) => h === "Count" || h?.startsWith("Count"));
  return Number([...row.querySelectorAll("td")][col]!.textContent!.replace(/[^0-9]/g, ""));
};

describe("U18: Statistics after its chosen file is removed", () => {
  it("names the same file whose counts it shows", async () => {
    act(() => root.render(<App />));
    const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
    Object.defineProperty(input, "files", { configurable: true, value: [fcsFile("D1.fcs", 1), fcsFile("D2.fcs", 2), fcsFile("D3.fcs", 3)] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    for (let i = 0; i < 100 && host.querySelectorAll(".gl-sample-row").length < 3; i++) await settle();

    await view("D3.fcs");
    act(() => buttons().find((b) => b.getAttribute("role") === "tab" && b.textContent === "Statistics")!.click());
    await settle();

    // Statistics' own File selector: D2.
    const d2 = [...statsSelect().options].find((o) => o.textContent?.startsWith("D2.fcs"))!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(statsSelect(), d2.value);
      statsSelect().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(shownFile()).toBe("D2.fcs");
    expect(allEventsCount()).toBe(EVENTS[2]);

    // Remove D2 through Manage files while Statistics stays mounted.
    act(() => buttons().find((b) => b.textContent === "Manage files…")!.click());
    act(() => host.querySelector<HTMLInputElement>('input[aria-label="Select D2.fcs for management"]')!.click());
    act(() => buttons().find((b) => b.textContent === "Remove selected…")!.click());
    await act(async () => {
      buttons().find((b) => b.textContent === "Remove")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(2);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await settle();
    expect(host.querySelectorAll(".gl-sample-row")).toHaveLength(2);
    expect(statsSelect()).not.toBeNull();

    // Whatever file Statistics falls back to, its name and its counts are the same file's.
    const shown = shownFile();
    const observed = { shown, allEvents: allEventsCount() };
    const expectedCount = shown === "D1.fcs" ? EVENTS[1] : shown === "D3.fcs" ? EVENTS[3] : NaN;
    expect(observed).toEqual({ shown, allEvents: expectedCount });
  });
});
