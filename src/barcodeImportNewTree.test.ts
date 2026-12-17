// A barcode scheme imported into a new tree: the tree added with its own All events, made
// current, the strategy merged under its root, as one undo entry; the tree the user was on is
// left byte-identical. Synthetic trees and gate names.

import { describe, expect, it } from "vitest";
import { coreReducer, currentHierarchyId, initialCoreState, type CoreState } from "./store";
import { storeHierarchy } from "./engine/hierarchies";
import { importedIntoNewTree, type ImportedStrategy } from "./barcodeImportNewTree";

const treeOf = (s: CoreState, id: string) => (id === s.active_hierarchy_id ? storeHierarchy(s.hierarchies.find((h) => h.id === id)!, s) : s.stored_hierarchies[id]);

/** The workspace: tree "main" with two gated populations. */
function workspace(): CoreState {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 100 });
  for (const name of ["Cells", "CD4_positive"]) {
    state = coreReducer(state, { type: "addGate", gateType: "rectangle", name,
      xChannel: "FSC-A", yChannel: "SSC-A", vertices: [[0, 0], [100, 100]],
      createPop: { name, parentId: state.active_population_id! } });
  }
  return state;
}

/** A strategy as an import builds one: a root with a QC population and a sample beneath it. */
function strategy(): ImportedStrategy {
  let s = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 100 });
  s = coreReducer(s, { type: "addGate", gateType: "rectangle", name: "Live", xChannel: "Time", yChannel: "DNA", vertices: [[0, 0], [50, 50]],
    createPop: { name: "Live", parentId: s.active_population_id! } });
  s = coreReducer(s, { type: "addGate", gateType: "rectangle", name: "113+115+", xChannel: "113In", yChannel: "115In", vertices: [[2, 2], [9, 9]],
    createPop: { name: "D1", parentId: s.active_population_id! } });
  return { gates: s.gates, gate_order: s.gate_order, populations: s.populations, root_population_id: s.root_population_id! };
}

describe("a barcode scheme imported into a new tree", () => {
  it("leaves the tree in view byte-identical and makes the new tree current with the imported populations", () => {
    const state = workspace();
    const originalId = currentHierarchyId(state);
    const before = JSON.stringify({ gates: treeOf(state, originalId).gates, populations: treeOf(state, originalId).populations });
    const made = importedIntoNewTree(state, "scheme", strategy())!;
    expect(made).not.toBeNull();
    const next = coreReducer(state, { type: "adoptStrategy", base: state, next: made.next });

    expect(JSON.stringify({ gates: treeOf(next, originalId).gates, populations: treeOf(next, originalId).populations })).toBe(before);
    expect(currentHierarchyId(next)).toBe(made.treeId);
    expect(next.active_hierarchy_id).toBe(made.treeId);
    expect(next.hierarchies.find((h) => h.id === made.treeId)?.name).toBe("scheme");
    // Its own All events, the QC population beneath it and the sample beneath that.
    const root = next.populations[next.root_population_id!];
    expect(root.parent_id).toBeNull();
    expect(treeOf(state, originalId).populations[root.population_id]).toBeUndefined();
    const live = root.children.map((id) => next.populations[id]);
    expect(live.map((p) => p.name)).toEqual(["Live"]);
    expect(live[0].children.map((id) => next.populations[id].name)).toEqual(["D1"]);
    expect(Object.values(next.gates).map((g) => g.name).sort()).toEqual(["113+115+", "Live"]);
    // Every reference resolves in the new tree's own gates.
    for (const pop of Object.values(next.populations)) for (const ref of pop.gate_refs) expect(next.gates[ref.gate_id]).toBeTruthy();

    // One undo entry: an Undo leaves no new tree and the original current.
    expect(next.undo.length).toBe(state.undo.length + 1);
    const undone = coreReducer(next, { type: "undo" });
    expect(undone.hierarchies.map((h) => h.id)).toEqual(state.hierarchies.map((h) => h.id));
    expect(currentHierarchyId(undone)).toBe(originalId);
    expect(JSON.stringify({ gates: undone.gates, populations: undone.populations })).toBe(JSON.stringify({ gates: state.gates, populations: state.populations }));
  });
});
