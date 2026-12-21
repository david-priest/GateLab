// @vitest-environment jsdom
//
// The Compensation tab's Matrices list after a Gating-ML import installs another matrix on an open
// file. The list read each file's matrix once per Sample, and the import installs its matrix in
// place on the file's existing Sample, so the list kept showing the file's own $SPILLOVER as the
// matrix in use and left the installed one out; "Use for the workspace" on that row then
// compensated every file with the file's own matrix, not the one the gates were drawn under.
// Synthetic: D1.fcs and D2.fcs, 4 events each, $SPILLOVER S_A over FL1-A and FL2-A; the Gating-ML
// file (GateLab's own export) defines S_W over the same detectors.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompensationManager } from "./engine/compensationManager";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const S_A = [[1, 0.1], [0.05, 1]];
const S_W = [[1, 0.25], [0.1, 1]];

const IDENTITY: Record<number, Record<string, string>> = {
  1: { $TOT: "4", $BTIM: "10:00:00", $ETIM: "10:01:00", $DATE: "01-JAN-2024", $FIL: "D1.fcs" },
  2: { $TOT: "4", $BTIM: "15:30:00", $ETIM: "15:31:00", $DATE: "02-FEB-2024", $FIL: "D2.fcs" },
};
function syntheticFcs(seed: number): FcsFile {
  const ch = (index: number, name: string, marker: string | null) => ({ index, name, marker, bits: 32, range: 262144 });
  return {
    version: "FCS3.1", nEvents: 4, instrument: "flow",
    keywords: { ...(IDENTITY[seed] ?? {}), $SPILLOVER: "2,FL1-A,FL2-A,1,0.1,0.05,1" },
    channels: [ch(0, "FSC-A", null), ch(1, "SSC-A", null), ch(2, "FL1-A", "CD4"), ch(3, "FL2-A", "CD8")],
    columns: [
      Float32Array.from([50000, 50000, 50000, 50000]), Float32Array.from([20000, 20000, 20000, 20000]),
      Float32Array.from([1000, 200, 1000, 200]), Float32Array.from([300, 300, 3000, 3000]),
    ],
    spillover: { channels: ["FL1-A", "FL2-A"], matrix: S_A.map((row) => [...row]) },
  } as unknown as FcsFile;
}
vi.mock("./engine/fcs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/fcs")>();
  return {
    ...actual,
    parseFcs: (buffer: ArrayBuffer) => syntheticFcs(new Uint8Array(buffer)[0]),
    readFcsFileKeywords: async (file: File) => syntheticFcs(new Uint8Array(await file.arrayBuffer())[0]).keywords,
  };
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
import { exportGatingML } from "./engine/gatingmlExport";
import { linkChildToParent, newGateRef, newPopulation, newRootPopulation, type Gate, type PopulationMap } from "./engine/models";
import { Sample } from "./engine/sample";
import type { WorkspaceFile } from "./engine/workspace";
import { saveWorkspaceCheckpoint } from "./engine/workspaceHistory";

/** GateLab's own Gating-ML export of a file compensated with S_W. */
function gatingMlUnderSW(): string {
  const s = new Sample(syntheticFcs(1));
  s.installExternalSpillover({ channels: ["FL1-A", "FL2-A"], matrix: S_W }, "Workspace matrix", { replaceEmbedded: true });
  s.setCompensation(true);
  const k = (p: string) => s.channels.find((c) => c.pnn === p)!.key;
  const gates = {
    g4: {
      gate_id: "g4", name: "CD4 gate", gate_type: "rectangle", x_channel: k("FL1-A"), y_channel: k("FL2-A"), space: "raw",
      vertices: [[500, -100000], [200000, -100000], [200000, 200000], [500, 200000]], color: "#000", label_offset: null,
    } as unknown as Gate,
  };
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const p = newPopulation("CD4_positive", [newGateRef("g4")], root.population_id, "and");
  populations[p.population_id] = p;
  populations = linkChildToParent(populations, p.population_id, root.population_id);
  return exportGatingML({ gates, gate_order: ["g4"], populations, root_population_id: root.population_id, sample: s, format: "standard", timestamp: "t" });
}

