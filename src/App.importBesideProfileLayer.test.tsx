// @vitest-environment jsdom
// A file compensated in the Compensation tab holds a profile layer, beside which the file's own
// matrix cannot be turned on. A Gating-ML import whose gates name the FCS file's compensation
// failed there: the rollback threw, the file was left on its Original values and nothing was said.
// The import is now refused before anything changes, naming the file, and the file stays on its
// profile layer. Whether such an import should give up the profile layer instead is not decided.
// Synthetic file, channels and matrices throughout.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompensationManager } from "./engine/compensationManager";
import type { FcsFile } from "./engine/fcs";
import type { Sample } from "./engine/sample";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

/** FL1-A and FL2-A with the file's own matrix. */
function flowFcs(): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: 3,
    instrument: "flow",
    keywords: { $SPILLOVER: "2,FL1-A,FL2-A,1,0.1,0.05,1" },
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FL1-A", marker: null, bits: 32, range: 262144 },
      { index: 2, name: "FL2-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [
      Float32Array.from([10, 20, 30]),
      Float32Array.from([100, 200, 300]),
      Float32Array.from([25, 45, 65]),
    ],
    spillover: { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0.05, 1]] },
  };
}

vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => flowFcs() };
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

const MATRIX = ["channel,FL1-A,FL2-A", "FL1-A,1,0.2", "FL2-A,0.03,1"].join("\n");

/** One rectangle on FL1-A x FL2-A, drawn on the FCS file's own compensation. */
const GATING_ML = `<?xml version="1.0"?>
<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"
  xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">
  <gating:RectangleGate gating:id="g1" gating:name="CD4_positive">
    <gating:dimension gating:compensation-ref="FCS" gating:min="50" gating:max="1000"><data-type:fcs-dimension data-type:name="FL1-A"/></gating:dimension>
    <gating:dimension gating:compensation-ref="FCS" gating:min="0" gating:max="1000"><data-type:fcs-dimension data-type:name="FL2-A"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>`;

function fcsFile(name: string): File {
  const bytes = Uint8Array.from([70, 67, 83, ...new TextEncoder().encode(name)]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  return file;
}

function textFile(text: string, name: string, type: string): File {
  const file = new File([text], name, { type });
  Object.defineProperty(file, "text", { value: async () => text });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(text).buffer });
  return file;
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  let uuid = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", {
    randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}`,
    subtle: {
      digest: async (_algorithm: string, input: ArrayBuffer) => {
        const bytes = new Uint8Array(input);
        const output = new Uint8Array(32);
        for (let index = 0; index < bytes.length; index++) {
          output[index % output.length] = (output[index % output.length] * 31 + bytes[index] + index) & 0xff;
        }
        return output.buffer;
      },
    },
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
});

const settle = async (ms = 0) => {
  await act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

const button = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent?.trim() === text);

/** Apply installs a profile layer on each file, through the binding the manager makes. */
function applyInstallsLayer(): Sample[] {
  const files: Sample[] = [];
  vi.spyOn(CompensationManager.prototype, "apply").mockImplementation(async function (this: CompensationManager, request) {
    let validated = request.profile;
    const targets = [];
    for (const { sample } of request.targets) {
      const { profile, binding } = await this.prepareExternalApplyBinding(request.profile, sample);
      validated = profile;
      sample.installCompensatedLayer({
        metadata: binding,
        columns: binding.channelBindings.filter(({ included }) => included).map(({ pnn, fcsColumnIndex }) => ({
          pnn,
          fcsColumnIndex,
          values: Float32Array.from({ length: sample.fcs.nEvents }, (_, index) => 500 + index),
        })),
      }, { activeLayer: "compensated" });
      files.push(sample);
      targets.push({ sample, binding });
    }
    return { jobId: "applied", profile: validated, targets };
  });
  return files;
}

const layerShown = () =>
  host.querySelector('[role="radiogroup"][aria-label="Active assay layer for all tabs"] [aria-checked="true"]')?.textContent;
const said = () => `${host.textContent ?? ""} ${host.querySelector(".gl-status-line")?.getAttribute("title") ?? ""}`;

describe("a Gating-ML import naming FCS compensation onto a file compensated in the Compensation tab", () => {
  it("is refused, naming the file, and the file stays on its profile layer", async () => {
    const files = applyInstallsLayer();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      act(() => root.render(<App />));
      const fcsInput = [...host.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')]
        .find((input) => !input.hasAttribute("webkitdirectory"))!;
      Object.defineProperty(fcsInput, "files", { configurable: true, value: [fcsFile("D1.fcs")] });
      await act(async () => {
        fcsInput.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "Compensation")!.click());
      await settle(10);

      const matrixInput = host.querySelector<HTMLInputElement>('input[aria-label="Import a spillover matrix"]')!;
      Object.defineProperty(matrixInput, "files", { configurable: true, value: [textFile(MATRIX, "treated.csv", "text/csv")] });
      await act(async () => {
        matrixInput.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      await settle();
      const row = [...host.querySelectorAll<HTMLLIElement>(".gl-comp-lib-row")]
        .find((candidate) => candidate.querySelector(".gl-comp-lib-name")?.textContent === "treated")!;
      act(() => row.querySelector<HTMLButtonElement>(".gl-comp-lib-use")!.click());
      const dialog = host.querySelector<HTMLElement>(".gl-comp-lib-switch")!;
      act(() => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
      await act(async () => {
        button(dialog, "Use for the workspace")!.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await settle(20);
      expect(files).toHaveLength(1);
      const [d1] = files;
      expect(d1.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
      expect(layerShown()).toBe("Compensated");

      act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "Gating")!.click());
      const xmlInput = host.querySelector<HTMLInputElement>('input[accept=".xml,.wsp,.flowjo,.cef"]')!;
      Object.defineProperty(xmlInput, "files", { configurable: true, value: [textFile(GATING_ML, "gates.xml", "text/xml")] });
      await act(async () => { xmlInput.dispatchEvent(new Event("change", { bubbles: true })); });
      await settle(20);
      // The import dialog, where one is shown: import with its defaults.
      const importButton = [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")]
        .find((candidate) => candidate.textContent?.trim() === "Import");
      if (importButton) {
        await act(async () => { importButton.click(); });
        await settle(20);
      }
      await settle(20);

      expect(said()).toContain("D1.fcs holds a compensation matrix applied in the Compensation tab");
      expect(said()).toContain("so the gating strategy was not imported");
      expect(d1.activeLayer).toBe("compensated");
      expect(d1.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
      expect(layerShown()).toBe("Compensated");
      expect([...host.querySelectorAll(".pop-row")].some((r) => r.textContent?.includes("CD4_positive"))).toBe(false);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
