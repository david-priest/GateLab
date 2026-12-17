// @vitest-environment jsdom

// What the Compensation tab derives from its staged coefficients keys on their revision
// (useStagedCoefficients): the working matrix, and from it the Check view's reading and the flow
// candidate preview. A change of the staged values reads again; staging a value already staged,
// or a render for anything else, does not. Before, every stage call made a new working matrix,
// so the Check view read every pair again and the preview was asked again for the same matrix.
//
// Synthetic files: a two-channel flow file (FL1-A, FL2-A) with an installed profile, and the
// simulated stained mass-cytometry panel of src/compensationScreen.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateAndCanonicalizeCompensationMatrix } from "../engine/compensationProfile";
import { createCompensationBaselineProfile, type CompensationProfileRecord } from "../engine/compensationProfileRecord";
import { CYTOF_NNLS_SOLVER_VERSION, DEFAULT_CYTOF_NNLS_SETTINGS } from "../engine/cytofCompensationEngine";
import type { FcsFile } from "../engine/fcs";
import { DEFAULT_FLOW_SOLVER_SETTINGS, FLOW_SOLVER_VERSION } from "../engine/flowCompensationEngine";
import { Sample } from "../engine/sample";
import { matrixFrom, PANEL, simulatePanel, TRUE_SPILL, withCoefficient } from "../compensationScreen/syntheticPanel.fixture";
import { CompensationTab } from "./CompensationTab";
import { I18nProvider } from "./i18n";
import { clearPersistedTabState } from "./tabState";

const screenJobs = vi.hoisted(() => ({ count: 0 }));
vi.mock("../compensationScreen/screenPairs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../compensationScreen/screenPairs")>();
  return {
    ...actual,
    createScreenJob: (...args: Parameters<typeof actual.createScreenJob>) => {
      screenJobs.count++;
      return actual.createScreenJob(...args);
    },
  };
});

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
  screenJobs.count = 0;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearPersistedTabState();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

