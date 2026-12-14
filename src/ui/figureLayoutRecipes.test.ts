// An Illustration panel sent to the Layout tab ("Add … to the Layout tab", "Open in Gating") names
// the population the panel draws for each file: the figure's explicit mapping first, never the
// file's root in place of a population the panel cannot draw, and no file the figure limits away
// (ILLU-4). D1 is gated with tree "main" (CD4_positive: FSC-A < 150, 1 of its 3 events); D2 with
// an independent tree "other" whose CD4_positive (FSC-A > 150, 2 of 3) has no provenance link, so
// it is reached only by an explicit mapping. Synthetic files and trees.
import { describe, expect, it } from "vitest";
import { initialCoreState } from "../store";
import { DEFAULT_HIERARCHY_ID, storeHierarchy, type StoredHierarchy } from "../engine/hierarchies";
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
import { figureLayoutRecipes } from "./figureLayoutRecipes";

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10, 200, 300]), Float32Array.from([10, 20, 30])],
});

function fixture() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const gate = { ...newGate("CD4_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [150, 1e6]]), space: "raw" as const };
  const cd4 = newPopulation("CD4_positive", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  root.children = [cd4.population_id];
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations: { [root.population_id]: root, [cd4.population_id]: cd4 },
    root_population_id: root.population_id,
    active_population_id: cd4.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  // An independent tree for D2 (made on its own, not copied from main).
  const oRoot = newRootPopulation();
  const oGate = { ...newGate("CD4_gate", "rectangle", "FSC-A", "SSC-A", [[150, 0], [1000, 1e6]]), space: "raw" as const };
  const oCd4 = newPopulation("CD4_positive", [{ gate_id: oGate.gate_id, include: true }], oRoot.population_id);
  oRoot.children = [oCd4.population_id];
  const other: StoredHierarchy = storeHierarchy(
    { id: "other", name: "Other tree" },
    {
      gates: { [oGate.gate_id]: oGate },
      gate_order: [oGate.gate_id],
      populations: { [oRoot.population_id]: oRoot, [oCd4.population_id]: oCd4 },
      root_population_id: oRoot.population_id,
      active_population_id: oCd4.population_id,
      selected_pop_ids: [],
    },
  );
  state.hierarchies.push({ id: "other", name: "Other tree" } as never);
  state.stored_hierarchies.other = other;
  const trees = figureHierarchies(state);
  const samples: FigureSample[] = [
    { id: "D1", name: "D1.fcs", sample: new Sample(fcs()), hierarchyId: DEFAULT_HIERARCHY_ID },
    { id: "D2", name: "D2.fcs", sample: new Sample(fcs()), hierarchyId: "other" },
  ];
  const sources = samples.map((s) => prepareFigureSource(s, trees[s.hierarchyId], state));
  return { state, trees, cd4, oCd4, oRoot, samples, sources };
}

describe("Layout plots from Illustration panels", () => {
  const ref = (f: ReturnType<typeof fixture>) => ({ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: f.cd4.population_id, label: "CD4_positive" });
  const mapped = (f: ReturnType<typeof fixture>) => ({ D2: { [JSON.stringify([DEFAULT_HIERARCHY_ID, f.cd4.population_id])]: f.oCd4.population_id } });
  const figureOf = (f: ReturnType<typeof fixture>, extra: Partial<FigureSpec> = {}): FigureSpec => ({
    ...migrateFigure(null, f.samples, f.trees, DEFAULT_HIERARCHY_ID, "FSC-A", "SSC-A"),
    populations: [ref(f)],
    rows: ["populations"],
    columns: ["samples"],
    ...extra,
  });
  const panelOf = (f: ReturnType<typeof fixture>, figure: FigureSpec, sampleId: string) =>
    layoutFigure(figure, f.samples, f.trees)[0].panels.find((p) => p.samples.includes(sampleId))!;
  const drawnEvents = (f: ReturnType<typeof fixture>, figure: FigureSpec, sampleId: string) => {
    const options = { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 };
    return buildFigurePanel(panelOf(f, figure, sampleId), figure, f.sources, f.trees, options, figureRanges(f.sources, figure)).config?.n_events ?? null;
  };
  const recipesOf = (f: ReturnType<typeof fixture>, figure: FigureSpec, sampleId: string) =>
    figureLayoutRecipes([panelOf(f, figure, sampleId)], figure, defaultIllustrationConfig(), (id) => f.sources.find((s) => s.id === id), f.trees);

  it("names the population the figure maps explicitly for a file", () => {
    const f = fixture();
    const figure = figureOf(f, { populationOverrides: mapped(f) });
    // The panel draws other's CD4_positive in D2: its two events above 150.
    expect(drawnEvents(f, figure, "D2")).toBe(2);
    const recipes = recipesOf(f, figure, "D2");
    expect(recipes.map((r) => [r.sampleId, r.populationId])).toEqual([["D2", f.oCd4.population_id]]);
    // D1 follows its own tree's CD4_positive: one event below 150.
    expect(drawnEvents(f, figure, "D1")).toBe(1);
    expect(recipesOf(f, figure, "D1").map((r) => [r.sampleId, r.populationId])).toEqual([["D1", f.cd4.population_id]]);
  });

  it("sends no plot for a file the panel cannot draw, never the file's root in its place", () => {
    const f = fixture();
    const figure = figureOf(f);
    // A panel of CD4_positive holding D2 unmapped, whose tree holds no corresponding population:
    // the panel draws nothing for it.
    const panel = { ...panelOf(f, figure, "D1"), samples: ["D2"] };
    const options = { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 };
    const data = buildFigurePanel(panel, figure, f.sources, f.trees, options, figureRanges(f.sources, figure));
    expect(data.config).toBeNull();
    // Sent to the Layout tab, it is no plot, not a plot of D2's All Events.
    expect(figureLayoutRecipes([panel], figure, defaultIllustrationConfig(), (id) => f.sources.find((s) => s.id === id), f.trees)).toEqual([]);
  });

  it("pools only the files a pooled panel draws: a file it cannot draw is not pooled as its root", () => {
    const f = fixture();
    const figure = figureOf(f, { columns: [], composition: "pool" });
    const panel = { ...layoutFigure(figure, f.samples, f.trees)[0].panels[0], samples: ["D1", "D2"] };
    const options = { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 };
    // D2 unmapped is left out of the pooled panel: D1's one event is drawn.
    expect(buildFigurePanel(panel, figure, f.sources, f.trees, options, figureRanges(f.sources, figure)).config?.n_events).toBe(1);
    const recipes = figureLayoutRecipes([panel], figure, defaultIllustrationConfig(), (id) => f.sources.find((s) => s.id === id), f.trees);
    expect(recipes.map((r) => [r.sampleId, r.populationId, r.pool])).toEqual([["D1", f.cd4.population_id, undefined]]);
  });

  it("leaves out of a pooled plot a file the figure limits to other populations", () => {
    const f = fixture();
    const figure = figureOf(f, {
      columns: [],
      composition: "pool",
      populationOverrides: mapped(f),
      // D2 is limited to its root: the pooled CD4_positive panel draws D1's event alone.
      samplePopulations: {
        D1: [ref(f)],
        D2: [{ hierarchyId: "other", populationId: f.oRoot.population_id, label: "All Events" }],
      },
    });
    const panel = layoutFigure(figure, f.samples, f.trees)[0].panels[0];
    expect(panel.samples).toEqual(["D1", "D2"]);
    const options = { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 };
    expect(buildFigurePanel(panel, figure, f.sources, f.trees, options, figureRanges(f.sources, figure)).config?.n_events).toBe(1);
    const recipes = figureLayoutRecipes([panel], figure, defaultIllustrationConfig(), (id) => f.sources.find((s) => s.id === id), f.trees);
    expect(recipes.map((r) => [r.sampleId, r.populationId, r.pool])).toEqual([["D1", f.cd4.population_id, undefined]]);
  });
});
