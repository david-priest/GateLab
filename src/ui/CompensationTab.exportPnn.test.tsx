// @vitest-environment jsdom

// The Compensation tab's "Export CSV…" of a file's embedded matrix named the channels by their
// display key (with the $PnS marker where the file gives one) instead of $PnN, so GateLab's own
// Import CSV/TSV…, which matches parameters by $PnN, refused the file, as would any other tool.
// It now writes $PnN, as the Matrices list's Export of the same matrix does.
//
// Synthetic flow file: FL1-A ($PnS CD4), FL2-A ($PnS CD8), $SPILLOVER FL1-A→FL2-A 10%, FL2-A→FL1-A 5%.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "../engine/fcs";
import { Sample } from "../engine/sample";
import { CompensationTab } from "./CompensationTab";
import { I18nProvider } from "./i18n";
import { clearPersistedTabState } from "./tabState";
import { importedFlowMatrix } from "./compensationLibrary";

let host: HTMLDivElement;
let root: Root;
let blobs: Blob[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  clearPersistedTabState();
  blobs = [];
  vi.stubGlobal("URL", Object.assign(Object.create(URL), {
    createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:export"; },
    revokeObjectURL: () => undefined,
  }));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearPersistedTabState();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

function sample(): Sample {
  const n = 50;
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "flow",
    keywords: { $SPILLOVER: "2,FL1-A,FL2-A,1,0.1,0.05,1" },
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FL1-A", marker: "CD4", bits: 32, range: 262144 },
      { index: 2, name: "FL2-A", marker: "CD8", bits: 32, range: 262144 },
    ],
    columns: [
      Float32Array.from({ length: n }, (_, i) => 1000 + i),
      Float32Array.from({ length: n }, (_, i) => 10 * i),
      Float32Array.from({ length: n }, (_, i) => 3 * i),
    ],
    spillover: { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0.05, 1]] },
  };
  return new Sample(fcs);
}

describe("Export CSV of an embedded matrix", () => {
  it("writes $PnN channel names that Import CSV/TSV reads back", async () => {
    const s = sample();
    act(() => root.render(
      <I18nProvider>
        <CompensationTab sample={s} compensationOn={false} visible stateKey="w:export-pnn" />
      </I18nProvider>,
    ));
    const open = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Export CSV…")!;
    expect(open).toBeDefined();
    act(() => open.click());
    const download = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Download CSV")!;
    act(() => download.click());
    expect(blobs).toHaveLength(1);
    const csv = await blobs[0].text();
    const header = csv.split(/\r?\n/)[0];
    const readBack = await importedFlowMatrix(csv, "export.csv", new Set(["FSC-A", "FL1-A", "FL2-A"])).then(() => "read", (e: Error) => e.message);
    expect(readBack).toBe("read");
    expect(header).toBe('"channel","FL1-A","FL2-A"');
    expect(csv.split(/\r?\n/).slice(1, 3).map((line) => line.split(",").map((cell) => cell.replace(/"/g, ""))))
      .toEqual([["FL1-A", "1", "0.1"], ["FL2-A", "0.05", "1"]]);
  });
});
