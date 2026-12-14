// A pooled summary heatmap grouped by a file metadata column: its rows are told apart by the
// value they stand for, and a file is named, never shown by its internal id (ILLU-2). A gate on
// FSC-A × SSC-A holds every event; each file's three events sit at one FSC-A level, so a pooled
// row's median is its files' level. Four synthetic files: D1, D2 control at 100; D3, D4 treated at
// 900, with ids that are not their names.
import { describe, expect, it } from "vitest";
import { initialCoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "./hierarchies";
import { newGate, newPopulation, newRootPopulation } from "./models";
import { Sample } from "./sample";
import type { FcsFile } from "./fcs";
import {
  buildFigurePanel,
  figureHierarchies,
  figureRanges,
  layoutFigure,
  migrateFigure,
  prepareFigureSource,
  type FigurePanelData,
  type FigureSample,
  type FigureSpec,
} from "./figure";
import { defaultIllustrationConfig, figureStyle } from "./figureDefaults";
import { buildHeatmapMatrix } from "./figureHeatmap";

function fixture(files: [string, string, string, number][]) {
  const state = initialCoreState();
  const root = newRootPopulation();
  const gate = { ...newGate("CD4_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [1e6, 1e6]]), space: "raw" as const };
  const pop = newPopulation("CD4_positive", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  root.children = [pop.population_id];
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations: { [root.population_id]: root, [pop.population_id]: pop },
    root_population_id: root.population_id,
    active_population_id: pop.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  const trees = figureHierarchies(state);
  const samples: FigureSample[] = files.map(([id, name, condition, level]) => {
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
      columns: [Float32Array.from([level, level, level]), Float32Array.from([10, 20, 30])],
    };
    return { id, name, sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID, metadata: { condition } };
  });
  const sources = samples.map((s) => prepareFigureSource(s, trees[DEFAULT_HIERARCHY_ID], state));
  return { state, trees, pop, samples, sources };
}

function matrixFor(f: ReturnType<typeof fixture>) {
  const base = migrateFigure(null, f.samples, f.trees, DEFAULT_HIERARCHY_ID, "FSC-A", "SSC-A");
  const figure: FigureSpec = {
    ...base,
    composition: "pool",
    populations: [{ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: f.pop.population_id, label: "CD4_positive" }],
    plots: [{ id: "hm", name: "Heatmap", x: "FSC-A", y: "", type: "heatmap" }],
    rows: ["metadata:condition", "populations"],
    columns: ["plots"],
    pages: [],
  };
  const page = layoutFigure(figure, f.samples, f.trees)[0];
  const ranges = figureRanges(f.sources, figure);
  const options = figureStyle(defaultIllustrationConfig());
  const data: Record<string, FigurePanelData> = {};
  for (const panel of page.panels) data[panel.key] = buildFigurePanel(panel, figure, f.sources, f.trees, options, ranges);
  return { page, matrix: buildHeatmapMatrix(page, data, { heatmapScale: "none" } as never)! };
}

describe("A pooled summary heatmap with rows by file metadata", () => {
  it("labels two files per value by the value, each row with its own median and count", () => {
    const f = fixture([
      ["id-d1", "D1.fcs", "control", 100],
      ["id-d2", "D2.fcs", "control", 100],
      ["id-d3", "D3.fcs", "treated", 900],
      ["id-d4", "D4.fcs", "treated", 900],
    ]);
    const { page, matrix } = matrixFor(f);
    expect(page.rows.map((r) => r[0].label)).toEqual(["control", "treated"]);
    // Each row pools its value's two files: six events in the gate, median FSC-A 100 and 900.
    expect(matrix.rows.map((r) => [r.label, r.count])).toEqual([
      ["CD4_positive · control · 2 files", 6],
      ["CD4_positive · treated · 2 files", 6],
    ]);
    expect(matrix.raw.map((r) => r[0])).toEqual([100, 900]);
  });

  it("labels one file per value by the value, not by the file's id", () => {
    const f = fixture([
      ["id-d1", "D1.fcs", "control", 100],
      ["id-d3", "D3.fcs", "treated", 900],
    ]);
    const { matrix } = matrixFor(f);
    expect(matrix.rows.map((r) => [r.label, r.count])).toEqual([
      ["CD4_positive · control", 3],
      ["CD4_positive · treated", 3],
    ]);
    expect(matrix.raw.map((r) => r[0])).toEqual([100, 900]);
  });
});
