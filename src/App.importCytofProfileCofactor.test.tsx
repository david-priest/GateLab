// @vitest-environment jsdom
// A Gating-ML file GateLab wrote on a CyTOF compensation profile at arcsinh cofactor 6, imported
// onto the same FCS holding that profile's layer applied at cofactor 5. The import made the layer
// active, then set the file's cofactor to 6, at which the layer no longer holds
// (Sample.setCytofCofactor): the file went back to Original while the import said the profile
// layer had been made active, and every gate was counted on the uncompensated values. The import
// is now refused, naming the file and both cofactors, and the file stays as it was.
// Synthetic file, channels and matrix throughout.
//
// Eight events. Profile values: CD4 [0,0,2,15,38,60,150,300], CD19 [90,95,2,98,0,1,2,0];
// Original: CD4 [0,5,10,20,40,80,160,320], CD19 [100,100,100,100,3,3,3,3]. CD4_positive is
// CD4 8-400 x CD19 50-1,000 drawn in arcsinh: 1 event on the profile (event 4), 2 on Original.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompensationManager } from "./engine/compensationManager";
import type { PersistedCompensatedLayerBinding } from "./engine/workspaceCompensation";
import type { FcsFile } from "./engine/fcs";
import { exportGatingML } from "./engine/gatingmlExport";
import { newGate, newPopulation, type Gate, type PopulationMap } from "./engine/models";
import { applyGatingStrategy } from "./engine/populations";
import { Sample } from "./engine/sample";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

function cytofFcs(): FcsFile {
  return {
    version: "FCS3.1", nEvents: 8, instrument: "cytof", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "Time", marker: null, bits: 32, range: 1e6 },
      { index: 1, name: "Nd142Di", marker: "CD4", bits: 32, range: 1e6 },
      { index: 2, name: "Nd144Di", marker: "CD19", bits: 32, range: 1e6 },
    ],
    columns: [
      Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
      Float32Array.from([0, 5, 10, 20, 40, 80, 160, 320]),
      Float32Array.from([100, 100, 100, 100, 3, 3, 3, 3]),
    ],
  };
}

vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return { ...actual, parseFcs: () => cytofFcs() };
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

const PROFILE_VALUES = {
  Nd142Di: [0, 0, 2, 15, 38, 60, 150, 300],
  Nd144Di: [90, 95, 2, 98, 0, 1, 2, 0],
} as Record<string, number[]>;

const MATRIX = ["channel,Nd142Di,Nd144Di", "Nd142Di,1,0.1", "Nd144Di,0.05,1"].join("\n");

function textFile(text: string, name: string, type: string): File {
  const file = new File([text], name, { type });
  Object.defineProperty(file, "text", { value: async () => text });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(text).buffer });
  return file;
}

