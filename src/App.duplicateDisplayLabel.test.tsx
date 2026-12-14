// @vitest-environment jsdom
//
// Two channels the Panel tab gave one display name (FCS-6, second code review): the renderer
// reports a drawn gate's channels by label, and the gate went to the first channel of that label
// rather than the one plotted. Synthetic file D1: FSC-A, FL1-A (marker CD3), FL2-A (marker CD4).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

const plotHarness = vi.hoisted(() => ({ props: null as Record<string, any> | null }));
vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: (props: Record<string, any>) => { plotHarness.props = props; return <div data-testid="gating-plot" />; },
}));

// FL1-A (CD3) is low on the first three events, FL2-A (CD4) on the last one.
function syntheticFcs(): FcsFile {
  return {
    version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: {},
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FL1-A", marker: "CD3", bits: 32, range: 262144 },
      { index: 2, name: "FL2-A", marker: "CD4", bits: 32, range: 262144 },
    ],
    columns: [
      Float32Array.from([100, 200, 300, 400]),
      Float32Array.from([10, 10, 10, 900]),
      Float32Array.from([900, 900, 900, 10]),
    ],
    spillover: null,
  };
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => syntheticFcs() };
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

function fcsFile(name: string): File {
  const bytes = Uint8Array.from([1]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}
async function settle(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")].find((b) => b.textContent?.trim() === label);
const tab = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".gl-tabs button")].find((b) => b.textContent?.trim() === label)!;
const panelFields = () => [...host.querySelectorAll<HTMLInputElement>(".gl-panel-input")];

async function openD1(): Promise<void> {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: [fcsFile("D1.fcs")] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 100 && host.querySelectorAll(".gl-sample-row").length < 1; i++) await settle();
  for (let i = 0; i < 20 && !plotHarness.props; i++) await settle();
}

async function renameField(field: HTMLInputElement, value: string): Promise<void> {
  act(() => field.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle();
}

/** View FSC-A against the channel labelled `yLabel` through the axis picker. */
async function viewY(yLabel: string): Promise<void> {
  act(() => tab("Gating").click());
  await settle(2);
  act(() => plotHarness.props!.onAxisLabelClick({ axis: "y", selected: yLabel }));
  await settle();
}

/** On the Gating tab, draw a rectangle round the plotted Y channel's low values and return the new
 *  population's count. */
async function gateLow(): Promise<string> {
  act(() => tab("Gating").click());
  await settle(2);
  const payload = plotHarness.props!.payload;
  // The renderer reports the drawn gate's channels by their labels. The rectangle holds every
  // event below 0.2 on the display scale: 10, not 900.
  act(() => plotHarness.props!.onNewGate({ gate_type: "rectangle", vertices: [[0, 0], [1000, 0.2]], x_channel: payload.x_label, y_channel: payload.y_label }));
  const nameInput = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Gate name:"))!.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Low");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const createPop = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) => i.parentElement?.textContent?.includes("Also create a population"))!;
  if (!createPop.checked) act(() => createPop.click());
  act(() => button("Create")!.click());
  await settle(3);
  const row = [...host.querySelectorAll<HTMLElement>(".pop-row")].find((r) => r.textContent?.startsWith("Low"))!;
  return /\+(\d+)/.exec(row.textContent?.replace(/\s+/g, " ") ?? "")?.[1] ?? "none";
}

describe("a gate drawn on a channel whose display name another channel shares (FCS-6)", () => {
  it("is stored on the plotted channel, not the first of that name", async () => {
    await openD1();
    // FSC-A against CD4 (FL2-A), chosen while the names are the markers.
    await viewY("CD4");
    expect(plotHarness.props!.payload.y_label).toBe("CD4");
    // FL1-A renamed CD4 as well: both channels now show "CD4", FL1-A first.
    act(() => tab("Panel").click());
    await settle();
    await renameField(panelFields()[1], "CD4");
    expect(panelFields().map((f) => f.value)).toEqual(["FSC-A", "CD4", "CD4"]);
    // FL2-A is low on one event of four; FL1-A, where the gate used to go, on three.
    expect(await gateLow()).toBe("1");
  });

  it("goes to the channel the swapped name now names, after a swap made field by field", async () => {
    await openD1();
    act(() => tab("Panel").click());
    await settle();
    await renameField(panelFields()[1], "CD4");
    await renameField(panelFields()[2], "CD3");
    expect(panelFields().map((f) => f.value)).toEqual(["FSC-A", "CD4", "CD3"]);
    await viewY("CD4");
    // "CD4" now names FL1-A, low on three events of four.
    expect(await gateLow()).toBe("3");
  });
});
