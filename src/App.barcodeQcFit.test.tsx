// @vitest-environment jsdom
//
// Import hierarchy CSV in the app: the default template's OffsetGate, named by a population line
// without a "# gate:" line of its own, takes its y thresholds from the viewed file (David,
// 2026-12-15), holding the central 95% of its events, with no QC builder to set it (2026-12-16);
// the import's message says so.
//
// Synthetic events: 200, Time 0..199 and Offset -50..149, one event per whole number. At 95%,
// round(200 * 0.025) = 5 events lie below the gate and 5 above: Offset -45..144, 190 events.
// Time keeps its stretch: 0..199 and 2% beyond.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

function syntheticFcs(): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: 200,
    instrument: "cytof",
    keywords: {},
    channels: [
      { index: 0, name: "Time", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "Offset", marker: null, bits: 32, range: 262144 },
    ],
    // Offset in a shuffled order, so the fit cannot lean on the file's order.
    columns: [Float32Array.from({ length: 200 }, (_, i) => i), Float32Array.from({ length: 200 }, (_, i) => ((i * 73) % 200) - 50)],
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

async function importWithShare(_percent: null, check?: (dialog: HTMLElement) => void): Promise<void> {
  act(() => root.render(<App />));
  const fcsInput = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((c) => !c.hasAttribute("webkitdirectory"))!;
  const fcs = new File([Uint8Array.from([1])], "D1.fcs");
  Object.defineProperty(fcs, "arrayBuffer", { value: async () => Uint8Array.from([1]).buffer });
  await choose(fcsInput, fcs);
  await choose(host.querySelector<HTMLInputElement>('input[accept=".csv,.tsv,.txt"]')!, textFile("qc.csv", "# population: Cells = OffsetGate\n"));
  const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Import hierarchy"]')!;
  check?.(dialog);
  const importButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Import")!;
  await act(async () => { importButton.click(); });
  await settle();
  await settle();
  expect(host.querySelector('[aria-label="Import hierarchy"]')).toBeNull();
}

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

describe("hierarchy CSV import: the default QC gates fitted to the file", () => {
  it("fits OffsetGate to the central 95% of the file's events and says so", async () => {
    await importWithShare(null);
    expect(host.textContent).toContain("Thresholds fitted to this file, each gate holding the central 95% of its events: OffsetGate Offset -45.0000 to 144.000.");
    expect(await savedHierarchy()).toContain("# gate: OffsetGate | rectangle | Time x Offset | raw | x -3.98..202.98 | y -45..144");
    expect(host.textContent).toContain("CellsOffsetGate+190(95% pnt, 95% tot)");
  });

  it("shows the chain read-only before Import, the gate marked fitted, with no share to set", async () => {
    await importWithShare(null, (dialog) => {
      expect(dialog.textContent).toContain("Cells = OffsetGate [fitted]");
      expect(dialog.textContent).toContain("each holding the central 95% of them");
      expect(dialog.querySelector("input[type=number]")).toBeNull();
    });
    expect(host.textContent).toContain("CellsOffsetGate+190(95% pnt, 95% tot)");
  });
});
