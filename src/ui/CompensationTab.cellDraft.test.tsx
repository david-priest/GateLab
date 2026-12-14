// @vitest-environment jsdom

// The inline flow matrix cell kept the value typed into it after the cell was left, so when the
// same coefficient was staged again from elsewhere (the coefficient panel beside it, the sweep's
// "Use this value") the cell still showed the typed value and Apply wrote another. The typed draft
// now lives only while the cell is being typed in; left, the cell shows the staged value.
//
// Synthetic flow file: FL1-A, FL2-A; installed profile FL1-A to FL2-A 5%, FL2-A to FL1-A 2%.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateAndCanonicalizeCompensationMatrix } from "../engine/compensationProfile";
import { createCompensationBaselineProfile, type CompensationProfileRecord } from "../engine/compensationProfileRecord";
import type { FcsFile } from "../engine/fcs";
import { DEFAULT_FLOW_SOLVER_SETTINGS, FLOW_SOLVER_VERSION } from "../engine/flowCompensationEngine";
import { Sample } from "../engine/sample";
import { CompensationTab } from "./CompensationTab";
import { I18nProvider } from "./i18n";
import { clearPersistedTabState } from "./tabState";


let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  clearPersistedTabState();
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
  const n = 200;
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "flow", keywords: {},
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
    spillover: null,
  };
  return new Sample(fcs);
}

async function profile(): Promise<CompensationProfileRecord> {
  const matrix = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: ["FL1-A", "FL2-A"], receiverChannels: ["FL1-A", "FL2-A"],
    matrix: [[1, 0.05], [0.02, 1]],
  }, "flow-spillover");
  if (!matrix.ok) throw new Error("fixture matrix failed");
  return createCompensationBaselineProfile({
    kind: "flow-spillover", method: "matrix-inverse", solverVersion: FLOW_SOLVER_VERSION,
    solverSettings: DEFAULT_FLOW_SOLVER_SETTINGS, matrix: matrix.value,
  }, {
    profileId: "flow-profile", name: "Flow matrix", createdAt: "2026-12-10T00:00:00.000Z",
    origin: { type: "uploaded", fileName: "matrix.csv", format: "csv", sourceColumnHeader: "" },
  });
}

function install(s: Sample, p: CompensationProfileRecord): void {
  const included = p.scientific.matrix.receiverChannels;
  s.installCompensatedLayer({
    metadata: {
      profileId: p.profileId, profileHash: p.profileHash, matrixHash: p.matrixHash,
      kind: p.scientific.kind, method: p.scientific.method, includedPnns: included,
      channelBindings: included.map((pnn, receiverIndex) => ({
        pnn, fcsColumnIndex: s.channels.find((c) => c.pnn === pnn)!.columnIndex,
        matrixSourceIndex: p.scientific.matrix.sourceChannels.indexOf(pnn), matrixReceiverIndex: receiverIndex,
        included: true,
      })),
      transformBinding: { kind: "flow-linear" },
    },
    columns: included.map((pnn) => {
      const channel = s.channels.find((c) => c.pnn === pnn)!;
      return { pnn, fcsColumnIndex: channel.columnIndex, values: Float32Array.from(s.originalColumnData(s.index(channel.key)!)) };
    }),
  }, { activeLayer: "compensated" });
}

const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("the inline matrix cell and the coefficient panel", () => {
  it("shows in the cell the value Apply will write after the panel restages the pair", async () => {
    const s = sample();
    const p = await profile();
    install(s, p);
    const everyFile = vi.fn(async (_profile: CompensationProfileRecord) => undefined);
    act(() => root.render(
      <I18nProvider>
        <CompensationTab sample={s} compensationOn installedProfile={p} installedBaselineProfile={p}
          hasExistingGates onApplyProfile={async () => {}} onApplyRevision={everyFile} visible stateKey="w:cell-draft" />
      </I18nProvider>,
    ));
    const cell = () => host.querySelector<HTMLInputElement>('input.gl-comp-cell-input[data-source-index="0"][data-receiver-index="1"]')!;
    expect(cell().value).toBe("5.0");
    type(cell(), "6.5");
    act(() => cell().dispatchEvent(new FocusEvent("blur", { bubbles: false })));
    act(() => cell().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    // The coefficient panel for the pinned pair, beside the matrix.
    const editor = host.querySelector<HTMLInputElement>(".gl-comp-coefficient-editor input")!;
    expect(editor).not.toBeNull();
    expect(editor.value).toBe("6.5");
    type(editor, "7");
    expect(host.querySelector(".gl-comp-coefficient-history")?.textContent).toContain("Staged7.0%");

    // Apply writes 7%.
    act(() => host.querySelector<HTMLInputElement>('.gl-comp-revision-agreement input[type="checkbox"]')!.click());
    const apply = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Apply revised matrix")!;
    const cellBeforeApply = cell().value;
    await act(async () => { apply.click(); });
    for (let turn = 0; turn < 100 && everyFile.mock.calls.length === 0; turn++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    }
    expect(everyFile).toHaveBeenCalledTimes(1);
    expect(everyFile.mock.calls[0][0].scientific.matrix.matrix[0][1]).toBe(0.07);

    // The cell showed the value that was applied.
    expect(cellBeforeApply).toBe("7.0");
  });
  it("keeps what is being typed while the cell has focus, and the staged value once it is left", async () => {
    const s = sample();
    const p = await profile();
    install(s, p);
    act(() => root.render(
      <I18nProvider>
        <CompensationTab sample={s} compensationOn installedProfile={p} installedBaselineProfile={p}
          hasExistingGates onApplyProfile={async () => {}} onApplyRevision={async () => {}} visible stateKey="w:cell-draft-2" />
      </I18nProvider>,
    ));
    const cell = () => host.querySelector<HTMLInputElement>('input.gl-comp-cell-input[data-source-index="0"][data-receiver-index="1"]')!;
    type(cell(), "6.25");
    expect(cell().value).toBe("6.25");
    type(cell(), "");
    expect(cell().value).toBe("");
    act(() => cell().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    // Emptied, nothing new was staged: the last valid value typed, 6.25%, is what Apply writes.
    expect(cell().value).toBe("6.3");
    expect(host.querySelector(".gl-comp-coefficient-history")?.textContent).toContain("Staged6.3%");
  });
});