let root: Root;
let host: HTMLDivElement;
let uuid = 0;
const realSubtle = globalThis.crypto.subtle;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}`, subtle: realSubtle });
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

function fileOf(name: string, content: string | Uint8Array<ArrayBuffer>): File {
  const bytes: Uint8Array<ArrayBuffer> = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
  if (typeof content === "string") Object.defineProperty(file, "text", { value: async () => content });
  return file;
}
async function settle(): Promise<void> {
  await act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
async function feed(selector: string, files: File[]): Promise<void> {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  for (let i = 0; i < 4; i++) await settle();
}
const said = () => `${[...host.querySelectorAll(".gl-hint")].map((el) => el.textContent).join(" | ")} || ${host.querySelector(".gl-error")?.textContent ?? ""}`;
const rows = () => [...host.querySelectorAll<HTMLLIElement>(".gl-comp-lib-row")];
const meta = (row: Element) => row.querySelector(".gl-comp-lib-meta")?.textContent ?? "";
const tag = (row: Element) => row.querySelector(".gl-comp-lib-tag")?.textContent ?? "";
const dialog = () => host.querySelector<HTMLElement>(".gl-comp-lib-switch");
const button = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === text);

describe("Compensation Matrices list after a Gating-ML import installs another matrix on an open file", () => {
  it("shows the installed matrix as the one in use, and Use for the workspace applies it", async () => {
    vi.mocked(saveWorkspaceCheckpoint).mockClear();
    const requests: Parameters<CompensationManager["apply"]>[0][] = [];
    vi.spyOn(CompensationManager.prototype, "apply").mockImplementation(async (request) => {
      requests.push(request);
      return { jobId: "workspace-switch", profile: request.profile, targets: [] };
    });
    act(() => root.render(<App />));
    await feed('input[type=file][accept=".fcs"][multiple]', [fileOf("D1.fcs", Uint8Array.from([1])), fileOf("D2.fcs", Uint8Array.from([2]))]);
    const d1 = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((r) => r.textContent?.includes("D1.fcs"))!;
    await act(async () => { d1.click(); });
    await settle();

    // The Matrices list before the import: the files' own S_A, once.
    const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Compensation")!;
    act(() => tab.click());
    await settle();
    expect(rows().map(meta)).toEqual(["Primary · Embedded · D1.fcs · 2 channels"]);

    // Import the Gating-ML file onto D1, choosing its matrix (S_W) over the file's.
    await feed('input[accept=".xml,.wsp,.flowjo,.cef"]', [fileOf("treated_gatingml.xml", gatingMlUnderSW())]);
    const choice = host.querySelector<HTMLInputElement>('.gl-modal input[name="gatingml-import-matrix"][value="workspace"]');
    expect(choice, said()).not.toBeNull();
    await act(async () => { choice!.click(); });
    const confirm = [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => /^Import/.test(b.textContent ?? ""))!;
    await act(async () => { confirm.click(); });
    for (let i = 0; i < 4; i++) await settle();
    expect(host.querySelector(".gl-modal"), said()).toBeNull();

    const tabAgain = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Compensation")!;
    act(() => tabAgain.click());
    for (let i = 0; i < 3; i++) await settle();

    // In use: the matrix the import installed on D1, listed from the Gating-ML file; D2's own S_A
    // beside it, not in use.
    const active = rows().filter((row) => row.classList.contains("is-active"));
    expect(active, rows().map(meta).join(" | ")).toHaveLength(1);
    expect(meta(active[0])).toBe("From Workspace matrix · 2 channels · 1 of 2 files");
    expect(tag(active[0])).toBe("M2");
    // S_A, the matrix the data came in with, stays the primary M1, now listed as D2's.
    const own = rows().find((row) => row !== active[0])!;
    expect(meta(own)).toBe("Primary · Embedded · D2.fcs · 2 channels");
    expect(tag(own)).toBe("M1");

    // Use for the workspace on the row in use compensates every file with S_W.
    act(() => active[0].querySelector<HTMLButtonElement>(".gl-comp-lib-use")!.click());
    act(() => dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => {
      button(dialog()!, "Use for the workspace")!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].targets).toHaveLength(2);
    expect(requests[0].profile.scientific.matrix.matrix).toEqual(S_W);

    // A workspace saved now (the checkpoint taken before Use for the workspace) numbers both.
    const call = vi.mocked(saveWorkspaceCheckpoint).mock.calls.find((c) => c[2] === "before-compensation-apply");
    expect(call).toBeDefined();
    const numbers = ((call![1] as WorkspaceFile).display as { matrixNumbers?: { next: number; byKey: Record<string, number>; primary?: string | null } }).matrixNumbers!;
    expect(numbers.next).toBe(3);
    expect(Object.values(numbers.byKey).sort()).toEqual([1, 2]);
    expect(numbers.byKey[numbers.primary!]).toBe(1);
  });
});
