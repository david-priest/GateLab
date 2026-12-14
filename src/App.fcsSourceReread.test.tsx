// @vitest-environment jsdom
//
// An open FCS file is kept on disk, not as a second copy of its bytes beside the parsed events
// (0.92 GB on a file of 3.19 million events of 77 channels), and read again where its bytes are
// needed. Through the app: Save Portable Copy writes the file's bytes as they were opened, read
// again from the file; once the file has been moved, Save Portable Copy and the FlowJo export with
// its FCS files each say which file could not be read, and write nothing. Synthetic file D1.fcs.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => null,
}));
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
import { writeFcs } from "./engine/fcsExport";
import { MemoryDirectoryHandle } from "./testDirectory";
import { resetHandleWritesRefused } from "./saveFallback";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  URL.createObjectURL = () => "blob:export";
  URL.revokeObjectURL = () => {};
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
  resetHandleWritesRefused();
  for (const key of ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"]) {
    delete (window as unknown as Record<string, unknown>)[key];
  }
});

const D1 = writeFcs(
  [Float32Array.from([100, 200, 300, 400]), Float32Array.from([10, 20, 30, 40])],
  [{ name: "FSC-A", desc: "" }, { name: "SSC-A", desc: "" }],
  { keywords: [["$FIL", "D1.fcs"]] },
).slice();

/** A file on disk that can be moved away after it was opened: then every read of it is refused, as Chrome refuses one. */
class MovableFile extends File {
  moved = false;
  override slice(start?: number, end?: number, type?: string): Blob {
    if (!this.moved) return super.slice(start, end, type);
    return {
      arrayBuffer: () => Promise.reject(new DOMException("The requested file could not be read.", "NotReadableError")),
    } as unknown as Blob;
  }
}

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const DT = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
const text = () => host.textContent?.replace(/\s+/g, " ") ?? "";

async function openD1(): Promise<MovableFile> {
  act(() => root.render(<App />));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  const file = new MovableFile([D1], "D1.fcs");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 3; i++) await settle();
  expect(text()).toContain("Added 1 FCS file to the workspace");
  return file;
}

/** Save Portable Copy into a file whose writes are kept; the bytes written, joined. */
async function savePortableCopy(): Promise<Uint8Array> {
  const written: Uint8Array[] = [];
  const handle = {
    kind: "file",
    name: "D1-bundle.gatelab",
    createWritable: async () => ({
      write: async (chunk: Uint8Array) => { written.push(chunk.slice()); },
      close: async () => undefined,
    }),
    getFile: async () => new File([], "D1-bundle.gatelab"),
  } as unknown as FileSystemFileHandle;
  Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn(async () => handle) });
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save Portable Copy…")!;
  await act(async () => { save.click(); });
  for (let i = 0; i < 4; i++) await settle();
  const out = new Uint8Array(written.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const chunk of written) { out.set(chunk, at); at += chunk.byteLength; }
  return out;
}

describe("an open FCS file kept on disk and read again", () => {
  it("writes the file's bytes, read again, into a portable copy", async () => {
    await openD1();
    const zip = await savePortableCopy();
    expect(text()).toContain("Saved portable bundle · D1-bundle.gatelab");
    const files = unzipSync(zip);
    const fcs = Object.entries(files).filter(([path]) => path.toLowerCase().endsWith(".fcs"));
    expect(fcs).toHaveLength(1);
    expect(fcs[0][1]).toEqual(D1);
  });

  it("names the file and writes no portable copy once the file has been moved", async () => {
    const file = await openD1();
    file.moved = true;
    const zip = await savePortableCopy();
    expect(zip.byteLength).toBe(0);
    expect(text()).toContain("GateLab could not read D1.fcs again from disk");
    expect(text()).toContain("moved, renamed, changed or deleted since it was opened");
    expect(text()).not.toContain("Saved portable bundle");
  });

  it("names the file and writes no FlowJo folder once the file has been moved", async () => {
    const file = await openD1();
    // CD4_positive: FSC-A 150 to 350 holds D1's events 2 and 3.
    const gating = `<?xml version="1.0"?><gating:Gating-ML xmlns:gating="${G}" xmlns:data-type="${DT}">
  <gating:RectangleGate gating:id="CD4_positive">
    <gating:dimension gating:min="150" gating:max="350"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
    <gating:dimension gating:min="0" gating:max="100"><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>`;
    const input = host.querySelector<HTMLInputElement>('input[accept=".xml,.wsp,.flowjo,.cef"]')!;
    const xml = new File([gating], "D1_gates.xml");
    Object.defineProperty(xml, "text", { value: async () => gating });
    Object.defineProperty(input, "files", { configurable: true, value: [xml] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    for (let i = 0; i < 4; i++) await settle();
    const confirm = [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => /^Import/.test(b.textContent ?? ""));
    if (confirm) { await act(async () => { confirm.click(); }); for (let i = 0; i < 4; i++) await settle(); }
    const row = [...host.querySelectorAll(".pop-row")].map((r) => r.textContent?.replace(/\s+/g, " ").trim()).find((t) => t?.startsWith("CD4_positive"));
    expect(/\+(\d+)\(/.exec(row ?? "")?.[1]).toBe("2");

    file.moved = true;
    const parent = new MemoryDirectoryHandle("Exports");
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: vi.fn() });
    Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: vi.fn(async () => parent) });
    const trigger = [...host.querySelectorAll<HTMLButtonElement>(".gl-menu-trigger")].find((b) => b.textContent?.includes("Export"))!;
    act(() => trigger.click());
    const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.trim() === "Export FlowJo workspace…")!;
    act(() => item.click());
    await settle();
    const modal = host.querySelector<HTMLElement>(".gl-modal")!;
    act(() => modal.querySelector<HTMLInputElement>('input[name="flowjo-export-folder"]')!.click());
    await settle();
    // The dialog sizes the folder from the file's size, without reading it.
    expect(modal.textContent).not.toContain("GateLab does not hold the bytes");
    const exportButton = [...modal.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Export")!;
    await act(async () => { exportButton.click(); });
    for (let i = 0; i < 4; i++) await settle();
    expect(text()).toContain("GateLab could not read D1.fcs again from disk");
    expect(parent.files().size).toBe(0);
  });
});
