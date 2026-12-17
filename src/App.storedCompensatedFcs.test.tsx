// @vitest-environment jsdom
// A file whose stored values it states are already compensated (GATELAB_ASSAY "compensated",
// GateLab's own Compensated FCS export) opens with its values as stored, and the header says they
// are compensated values instead of offering Original | Compensated over them (C-D4).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const flowFcs = (keywords: Record<string, string>): FcsFile => ({
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "FL1-A", marker: "CD3", bits: 32, range: 262144 },
    { index: 2, name: "FL2-A", marker: "CD19", bits: 32, range: 262144 },
  ],
  columns: [
    Float32Array.from([10, 20, 30]),
    Float32Array.from([100, 200, 300]),
    Float32Array.from([25, 45, 65]),
  ],
  spillover: { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0.05, 1]] },
});

let parsedFcs: FcsFile = flowFcs({});

vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => parsedFcs };
});

import App from "./App";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function open(name: string): Promise<void> {
  act(() => root.render(<App />));
  const input = host.querySelector<HTMLInputElement>('input[type="file"][accept=".fcs"]')!;
  const file = new File([Uint8Array.from([70, 67, 83])], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => Uint8Array.from([70, 67, 83]).buffer });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const switchSelector = '[role="radiogroup"][aria-label="Active assay layer for all tabs"]';

describe("App: a file whose values are already compensated", () => {
  it("shows its values as compensated as stored, naming the keyword, with no switch to compensate them again", async () => {
    parsedFcs = flowFcs({ GATELAB_ASSAY: "compensated" });
    await open("D1 compensated.fcs");
    expect(host.querySelector(switchSelector)).toBeNull();
    const stored = host.querySelector<HTMLElement>(".gl-header-assay-stored");
    expect(stored?.textContent).toBe("Compensated as stored");
    expect(stored?.title).toMatch(/GATELAB_ASSAY is "compensated"[\s\S]*compensating them again is refused/);
  });

  it("keeps Original | Compensated for a file that says nothing of the kind", async () => {
    parsedFcs = flowFcs({ GATELAB_ASSAY: "original" });
    await open("D1.fcs");
    expect(host.querySelector(switchSelector)).not.toBeNull();
    expect(host.querySelector(".gl-header-assay-stored")).toBeNull();
  });
});
