// @vitest-environment jsdom
//
// The import's Below zero (David, 2026-12-16): the edges of the created barcode gates that lie
// along an axis are set that far below zero, 0.2 by default (the default template's own depth),
// and the dialog's Below zero field moves them. Read back from the saved hierarchy CSV.
//
// Synthetic mass cytometry file: three samples on one plane of two barcode channels (113In
// positive, 115In positive, neither), 200 events each, half the negative values exactly zero.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const TABLE = ["# plane: 115In x 113In", "name,file_name,113In,115In", "S1,S1.fcs,1,0", "S2,S2.fcs,0,1", "S3,S3.fcs,0,0"].join("\n");

function syntheticFcs(): FcsFile {
  let a = 7;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const codes = [[1, 0], [0, 1], [0, 0]];
  const n = codes.length * 200;
  const columns = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const code = codes[Math.floor(i / 200)];
    for (let c = 0; c < 2; c++) columns[c][i] = 5 * Math.sinh(code[c] ? 3.5 + 0.3 * random() : random() < 0.5 ? 0 : 0.5 * random());
  }
  return {
    version: "FCS3.1",
    nEvents: n,
    instrument: "cytof",
    keywords: {},
    channels: [["In113Di", "113In_CD45"], ["In115Di", "115In_CD45"]].map(([name, marker], index) => ({ index, name, marker, bits: 32, range: 100_000 })),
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
const downloads: { name: string; blob: Blob }[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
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

/** The file loaded, the table imported with Below zero at `belowZero` (untouched when undefined), the hierarchy saved: its "# gate:" lines. */
async function importAndSave(belowZero?: number): Promise<{ lines: string[]; shown: string }> {
  act(() => root.render(<App />));
  const fcsInput = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((c) => !c.hasAttribute("webkitdirectory"))!;
  const fcs = new File([Uint8Array.from([1])], "D1.fcs");
  Object.defineProperty(fcs, "arrayBuffer", { value: async () => Uint8Array.from([1]).buffer });
  await choose(fcsInput, fcs);
  await choose(host.querySelector<HTMLInputElement>('input[accept=".csv,.tsv,.txt"]')!, textFile("barcodes.csv", TABLE));
  const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Import hierarchy"]')!;
  const field = dialog.querySelector<HTMLInputElement>('.gl-import-below-zero input[aria-label="Below zero"]')!;
  const shown = field.value;
  if (belowZero !== undefined) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(field, String(belowZero));
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await act(async () => { [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Import")!.click(); });
  await settle();
  await settle();
  expect(host.querySelector('[aria-label="Import hierarchy"]')).toBeNull();
  let item: HTMLButtonElement | undefined;
  for (const trigger of host.querySelectorAll<HTMLButtonElement>(".gl-menu-trigger")) {
    act(() => trigger.click());
    item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.trim() === "Save hierarchy CSV…");
    if (item) break;
    act(() => trigger.click());
  }
  act(() => item!.click());
  await settle();
  await act(async () => { [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save")!.click(); });
  await settle();
  const written = await readBlob(downloads.find((d) => d.name === "barcode-scheme.csv")!.blob);
  return { lines: written.split("\n").filter((l) => l.startsWith("# gate:")), shown };
}

/** A gate line's vertices by gate name. */
const verticesOf = (lines: string[]): Record<string, [number, number][]> => Object.fromEntries(lines.map((line) => {
  const [name, , , , points] = line.split("|").map((p) => p.trim());
  return [name.replace(/^# gate: /, ""), [...points.matchAll(/\(([^,]+),([^)]+)\)/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number])];
}));

describe("the import's Below zero", () => {
  it("sets the created gates' axis edges 0.2 below zero by default, the default template's own depth", async () => {
    const { lines, shown } = await importAndSave();
    expect(shown).toBe("0.2");
    const gates = verticesOf(lines);
    expect(gates["113-115-"]).toEqual([[-0.2, -0.2], [1.5, -0.2], [1.5, 1], [1, 1.5], [-0.2, 1.5]]);
    expect(gates["113-115+"]).toEqual([[1.8, -0.2], [6.2, -0.2], [6.2, 2.2], [3.4, 1.7], [1.8, 0.2]]);
    expect(gates["113+115-"]).toEqual([[-0.2, 1.8], [0.2, 1.8], [1.7, 3.4], [2.2, 6.2], [-0.2, 6.2]]);
    expect(gates["113+115+"]).toEqual([[1.5, 2.3], [2.3, 1.5], [6, 4], [6, 6], [4, 6]]);
  });

  it("moves the created gates' axis edges to the field's value, and nothing else", async () => {
    const { lines } = await importAndSave(0.35);
    const gates = verticesOf(lines);
    expect(gates["113-115-"]).toEqual([[-0.35, -0.35], [1.5, -0.35], [1.5, 1], [1, 1.5], [-0.35, 1.5]]);
    expect(gates["113-115+"]).toEqual([[1.8, -0.35], [6.2, -0.35], [6.2, 2.2], [3.4, 1.7], [1.8, 0.2]]);
    expect(gates["113+115-"]).toEqual([[-0.35, 1.8], [0.2, 1.8], [1.7, 3.4], [2.2, 6.2], [-0.35, 6.2]]);
    expect(gates["113+115+"]).toEqual([[1.5, 2.3], [2.3, 1.5], [6, 4], [6, 6], [4, 6]]);
  });
});
