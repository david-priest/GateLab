// @vitest-environment jsdom
// What reads the tree after another tree is made current. A workspace may hold several trees; one
// is the current tree, and every file is gated with it, each through its own tailoring of it. These
// pin the Statistics tab's, the Illustration tab's and the exports' side of that: each file is on
// the current tree or its own copy of it, never on a copy of the tree left, and what is counted,
// drawn or written is the current tree's. Synthetic files D1 and D2, populations CD4 and CD8.

import { describe, expect, it } from "vitest";
import { coreReducer, currentHierarchyId, initialCoreState, type CoreState } from "./store";
import { cloneHierarchyTree, emptyHierarchyTree, fileHierarchyId, storeHierarchy, type StoredHierarchy } from "./engine/hierarchies";
import { templateOf } from "./engine/groups";
import { Sample } from "./engine/sample";
import type { FcsFile } from "./engine/fcs";
import { exportFlowJoWorkspace, type FlowJoExportSample } from "./engine/flowjoExport";
import { exportGatingML } from "./engine/gatingmlExport";
import { figureHierarchies, figurePopulationApplies, resolveFigurePopulation, type FigureSample } from "./engine/figure";

const sample = () => new Sample({
  version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: {}, spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([1000, 2000, 3000, 4000]), Float32Array.from([1000, 2000, 3000, 4000])],
} as FcsFile);
const d1 = sample();
const d2 = sample();

const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));

/**
 * Tree "Main" with CD4, D1 tailoring it in its own copy; tree "Sort" with CD8, D2 tailoring it in
 * its own copy; "Sort" made current.
 */
function twoTrees() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "CD4", xChannel: "FSC-A", yChannel: "SSC-A",
    vertices: [[0, 0], [2500, 5000]], createPop: { name: "CD4", parentId: state.root_population_id! } });
  const main = currentHierarchyId(state);
  const copyOf = (id: string, owner: string, source: StoredHierarchy): StoredHierarchy => {
    const c = cloneHierarchyTree(source.populations, source.root_population_id!, source.gates, source.gate_order);
    return { id, name: `${owner} · ${source.name}`, owner_sample_id: owner, structure_locked: true, source_hierarchy_id: source.id,
      source_gate_ids: invert(c.gateIdMap), source_population_ids: invert(c.idMap),
      gates: c.gates, gate_order: c.gate_order, populations: c.populations, root_population_id: c.root_population_id,
      active_population_id: c.root_population_id, selected_pop_ids: [] };
  };
  state = coreReducer(state, { type: "addHierarchyCopies", copies: [copyOf("d1-main", "D1", storeHierarchy(state.hierarchies[0], state))], activeHierarchyId: main, assignments: { D1: "d1-main" } });
  const sort: StoredHierarchy = { id: "sort", name: "Sort", gates: {}, gate_order: [], selected_pop_ids: [], active_population_id: null, ...emptyHierarchyTree(4) };
  state = coreReducer(state, { type: "addHierarchyFamily", template: sort });
  state = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "CD8", xChannel: "FSC-A", yChannel: "SSC-A",
    vertices: [[2500, 0], [5000, 5000]], createPop: { name: "CD8", parentId: state.root_population_id! } });
  const live = storeHierarchy(state.hierarchies.find((h) => h.id === "sort")!, state);
  state = coreReducer(state, { type: "addHierarchyCopies", copies: [copyOf("d2-sort", "D2", live)], activeHierarchyId: "sort", assignments: { D2: "d2-sort" } });
  return { state, main };
}

/** Each file's tree, as the app gives the Statistics tab, the Plotting tab and the FlowJo export each file's tree. */
const treeIdOf = (state: CoreState, fileId: string) => fileHierarchyId(state.file_hierarchies[fileId], state.hierarchies);
const treeOf = (state: CoreState, id: string): StoredHierarchy => figureHierarchies(state)[id];
const names = (tree: { populations: Record<string, { name: string }> }) => Object.values(tree.populations).map((p) => p.name).sort();

describe("after another tree is made current", () => {
  it("gates each file with the current tree or its own copy of it, never a copy of the tree left", () => {
    const { state, main } = twoTrees();
    expect(currentHierarchyId(state)).toBe("sort");
    expect(state.hierarchies.some((h) => h.id === "d1-main")).toBe(true);
    expect(treeIdOf(state, "D1")).toBe("sort");
    expect(treeIdOf(state, "D2")).toBe("d2-sort");
    for (const id of ["D1", "D2"]) expect(templateOf(treeIdOf(state, id), state.hierarchies)?.id).toBe("sort");
    // Statistics counts the files whose tree is the current one, every file here, on its populations.
    expect(names(state)).toEqual(["All Events", "CD8"].sort());
    // Back on "Main", D1 has its own copy of it again.
    const back = coreReducer(state, { type: "makeCurrentHierarchy", id: main });
    expect(treeIdOf(back, "D1")).toBe("d1-main");
    expect(templateOf(treeIdOf(back, "D2"), back.hierarchies)?.id).toBe(main);
  });

  it("writes the current tree to a FlowJo workspace, each file with its own copy of it", () => {
    const { state } = twoTrees();
    const samples: FlowJoExportSample[] = [["D1", d1], ["D2", d2]].map(([id, s]) => {
      const tree = treeOf(state, treeIdOf(state, id as string));
      return { sample: s as Sample, fileName: `${id}.fcs`, gates: tree.gates, gate_order: tree.gate_order, populations: tree.populations, root_population_id: tree.root_population_id! };
    });
    const { xml } = exportFlowJoWorkspace({ samples });
    expect(xml).toContain('name="CD8"');
    expect(xml).not.toContain('name="CD4"');
  });

  it("writes the current tree to Gating-ML and to a gating template", () => {
    const { state } = twoTrees();
    const xml = exportGatingML({ gates: state.gates, gate_order: state.gate_order, populations: state.populations, root_population_id: state.root_population_id!, sample: d1, format: "standard", timestamp: "t" });
    expect(xml).toContain("CD8");
    expect(xml).not.toContain("CD4");
    // The gating template of the current gates is written from the tree the live one belongs to.
    expect(templateOf(state.active_hierarchy_id, state.hierarchies)?.id).toBe("sort");
  });

  it("draws no Illustration panel of a population of the tree left in a file of the current tree", () => {
    const { state, main } = twoTrees();
    const trees = figureHierarchies(state);
    const cd4 = Object.values(trees[main].populations).find((p) => p.name === "CD4")!.population_id;
    const cd8 = Object.values(state.populations).find((p) => p.name === "CD8")!.population_id;
    const file = (id: string): FigureSample => ({ id, name: id, sample: d1, hierarchyId: treeIdOf(state, id) });
    for (const id of ["D1", "D2"]) {
      expect(figurePopulationApplies({ hierarchyId: main, populationId: cd4, label: "CD4" }, file(id), trees, {})).toBe(false);
      expect(resolveFigurePopulation({ hierarchyId: main, populationId: cd4, label: "CD4" }, trees[treeIdOf(state, id)], trees).status).toBe("missing");
      expect(figurePopulationApplies({ hierarchyId: "sort", populationId: cd8, label: "CD8" }, file(id), trees, {})).toBe(true);
    }
  });
});