function fcsFile(name: string): File {
  const bytes = Uint8Array.from([70, 67, 83]);
  const file = new File([bytes], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  return file;
}

/** Apply installs the profile values above on each file, under the binding the manager makes. */
function applyInstallsLayer(): { files: Sample[]; bindings: PersistedCompensatedLayerBinding[] } {
  const files: Sample[] = [];
  const bindings: PersistedCompensatedLayerBinding[] = [];
  vi.spyOn(CompensationManager.prototype, "apply").mockImplementation(async function (this: CompensationManager, request) {
    let validated = request.profile;
    const targets = [];
    for (const { sample } of request.targets) {
      const { profile, binding } = await this.prepareExternalApplyBinding(request.profile, sample);
      validated = profile;
      sample.installCompensatedLayer({
        metadata: binding,
        columns: binding.channelBindings.filter(({ included }) => included).map(({ pnn, fcsColumnIndex }) => ({
          pnn, fcsColumnIndex, values: Float32Array.from(PROFILE_VALUES[pnn]),
        })),
      }, { activeLayer: "compensated" });
      files.push(sample);
      bindings.push(binding);
      targets.push({ sample, binding });
    }
    return { jobId: "applied", profile: validated, targets };
  });
  return { files, bindings };
}

function tree(sample: Sample) {
  const a = (v: number) => Math.asinh(v / sample.arcsinhCofactor);
  const gate: Gate = {
    ...newGate("CD4_positive", "rectangle", "CD4", "CD19", [[a(8), a(50)], [a(400), a(50)], [a(400), a(1000)], [a(8), a(1000)]]),
    ...sample.newGateSpaceFields("display", "CD4", "CD19"),
  };
  const root = newPopulation("All Events", [], null);
  const pos = newPopulation("CD4_positive", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  root.children.push(pos.population_id);
  const populations: PopulationMap = { [root.population_id]: root, [pos.population_id]: pos };
  return { gates: { [gate.gate_id]: gate }, gate_order: [gate.gate_id], populations, root_population_id: root.population_id };
}

function cd4Positive(sample: Sample, t: ReturnType<typeof tree>): number {
  const pops: PopulationMap = Object.fromEntries(Object.entries(t.populations).map(([id, p]) => [id, { ...p, children: [...p.children] }]));
  const { masks } = applyGatingStrategy(t.gates, pops, t.root_population_id, sample.gateAssayData());
  const id = Object.keys(pops).find((key) => pops[key].name === "CD4_positive")!;
  return masks[id].reduce((s, v) => s + v, 0);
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
const buttonNamed = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not(.gl-menu-trigger)")]
  .find((candidate) => candidate.textContent?.trim() === text);
const said = () => `${host.textContent ?? ""} ${host.querySelector(".gl-status-line")?.getAttribute("title") ?? ""}`;

describe("a CyTOF Gating-ML import drawn on a profile at another cofactor", () => {
  it("is refused, naming both cofactors, and the file stays on its profile layer", async () => {
    const { files, bindings } = applyInstallsLayer();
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
    const matrixInput = host.querySelector<HTMLInputElement>('input[aria-label="Choose CyTOF spillover matrix"]')!;
    Object.defineProperty(matrixInput, "files", { configurable: true, value: [textFile(MATRIX, "treated.csv", "text/csv")] });
    await act(async () => {
      matrixInput.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      buttonNamed("Apply NNLS compensation")!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle(10);
    expect(files).toHaveLength(1);
    const [d1] = files;
    expect(d1.arcsinhCofactor).toBe(5);
    expect(d1.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
    const at5 = tree(d1);
    expect(cd4Positive(d1, at5)).toBe(1);

    // The same file and profile, drawn and exported at cofactor 6.
    const drawn = new Sample(cytofFcs());
    drawn.setCytofCofactor(6);
    const binding = bindings[0];
    drawn.installCompensatedLayer({
      metadata: { ...binding, transformBinding: { kind: "cytof-asinh", cofactor: 6 } },
      columns: binding.channelBindings.filter(({ included }) => included).map(({ pnn, fcsColumnIndex }) => ({
        pnn, fcsColumnIndex, values: Float32Array.from(PROFILE_VALUES[pnn]),
      })),
    }, { activeLayer: "compensated" });
    const at6 = tree(drawn);
    expect(cd4Positive(drawn, at6)).toBe(1);
    const xml = exportGatingML({ ...at6, sample: drawn, format: "standard", acknowledgeProfileCompensation: true });

    act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "Gating")!.click());
    const xmlInput = host.querySelector<HTMLInputElement>('input[accept=".xml,.wsp,.flowjo,.cef"]')!;
    Object.defineProperty(xmlInput, "files", { configurable: true, value: [textFile(xml, "gates.xml", "text/xml")] });
    await act(async () => { xmlInput.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle(20);
    const importButton = buttonNamed("Import");
    if (importButton) {
      await act(async () => { importButton.click(); });
      await settle(20);
    }
    await settle(20);

    expect(said()).toContain("D1.fcs is compensated with a profile, applied at arcsinh cofactor 5, and these gates were drawn at cofactor 6");
    expect(said()).toContain("the gating strategy was not imported");
    expect(d1.arcsinhCofactor).toBe(5);
    expect(d1.activeLayer).toBe("compensated");
    expect(d1.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
    expect(cd4Positive(d1, at5)).toBe(1);
    expect([...host.querySelectorAll(".pop-row")].some((r) => r.textContent?.includes("CD4_positive"))).toBe(false);
  });
});