const pause = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const button = (text: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent?.trim() === text);
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("the flow candidate preview", () => {
  function flowSample(): Sample {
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

  async function flowProfile(): Promise<CompensationProfileRecord> {
    const matrix = validateAndCanonicalizeCompensationMatrix({
      sourceChannels: ["FL1-A", "FL2-A"], receiverChannels: ["FL1-A", "FL2-A"],
      matrix: [[1, 0.05], [0.02, 1]],
    }, "flow-spillover");
    if (!matrix.ok) throw new Error("fixture matrix failed");
    return createCompensationBaselineProfile({
      kind: "flow-spillover", method: "matrix-inverse", solverVersion: FLOW_SOLVER_VERSION,
      solverSettings: DEFAULT_FLOW_SOLVER_SETTINGS, matrix: matrix.value,
    }, {
      profileId: "flow-profile", name: "Flow matrix", createdAt: "2026-12-15T00:00:00.000Z",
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

  it("is asked again when the staged values change, not when the same value is staged again or the tab renders", async () => {
    const s = flowSample();
    const p = await flowProfile();
    install(s, p);
    // Never answers: what is counted is how often the tab asks.
    const preview = vi.fn(() => new Promise<never>(() => undefined));
    const render = (hasExistingGates: boolean) => act(() => root.render(
      <I18nProvider>
        <CompensationTab sample={s} compensationOn installedProfile={p} installedBaselineProfile={p}
          hasExistingGates={hasExistingGates} onApplyProfile={async () => {}} onApplyRevision={async () => {}}
          onPreviewCompensationCandidate={preview} visible stateKey="w:staged-revision-preview" />
      </I18nProvider>,
    ));
    render(true);
    const cell = () => host.querySelector<HTMLInputElement>('input.gl-comp-cell-input[data-source-index="0"][data-receiver-index="1"]')!;

    type(cell(), "6.5");
    await pause(150);
    expect(preview).toHaveBeenCalledTimes(1);
    expect((preview.mock.calls[0] as unknown[])[2]).toEqual([[1, 0.065], [0.02, 1]]);

    // The same value typed another way stages the same coefficient: nothing to ask again.
    type(cell(), "6.50");
    await pause(150);
    render(false);
    await pause(150);
    expect(preview).toHaveBeenCalledTimes(1);

    type(cell(), "7");
    await pause(150);
    expect(preview).toHaveBeenCalledTimes(2);
    expect((preview.mock.calls[1] as unknown[])[2]).toEqual([[1, 0.07], [0.02, 1]]);
  });
});

describe("the Check view's reading", () => {
  const simulated = simulatePanel({ events: 4_000 });

  function panelSample(): Sample {
    const fcs: FcsFile = {
      version: "FCS3.1",
      nEvents: simulated.data.eventCount,
      instrument: "cytof",
      keywords: {},
      channels: PANEL.map((channel, index) => ({ index, name: channel.pnn, marker: channel.marker, bits: 32, range: 100_000 })),
      columns: PANEL.map((channel) => Float32Array.from(simulated.data.values(channel.pnn)!)),
      spillover: null,
    };
    return new Sample(fcs);
  }

  async function panelProfile(): Promise<CompensationProfileRecord> {
    const matrix = validateAndCanonicalizeCompensationMatrix(
      matrixFrom(withCoefficient(TRUE_SPILL, "Nd143Di", "Tb159Di", 0)),
      "cytof-spillover",
    );
    if (!matrix.ok) throw new Error("fixture matrix failed");
    return createCompensationBaselineProfile({
      kind: "cytof-spillover", method: "nnls", solverVersion: CYTOF_NNLS_SOLVER_VERSION,
      solverSettings: DEFAULT_CYTOF_NNLS_SETTINGS, matrix: matrix.value,
      includedChannels: PANEL.map((channel) => channel.pnn),
    }, {
      profileId: "panel-profile", name: "Panel matrix", createdAt: "2026-12-15T00:00:00.000Z",
      origin: { type: "uploaded", fileName: "matrix.csv", format: "csv", sourceColumnHeader: "" },
    });
  }

  function install(sample: Sample, profile: CompensationProfileRecord): void {
    if (profile.scientific.kind !== "cytof-spillover") throw new Error("not a mass-cytometry profile");
    const included = profile.scientific.includedChannels;
    sample.installCompensatedLayer({
      metadata: {
        profileId: profile.profileId, profileHash: profile.profileHash, matrixHash: profile.matrixHash,
        kind: profile.scientific.kind, method: profile.scientific.method, includedPnns: included,
        channelBindings: included.map((pnn) => ({
          pnn,
          fcsColumnIndex: sample.channels.find((channel) => channel.pnn === pnn)!.columnIndex,
          matrixSourceIndex: profile.scientific.matrix.sourceChannels.indexOf(pnn),
          matrixReceiverIndex: profile.scientific.matrix.receiverChannels.indexOf(pnn),
          included: true,
        })),
        transformBinding: { kind: "cytof-asinh", cofactor: 5 },
      },
      // The screen reads the stored counts; any layer of the right shape will do.
      columns: included.map((pnn) => {
        const channel = sample.channels.find((candidate) => candidate.pnn === pnn)!;
        return { pnn, fcsColumnIndex: channel.columnIndex, values: Float32Array.from(sample.originalColumnData(sample.index(channel.key)!)) };
      }),
    }, { activeLayer: "compensated" });
  }

  const settle = async () => {
    for (let turn = 0; turn < 400; turn++) {
      await pause(0);
      if (host.querySelector(".gl-comp-screen-scope")?.textContent?.includes("pairs read")) return;
    }
    throw new Error("the screen did not finish");
  };

  it("is read again when the staged values change, not when the same value is staged again or the tab renders", async () => {
    const sample = panelSample();
    const profile = await panelProfile();
    install(sample, profile);
    const render = (hasExistingGates: boolean) => act(() => root.render(
      <I18nProvider>
        <CompensationTab sample={sample} compensationOn installedProfile={profile} installedBaselineProfile={profile}
          hasExistingGates={hasExistingGates} onApplyProfile={async () => {}} visible stateKey="w:staged-revision-screen" />
      </I18nProvider>,
    ));
    render(false);
    const check = [...host.querySelectorAll<HTMLButtonElement>('.gl-comp-workspace-tabs [role="tab"]')]
      .find((candidate) => candidate.textContent?.trim().startsWith("Check"))!;
    act(() => check.click());
    await settle();
    expect(screenJobs.count).toBe(1);

    // The coefficient panel of one pair: stage 2%, which the matrix does not hold.
    const row = [...host.querySelectorAll<HTMLTableRowElement>(".gl-comp-screen-table tbody tr")]
      .find((candidate) => candidate.textContent?.includes("Nd143Di → Tb159Di"))!;
    act(() => row.click());
    const editor = () => host.querySelector<HTMLInputElement>(".gl-comp-coefficient-editor input")!;
    const stage = () => button("Stage value", host.querySelector(".gl-comp-coefficient-editor")!)!;
    type(editor(), "2");
    act(() => stage().click());
    await settle();
    expect(screenJobs.count).toBe(2);

    // The same value again, and a render for something else: the reading stands.
    expect(editor().value).toBe("2");
    act(() => stage().click());
    render(true);
    for (let turn = 0; turn < 20; turn++) await pause(0);
    expect(screenJobs.count).toBe(2);

    // Another value is read.
    type(editor(), "3");
    act(() => stage().click());
    await settle();
    expect(screenJobs.count).toBe(3);
  });
});
