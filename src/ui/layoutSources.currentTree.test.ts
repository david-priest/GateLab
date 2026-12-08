// A Layout block made on a tree that is no longer current. A workspace may hold several trees,
// one current, and every file is gated with it; a block names populations of the tree it was
// made on. After another tree is made current, a block naming a population of the other tree
// draws nothing for it and says which tree it is from, rather than drawing the current tree's
// population of the same name. Synthetic files D1 and D2 and populations CD4 and CD8.

import { describe, expect, it } from "vitest";
import { coreReducer, currentHierarchyId, duplicateHierarchyFamily, initialCoreState, recomputeGating, type CoreState } from "../store";
import { fileHierarchyId } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, type FigureSample } from "../engine/figure";
import type { LayoutItem, LayoutRecipe } from "../engine/layout";
import type { ChartSource } from "./LayoutChart";
import { describeLayoutBlock, type BlockSourceContext } from "./layoutSources";
import { currentTreeHierarchies, otherTreeOf } from "./currentTrees";

function fcs(cd4: number[]): FcsFile {
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "PE-A", marker: "CD8", bits: 32, range: 262144 },
  ];
  return { version: "FCS3.1", nEvents: cd4.length, instrument: "flow", keywords: {}, spillover: null, channels,
    columns: [Float32Array.from(cd4), Float32Array.from(cd4.map(() => 10))] };
}
const files: FigureSample[] = [
  { id: "D1", name: "D1", fileName: "D1.fcs", sample: new Sample(fcs([100, 2000, 4000, 6000])), hierarchyId: "" },
  { id: "D2", name: "D2", fileName: "D2.fcs", sample: new Sample(fcs([3000, 5000])), hierarchyId: "" },
];

/** Tree "Main" with CD4 (FITC-A over 1,000); a duplicate "Sort" whose CD4 starts at 5,000, made current. */
function twoTrees() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "CD4", xChannel: "CD4", yChannel: "CD8",
    vertices: [[1000, 0], [100000, 100]], space: "raw", createPop: { name: "CD4", parentId: state.root_population_id! } });
  const cd4 = state.active_population_id!;
  const main = currentHierarchyId(state);
  const copy = duplicateHierarchyFamily(state, main, "Sort")!;
  let moved = coreReducer(state, { type: "addHierarchyFamily", template: copy.template, copies: copy.copies });
  moved = coreReducer(moved, { type: "makeCurrentHierarchy", id: copy.template.id });
  const sortCd4 = Object.values(moved.populations).find((p) => p.name === "CD4")!.population_id;
  moved = coreReducer(moved, { type: "editGate", gateId: moved.populations[sortCd4].gate_refs[0].gate_id, vertices: [[5000, 0], [100000, 100]] });
  return { before: state, moved, cd4, sortCd4, main };
}

/** The Layout tab's context: each file with its tree, as the tab is given them. */
function contextOf(state: CoreState): BlockSourceContext {
  const trees = figureHierarchies(state);
  const samples: ChartSource[] = files.map((file) => {
    const tree = trees[fileHierarchyId(state.file_hierarchies[file.id], state.hierarchies)];
    return { id: file.id, name: file.fileName!, sample: file.sample, tree, derived: recomputeGating(file.sample, { ...state, ...tree }) };
  });
  return { files, samples, state, metadataById: {}, checkedSampleIds: ["D1", "D2"], divisionProfiles: {}, dataRevision: 0, describePlot: () => null };
}
const item = (recipe: LayoutRecipe): LayoutItem => ({ id: "i", x: 0, y: 0, width: 200, height: 200, z: 0, recipe });
const strategy = (populationId: string, pool?: string[]): LayoutRecipe => ({ kind: "strategy", sampleId: "D1", populationId, fullPath: true, displayMode: "pseudocolor", ...(pool ? { pool: { sampleIds: pool } } : {}) });

describe("a Layout block made on a tree that is no longer current", () => {
  it("counts its population on the tree it was made on while that tree is current", () => {
    const { before, cd4 } = twoTrees();
    expect(describeLayoutBlock(item(strategy(cd4)), contextOf(before))).toMatchObject({ populations: ["CD4"], counts: [3] });
  });

  it("does not draw the current tree's population of the same name in its place, alone or pooled", () => {
    const { moved, cd4 } = twoTrees();
    expect(describeLayoutBlock(item(strategy(cd4)), contextOf(moved))).toMatchObject({ populations: [], counts: [] });
    expect(describeLayoutBlock(item(strategy(cd4, ["D1", "D2"])), contextOf(moved))).toMatchObject({ populations: [], counts: [] });
  });

  it("counts a population of the current tree on the current tree", () => {
    const { moved, sortCd4 } = twoTrees();
    expect(describeLayoutBlock(item(strategy(sortCd4)), contextOf(moved))).toMatchObject({ populations: ["CD4"], counts: [1] });
  });

  it("names the tree a population is from when that tree is not current, and keeps only the current tree's", () => {
    const { moved, cd4, sortCd4, main } = twoTrees();
    expect(otherTreeOf(moved, cd4)).toBe(moved.hierarchies.find((h) => h.id === main)!.name);
    expect(otherTreeOf(moved, sortCd4)).toBeNull();
    expect(Object.keys(currentTreeHierarchies(moved))).toEqual([currentHierarchyId(moved)]);
  });
});
