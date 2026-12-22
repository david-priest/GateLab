// E20, fixed 2026-12-20 (expected failure in the bug hunt #1111): (first code review, 2026-12-10). A pooled Illustration summary heatmap leaves blank a channel
// any of its files lacks and summarises the rest. When the FIRST file is the one lacking a channel
// that a later file has, the identity check compares the later file's channel with the first
// file's, finds none, and refuses the whole panel ("Incompatible assay or channel identities"),
// so the valid channel is lost too; with the files in the other order the panel is built.
//
// Synthetic files: D1 has CD4 and CD8 only; D2 has CD4, CD8 and FSC-A. A quadrant on CD4 x CD8;
// the heatmap of the CD4_positive quadrant summarises CD4 and FSC-A, pooled over both files.

import { describe, expect, it } from "vitest";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "./hierarchies";
import { Sample } from "./sample";
import type { FcsFile } from "./fcs";
import { defaultIllustrationConfig, figureStyle } from "./figureDefaults";
import {
  buildFigurePanel,
  captureFigureTransforms,
  figureHierarchies,
  layoutFigure,
  migrateFigure,
  prepareFigureSource,
  type FigurePlot,
  type FigurePopulation,
  type FigureSample,
  type FigureSpec,
} from "./figure";

const LOW = 100;
const HIGH = 5000;

function file(id: string, columns: Record<string, number[]>): FigureSample {
  const names = Object.keys(columns);
  const marker: Record<string, string | null> = { "FITC-A": "CD4", "PE-A": "CD8", "FSC-A": null };
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: columns[names[0]].length,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: names.map((name, index) => ({ index, name, marker: marker[name], bits: 32, range: 262144 })),
    columns: names.map((name) => Float32Array.from(columns[name])),
  };
  return { id, name: `${id}.fcs`, sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID, metadata: {} };
}

// CD4_positive (CD4 high, CD8 low): D1 events 0 and 1, D2 events 0 and 1.
const D1 = file("D1", { "FITC-A": [HIGH, HIGH + 1000, LOW], "PE-A": [LOW, LOW, HIGH] });
const D2 = file("D2", { "FITC-A": [HIGH + 2000, HIGH + 3000, LOW], "PE-A": [LOW, LOW, HIGH], "FSC-A": [50, 70, 90] });

function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 3 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "CD4", yChannel: "CD8",
    center: [1000, 1000], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["CD8_positive", "CD4_CD8_positive", "CD4_positive", "CD4_CD8_negative"],
  });
  const core = state as CoreState;
  const quadrant = Object.values(core.gates).find((g) => g.gate_type === "quadrant")!;
  const cd4 = Object.values(core.populations).find((p) => p.gate_refs.some((r) => r.gate_id === quadrant.gate_id && r.quadrant === 3))!;
  const trees = figureHierarchies(core);
  const samples = [D1, D2];
  const ref: FigurePopulation = { hierarchyId: core.active_hierarchy_id, populationId: cd4.population_id, label: cd4.name };
  const heatmap: FigurePlot = { id: "heat", name: "Heatmap", x: "CD4", y: "", type: "heatmap", channels: ["CD4", "FSC-A"] };
  const figure: FigureSpec = captureFigureTransforms({
    ...migrateFigure(null, samples, trees, core.active_hierarchy_id, "CD4", "CD8"),
    sampleIds: ["D1", "D2"],
    populations: [ref],
    plots: [heatmap],
    rows: ["populations", "plots"],
    columns: ["samples"],
    pages: [],
    composition: "pool",
  }, samples);
  const [page] = layoutFigure(figure, samples, trees);
  const panel = page.panels.find((p) => p.samples.length === 2)!;
  const sources = samples.map((entry) => prepareFigureSource(entry, trees[core.active_hierarchy_id], core));
  return { panel, figure, sources, trees };
}

const style = figureStyle(defaultIllustrationConfig());

describe("E20 a pooled summary heatmap when the first file lacks one channel", () => {
  it("a pooled heatmap whose first file lacks one requested channel gives the same panel in either file order [E20]", () => {
    const fx = fixture();
    expect(fx.panel).toBeDefined();
    const build = (order: string[]) => buildFigurePanel({ ...fx.panel, samples: order }, fx.figure, fx.sources, fx.trees, style, {}, true);
    const completeFirst = build(["D2", "D1"]);
    const lackingFirst = build(["D1", "D2"]);
    // Complete file first: four gated events; CD4 summarised over both files, FSC-A blank.
    expect(completeFirst.problem).toBeUndefined();
    expect(completeFirst.config?.n_events).toBe(4);
    const summaries = completeFirst.config!.channel_summaries as (number | null)[];
    expect(summaries[0]).not.toBeNull();
    expect(summaries[1]).toBeNull();
    // The same files in the other order must give the same panel.
    expect(lackingFirst.problem ?? null, "the panel with D1 first").toBeNull();
    expect(lackingFirst.config?.channel_summaries).toEqual(summaries);
    expect(lackingFirst.config?.n_events).toBe(4);
  });
});
