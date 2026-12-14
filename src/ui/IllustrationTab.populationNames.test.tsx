// @vitest-environment jsdom
// The Illustration tab names a figure's populations as the tree names them now: renamed on the
// Gating tab, a population's row heading and its entry in the population order follow the new
// name (ILLU-3). Synthetic files D1, D2 and D3 in groups control and treated; nothing here is a
// real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IllustrationTab } from "./IllustrationTab";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, migrateFigure, type FigurePopulation, type FigureSample } from "../engine/figure";
import type { IllustrationConfig } from "../engine/workspace";
import { defaultIllustrationConfig } from "../engine/figureDefaults";

vi.mock("../plots/figurePlot", () => ({
  drawFigurePlot: (node: HTMLElement) => {
    node.innerHTML = '<svg aria-label="Rendered plot"></svg>';
  },
}));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function flush() {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await vi.runAllTimersAsync();
    });
}

const GROUPS: Record<string, string> = { D1: "control", D2: "treated", D3: "control" };

/** Three files of four events, one in each quadrant of a quadrant gate; a histogram plot, the populations on rows and files on columns. */
function fixture(ticked: string[] = ["Q1"]) {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "FSC-A", yChannel: "SSC-A",
    center: [50, 50], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["Q1", "Q2", "Q3", "Q4"],
  });
  const core = state as CoreState;
  const samples: FigureSample[] = ["D1", "D2", "D3"].map((id, i) => {
    const fcs: FcsFile = {
      version: "FCS3.1",
      nEvents: 4,
      instrument: "flow",
      keywords: {},
      spillover: null,
      channels: [
        { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
        { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
      ],
      columns: [Float32Array.from([10, 90, 90, 10].map((v) => v * (i + 1))), Float32Array.from([90, 90, 10, 10])],
    };
    return { id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs), metadata: { group: GROUPS[id] } };
  });
  const trees = figureHierarchies(core);
  const ref = (name: string): FigurePopulation => ({
    hierarchyId: core.active_hierarchy_id,
    populationId: Object.values(core.populations).find((p) => p.name === name)!.population_id,
    label: name,
  });
  const figure = migrateFigure(null, samples, trees, core.active_hierarchy_id, "FSC-A", "SSC-A");
  figure.populations = ticked.map(ref);
  figure.plots = [{ id: "size", name: "Size", x: "FSC-A", y: "FSC-A", type: "histogram" }];
  figure.rows = ["populations", "plots"];
  figure.columns = ["samples"];
  figure.panelSize = 200;
  const configRef: { current: IllustrationConfig | null } = {
    current: { ...defaultIllustrationConfig(), xChannels: ["FSC-A"], yChannel: "SSC-A", figure },
  };
  return {
    core,
    samples,
    trees,
    ref,
    props: {
      samples,
      state: core,
      configRef,
      checkedSampleIds: samples.map((s) => s.id),
      defaultX: "FSC-A",
      defaultY: "SSC-A",
      presets: [],
      onSavePreset: vi.fn(),
      onDeletePreset: vi.fn(),
      onConfigChange: vi.fn(),
      onOpenGating: vi.fn(),
      dataRevision: "initial",
    },
  };
}

const openSection = (name: string) =>
  act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === name)!.click());
const rowHeadings = () => [...host.querySelectorAll(".gl-figure-row-heading")].map((el) => el.textContent?.trim());
const orderRows = () => [...host.querySelectorAll('[role="listbox"][aria-label="Population order"] [role="option"]')].map((el) => el.textContent?.trim());

describe("Illustration: a population renamed on the Gating tab", () => {
  it("heads its row and stands in the population order under its new name", async () => {
    const fx = fixture(["Q1", "Q2"]);
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    expect(rowHeadings()).toEqual(expect.arrayContaining(["Q1", "Q2"]));
    // Q1 renamed on the Gating tab; the figure was saved with the old name.
    const q1 = fx.ref("Q1").populationId;
    const renamed = coreReducer(fx.core, { type: "renamePopulation", popId: q1, name: "CD4_positive" }) as CoreState;
    act(() => root.render(<IllustrationTab {...fx.props} state={renamed} />));
    await flush();
    expect(rowHeadings()).toEqual(expect.arrayContaining(["CD4_positive", "Q2"]));
    expect(rowHeadings()).not.toContain("Q1");
    openSection("Arrange");
    expect(orderRows()).toEqual(["CD4_positive", "Q2"]);
  });
});
