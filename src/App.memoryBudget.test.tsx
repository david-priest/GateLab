// @vitest-environment jsdom
//
// Before FCS files are read, GateLab says what their events will need when that is past the
// memory one tab should hold, and loads nothing unless told to go on. When the browser refuses the
// memory part way through ("RangeError: Array buffer allocation failed"), the file is named, the
// files after it are not loaded, and the files already open stay open and can be gated. Synthetic
// files D1.fcs, D2.fcs and D3.fcs; D3 declares 30,000,000 events of 40 channels.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
// The browser refuses the memory for D2.fcs's events.
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return {
    ...actual,
    parseFcs: (...args: Parameters<typeof actual.parseFcs>) => {
      const parsed = actual.parseFcs(...args);
      if (parsed.keywords.$FIL === "D2.fcs") throw new RangeError("Array buffer allocation failed");
      return parsed;
    },
  };
});

import App from "./App";
import { writeFcs } from "./engine/fcsExport";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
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

const fcsOf = (name: string, keywords: [string, string][] = []) => new File([writeFcs(
  [Float32Array.from([100, 200, 300, 400]), Float32Array.from([10, 20, 30, 40])],
  [{ name: "FSC-A", desc: "" }, { name: "SSC-A", desc: "" }],
  { keywords: [["$FIL", name], ...keywords] },
).slice()], name);

/** A file whose TEXT declares 30,000,000 events of 40 channels: 9.6 GB of values and display copies, by the estimate (the file itself is small). */
function largeDeclared(name: string): File {
  const text = `|$BEGINANALYSIS|0|$ENDANALYSIS|0|$BEGINSTEXT|0|$ENDSTEXT|0|$BEGINDATA|0|$ENDDATA|0|$BYTEORD|1,2,3,4|$DATATYPE|F|$MODE|L|$NEXTDATA|0|$PAR|40|$TOT|30000000|$FIL|${name}|`;
  const head = `FCS3.1    ${[58, 58 + text.length - 1, 0, 0, 0, 0].map((n) => String(n).padStart(8)).join("")}`;
  return new File([head + text], name);
}

async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
async function addFiles(files: File[]): Promise<void> {
  const input = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((i) => !i.hasAttribute("webkitdirectory"))!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
}
const text = () => host.textContent?.replace(/\s+/g, " ") ?? "";
const sampleRows = () => [...host.querySelectorAll(".gl-sample-row")].map((r) => r.textContent ?? "");

describe("memory before and while FCS files load", () => {
  it("says what a load past the budget needs, and loads nothing when told not to", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    act(() => root.render(<App />));
    await addFiles([largeDeclared("D3.fcs")]);
    expect(confirm).toHaveBeenCalledTimes(1);
    const asked = confirm.mock.calls[0] as unknown as [string];
    expect(asked[0]).toContain("Loading D3.fcs needs about 9.6 GB of memory for event values");
    expect(asked[0]).toContain("Load fewer files at once");
    expect(asked[0]).toMatch(/Load anyway\?$/);
    expect(text()).toContain("Nothing was loaded. Loading D3.fcs needs about 9.6 GB");
    expect(sampleRows()).toEqual([]);
  });

  it("asks nothing for files within the budget", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    act(() => root.render(<App />));
    await addFiles([fcsOf("D1.fcs")]);
    expect(confirm).not.toHaveBeenCalled();
    expect(text()).toContain("Added 1 FCS file to the workspace");
  });

  it("names the file the browser refused memory for, loads none after it, and keeps the files before it", async () => {
    act(() => root.render(<App />));
    await addFiles([fcsOf("D1.fcs"), fcsOf("D2.fcs"), fcsOf("D3.fcs")]);
    expect(text()).toContain("The browser could not give GateLab the memory for D2.fcs (4 events of 2 channels)");
    expect(text()).toContain("It was not loaded, nor were the 1 file after it; the files open are unchanged.");
    expect(text()).toContain("Added 1 FCS file to the workspace");
    expect(sampleRows()).toHaveLength(1);
    expect(sampleRows()[0]).toContain("D1.fcs");
    // The app goes on: another file loads.
    await addFiles([fcsOf("D4.fcs")]);
    expect(sampleRows()).toHaveLength(2);
  });
});
