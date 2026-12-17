// @vitest-environment jsdom
//
// Import hierarchy in the app with no QC builder (David, 2026-12-16): the default template's
// OffsetGate and WidthGate are placed on the file by themselves, each holding the central 95% of
// its events, as starting positions to tweak in the Gating tab. The dialog shows the chain as the
// file declares it, read-only. The created gates carry those edges, the import's message says so,
// and the population counts them.
//
// Synthetic events: 200, Time 0..199, Offset -50..149 and Width 100..299, one event per whole
// number, each in a shuffled order. At 95%, round(200 * 0.025) = 5 events lie below each gate and
// 5 above: Offset -45..144, Width 105..294.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const OFFSET = Array.from({ length: 200 }, (_, i) => ((i * 73) % 200) - 50);
const WIDTH = Array.from({ length: 200 }, (_, i) => ((i * 37) % 200) + 100);
function syntheticFcs(): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: 200,
    instrument: "cytof",
    keywords: {},
    channels: [
      { index: 0, name: "Time", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "Offset", marker: null, bits: 32, range: 262144 },
      { index: 2, name: "Width", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from({ length: 200 }, (_, i) => i), Float32Array.from(OFFSET), Float32Array.from(WIDTH)],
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

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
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

const readBlob = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});

async function savedHierarchy(): Promise<string> {
  let item: HTMLButtonElement | undefined;
  for (const trigger of host.querySelectorAll<HTMLButtonElement>(".gl-menu-trigger")) {
    act(() => trigger.click());
    item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.trim() === "Save hierarchy CSV…");
    if (item) break;
    act(() => trigger.click());
  }
  act(() => item!.click());
  await settle();
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save")!;
  await act(async () => { save.click(); });
  await settle();
  return readBlob(downloads.find((d) => d.name === "hierarchy.csv")!.blob);
}

describe("hierarchy CSV import: the QC gates placed on the file without a QC builder", () => {
  it("fits OffsetGate and WidthGate to the central 95% of the file's events, with nothing to set", async () => {
    act(() => root.render(<App />));
    const fcsInput = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((c) => !c.hasAttribute("webkitdirectory"))!;
    const fcs = new File([Uint8Array.from([1])], "D1.fcs");
    Object.defineProperty(fcs, "arrayBuffer", { value: async () => Uint8Array.from([1]).buffer });
    await choose(fcsInput, fcs);
    await choose(host.querySelector<HTMLInputElement>('input[accept=".csv,.tsv,.txt"]')!, textFile("qc.csv", "# population: Cells = OffsetGate, WidthGate\n"));
    const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Import hierarchy"]')!;
    // Read-only: the chain as declared, both gates marked fitted; no QC builder, no share to type.
    expect(dialog.querySelector('[role="tab"]')).toBeNull();
    expect(dialog.querySelector(".gl-qc-builder-table")).toBeNull();
    expect(dialog.querySelector('input[type="number"]')).toBeNull();
    expect(dialog.textContent).toContain("Cells = OffsetGate [fitted], WidthGate [fitted]");
    expect(dialog.textContent).toContain("each holding the central 95% of them");

    const importButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Import")!;
    await act(async () => { importButton.click(); });
    await settle();
    await settle();
    expect(host.querySelector('[aria-label="Import hierarchy"]')).toBeNull();
    expect(host.textContent).toContain("each gate holding the central 95% of its events: OffsetGate Offset -45.0000 to 144.000, WidthGate Width 105.000 to 294.000.");
    const csv = await savedHierarchy();
    expect(csv).toContain("# gate: OffsetGate | rectangle | Time x Offset | raw | x -3.98..202.98 | y -45..144");
    expect(csv).toContain("# gate: WidthGate | rectangle | Time x Width | raw | x -3.98..202.98 | y 105..294");
    // Counted in the app's own gating: each gate alone (190 of 200) and the population.
    const held = OFFSET.filter((v, i) => v >= -45 && v <= 144 && WIDTH[i] >= 105 && WIDTH[i] <= 294).length;
    expect(host.textContent).toContain("OffsetGateTime / Offset190 (95%)");
    expect(host.textContent).toContain(`CellsOffsetGateWidthGate+${held}(`);
  });
});
