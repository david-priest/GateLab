// A figure names its populations as their trees name them now (ILLU-3). Two populations,
// CD4_positive (gate on FSC-A 0..150, one of D1's three events) and CD8_positive (FSC-A
// 150..1000, two events), whose names are then swapped on the Gating tab because the gates were
// labelled the wrong way round: each heading and overlay legend must name the population drawn
// under it as it is now named. Synthetic file D1.
import { describe, expect, it } from "vitest";
import { initialCoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import {
  buildFigurePanel,
  figureHierarchies,
  figureRanges,
  layoutFigure,
  migrateFigure,
  prepareFigureSource,
  type FigureSample,
  type FigureSpec,
} from "../engine/figure";
import { defaultIllustrationConfig, figureStyle } from "../engine/figureDefaults";
import { figureOfBlock } from "./LayoutFigure";
import { describeLayoutBlock } from "./layoutSources";
import { withCurrentPopulationNames } from "./figurePopulationNames";

function fixture() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const g4 = { ...newGate("G_low", "rectangle", "FSC-A", "SSC-A", [[0, 0], [150, 1e6]]), space: "raw" as const };
  const g8 = { ...newGate("G_high", "rectangle", "FSC-A", "SSC-A", [[150, 0], [1000, 1e6]]), space: "raw" as const };
  const low = newPopulation("CD4_positive", [{ gate_id: g4.gate_id, include: true }], root.population_id);
  const high = newPopulation("CD8_positive", [{ gate_id: g8.gate_id, include: true }], root.population_id);
  root.children = [low.population_id, high.population_id];
  Object.assign(state, {
    gates: { [g4.gate_id]: g4, [g8.gate_id]: g8 },
    gate_order: [g4.gate_id, g8.gate_id],
    populations: { [root.population_id]: root, [low.population_id]: low, [high.population_id]: high },
    root_population_id: root.population_id,
    active_population_id: low.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: 3,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    // One event under 150 (the "low" gate), two over it (the "high" gate).
    columns: [Float32Array.from([10, 200, 300]), Float32Array.from([10, 20, 30])],
  };
  const samples: FigureSample[] = [{ id: "D1", name: "D1.fcs", sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID }];
  return { state, root, low, high, samples };
}

function figureOf(f: ReturnType<typeof fixture>, overlay = false): FigureSpec {
  const trees = figureHierarchies(f.state);
  const refs = [
    { hierarchyId: DEFAULT_HIERARCHY_ID, populationId: f.low.population_id, label: "CD4_positive" },
    { hierarchyId: DEFAULT_HIERARCHY_ID, populationId: f.high.population_id, label: "CD8_positive" },
  ];
  const base = migrateFigure(null, f.samples, trees, DEFAULT_HIERARCHY_ID, "FSC-A", "SSC-A");
  return {
    ...base,
    populations: refs,
    ...(overlay ? { plots: base.plots.map((plot) => ({ ...plot, populations: refs })) } : {}),
    rows: ["populations"],
    columns: ["samples"],
    pages: ["plots"],
  };
}

/** The user swaps the two names on the Gating tab. */
function swapNames(f: ReturnType<typeof fixture>) {
  f.state.populations[f.low.population_id] = { ...f.low, name: "CD8_positive" };
  f.state.populations[f.high.population_id] = { ...f.high, name: "CD4_positive" };
}

describe("A figure's population names after a rename", () => {
  it("heads each panel with the name the population drawn in it has now", () => {
    const f = fixture();
    const saved = figureOf(f);
    swapNames(f);
    const trees = figureHierarchies(f.state);
    const figure = withCurrentPopulationNames(saved, trees);
    const page = layoutFigure(figure, f.samples, trees)[0];
    const sources = f.samples.map((s) => prepareFigureSource(s, trees[DEFAULT_HIERARCHY_ID], f.state));
    const options = { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 };
    const drawn = page.panels.map((panel) => ({
      heading: page.rows[panel.row][0].label,
      events: buildFigurePanel(panel, figure, sources, trees, options, figureRanges(sources, figure)).config!.n_events,
    }));
    // The low gate's one event is now CD8_positive, the high gate's two CD4_positive.
    expect(drawn).toEqual([{ heading: "CD8_positive", events: 1 }, { heading: "CD4_positive", events: 2 }]);
    // Ids and order are kept; only the names follow.
    expect(figure.populations.map((p) => p.populationId)).toEqual([f.low.population_id, f.high.population_id]);
  });

  it("names each trace of an overlay as now named", () => {
    const f = fixture();
    const saved = figureOf(f, true);
    swapNames(f);
    const trees = figureHierarchies(f.state);
    const figure = withCurrentPopulationNames(saved, trees);
    const page = layoutFigure(figure, f.samples, trees)[0];
    const sources = f.samples.map((s) => prepareFigureSource(s, trees[DEFAULT_HIERARCHY_ID], f.state));
    const options = { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 };
    const panel = page.panels.find((p) => p.samples.length)!;
    const data = buildFigurePanel(panel, figure, sources, trees, options, figureRanges(sources, figure));
    expect((data.config!.legend_entries as { name: string }[]).map((e) => e.name)).toEqual(["CD8_positive", "CD4_positive"]);
  });

  it("names a Layout figure block's populations as now named", () => {
    const f = fixture();
    const saved = figureOf(f, true);
    swapNames(f);
    const config = figureOfBlock({ kind: "figure", illustration: { ...defaultIllustrationConfig(), figure: saved }, page: 0 }, f.samples, f.state);
    expect(config.figure!.populations.map((p) => p.label)).toEqual(["CD8_positive", "CD4_positive"]);
    expect(config.figure!.plots[0].populations!.map((p) => p.label)).toEqual(["CD8_positive", "CD4_positive"]);
  });

  it("describes a Layout figure block by the populations' names now", () => {
    const f = fixture();
    const saved = figureOf(f);
    swapNames(f);
    const source = describeLayoutBlock(
      { id: "fig", x: 0, y: 0, width: 400, height: 300, z: 0, recipe: { kind: "figure", illustration: { ...defaultIllustrationConfig(), figure: saved }, page: 0 } },
      { files: f.samples, samples: [], state: f.state, metadataById: {}, checkedSampleIds: ["D1"], divisionProfiles: {}, dataRevision: 0, describePlot: () => null },
    )!;
    expect(source.populations).toEqual(["CD8_positive", "CD4_positive"]);
  });

  it("is the figure itself while every name is current, and keeps the saved name of a population no tree holds", () => {
    const f = fixture();
    const saved = figureOf(f, true);
    expect(withCurrentPopulationNames(saved, figureHierarchies(f.state))).toBe(saved);
    const gone = { ...saved, populations: [...saved.populations, { hierarchyId: DEFAULT_HIERARCHY_ID, populationId: "removed", label: "CD3_positive" }] };
    swapNames(f);
    expect(withCurrentPopulationNames(gone, figureHierarchies(f.state)).populations.map((p) => p.label)).toEqual(["CD8_positive", "CD4_positive", "CD3_positive"]);
  });
});
