// @vitest-environment jsdom
//
// Import hierarchy CSV in the app: a rectangle whose axis is "full" spans the viewed file's range
// of that channel. The range was measured only for the template's own QC gates with "x full"
// (applyBarcodeImport), so a "y full" axis, or an "x full" one on a file's own "# gate:" line
// with a template that has no QC chain, was built over its placeholder 0..1 and held almost
// nothing. It is now measured for every full axis of the gates the import builds.
//
// Synthetic events (Time, Amplitude): (10, 50), (20, 500), (30, 5000), (40, 20000).
// "Early" = Time 0..35, Amplitude full -> the first three events; Amplitude's range is
// 50..20000, so the y range is written back as 50 - 2% .. 20000 + 2% of 19950 = -349..20399.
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
    nEvents: 4,
    instrument: "flow",
    keywords: {},
    channels: [
      { index: 0, name: "Time", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "Amplitude", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from([10, 20, 30, 40]), Float32Array.from([50, 500, 5000, 20000])],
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

describe("hierarchy CSV import: a full axis spans the file's range", () => {
  it("measures a \"y full\" axis, holding the events it was written to span", async () => {
    act(() => root.render(<App />));
    const fcsInput = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((c) => !c.hasAttribute("webkitdirectory"))!;
    const fcs = new File([Uint8Array.from([1])], "D1.fcs");
    Object.defineProperty(fcs, "arrayBuffer", { value: async () => Uint8Array.from([1]).buffer });
    await choose(fcsInput, fcs);

    const csv = "# gate: Early | rectangle | Time x Amplitude | raw | x 0..35 | y full\n# population: Early_events = Early\n";
    await choose(host.querySelector<HTMLInputElement>('input[accept=".csv,.tsv,.txt"]')!, textFile("early.csv", csv));
    const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Import hierarchy"]')!;
    expect(dialog).toBeTruthy();
    const importButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Import")!;
    await act(async () => { importButton.click(); });
    await settle();
    await settle();
    expect(host.querySelector('[aria-label="Import hierarchy"]')).toBeNull();
    expect(host.textContent).toContain("Early_events");

    // Saved again, the gate's y range is the file's Amplitude range with the 2% margin.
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
    const written = await readBlob(downloads.find((d) => d.name === "hierarchy.csv")!.blob);
    expect(written).toContain("# gate: Early | rectangle | Time x Amplitude | raw | x 0..35 | y -349..20399");
    // Before the fix the import built y 0..1, holding no event.
    expect(host.textContent).toContain("Early_eventsEarly+3(75% pnt, 75% tot)");
  });
});
