// Refine gates applied to a new tree: the current tree copied under the given name as Duplicate
// copies it, the copy made current, the refined gates moved in the copy only, and the whole
// adopted as one undo entry. Synthetic trees and file ids.

import { describe, expect, it } from "vitest";
import { coreReducer, currentHierarchyId, initialCoreState, type CoreState } from "../store";
import { cloneHierarchyTree, isCopyRef, storeHierarchy, type StoredHierarchy } from "../engine/hierarchies";
import { refinedIntoNewTree } from "./refineIntoNewTree";

const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));
const treeOf = (s: CoreState, id: string) => (id === s.active_hierarchy_id ? storeHierarchy(s.hierarchies.find((h) => h.id === id)!, s) : s.stored_hierarchies[id]);
const vertices = (s: CoreState, treeId: string, gateId: string) => (treeOf(s, treeId).gates[gateId] as unknown as { vertices: [number, number][] }).vertices;

/** Tree "main" with two gates, D1.fcs tailoring the first in its own copy, "main" in view. */
function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 100 });
  for (const name of ["Cells", "CD4_positive"]) {
    state = coreReducer(state, { type: "addGate", gateType: "rectangle", name,
      xChannel: "FSC-A", yChannel: "SSC-A", vertices: [[0, 0], [100, 100]],
      createPop: { name, parentId: state.active_population_id! } });
  }
  const main = storeHierarchy(state.hierarchies[0], state);
  const c = cloneHierarchyTree(main.populations, main.root_population_id!, main.gates, main.gate_order);
  const copy: StoredHierarchy = { id: "d1-main", name: "D1.fcs · Main", owner_sample_id: "D1.fcs", structure_locked: true, source_hierarchy_id: main.id,
    source_gate_ids: invert(c.gateIdMap), source_population_ids: invert(c.idMap),
    gates: c.gates, gate_order: c.gate_order, populations: c.populations, root_population_id: c.root_population_id,
    active_population_id: c.root_population_id, selected_pop_ids: [] };
  state = coreReducer(state, { type: "addHierarchyCopies", copies: [copy], activeHierarchyId: "d1-main", assignments: { "D1.fcs": "d1-main" } });
  state = coreReducer(state, { type: "editGate", gateId: copy.gate_order[0], vertices: [[5, 5], [50, 50]] });
  state = coreReducer(state, { type: "switchHierarchy", id: "main", silent: true });
  const [cells, cd4] = state.gate_order;
  return { state, cells, cd4 };
}

describe("Refine gates applied to a new tree", () => {
  it("copies the tree under the name, makes the copy current and moves the ticked gates in the copy only", () => {
    const { state, cells, cd4 } = fixture();
    const before = JSON.stringify({ main: treeOf(state, "main").gates, d1: treeOf(state, "d1-main").gates });
    const next = refinedIntoNewTree(state, "Main refined", [{ gateId: cd4, vertices: [[10, 10], [90, 90]] }])!;
    expect(next).not.toBeNull();

    const added = next.hierarchies.filter((h) => !isCopyRef(h) && !state.hierarchies.some((o) => o.id === h.id));
    expect(added.map((h) => h.name)).toEqual(["Main refined"]);
    const newId = added[0].id;
    expect(currentHierarchyId(next)).toBe(newId);
    expect(next.active_hierarchy_id).toBe(newId);
    // D1.fcs follows its own copy of the new tree, with its tailoring.
    const d1New = next.hierarchies.find((h) => h.owner_sample_id === "D1.fcs" && h.source_hierarchy_id === newId)!;
    expect(next.file_hierarchies).toEqual({ "D1.fcs": d1New.id });

    // The original tree and D1.fcs's copy of it are byte-identical to before.
    expect(JSON.stringify({ main: treeOf(next, "main").gates, d1: treeOf(next, "d1-main").gates })).toBe(before);

    // In the copy, the ticked gate moved and the other did not.
    const copy = treeOf(next, newId);
    const byName = (name: string) => Object.keys(copy.gates).find((id) => copy.gates[id].name === name)!;
    expect(vertices(next, newId, byName(state.gates[cd4].name))).toEqual([[10, 10], [90, 90]]);
    expect(vertices(next, newId, byName(state.gates[cells].name))).toEqual(vertices(state, "main", cells));
  });

  it("is one undo entry: an Undo takes back the new tree and leaves the original current", () => {
    const { state, cd4 } = fixture();
    const next = refinedIntoNewTree(state, "Main refined", [{ gateId: cd4, vertices: [[10, 10], [90, 90]] }])!;
    const adopted = coreReducer(state, { type: "adoptStrategy", base: state, next });
    expect(adopted.undo.length).toBe(state.undo.length + 1);
    expect(adopted.hierarchies.some((h) => h.name === "Main refined")).toBe(true);

    const undone = coreReducer(adopted, { type: "undo" });
    expect(undone.hierarchies.map((h) => h.id)).toEqual(state.hierarchies.map((h) => h.id));
    expect(undone.hierarchies.some((h) => h.name === "Main refined")).toBe(false);
    expect(currentHierarchyId(undone)).toBe("main");
    expect(undone.active_hierarchy_id).toBe("main");
    expect(undone.file_hierarchies).toEqual(state.file_hierarchies);
    expect(JSON.stringify(undone.gates)).toBe(JSON.stringify(state.gates));
    expect(JSON.stringify(undone.stored_hierarchies)).toBe(JSON.stringify(state.stored_hierarchies));
  });

  it("sends each edit where the route sends it, on the state with the new tree in view and under its gate ids", () => {
    const { state, cells } = fixture();
    let seen: { live: string; gateIds: string[] } | null = null;
    const next = refinedIntoNewTree(state, "Main refined", [{ gateId: cells, vertices: [[20, 20], [60, 60]] }], (on, edit) => {
      seen = { live: on.active_hierarchy_id, gateIds: edit.type === "editGates" ? edit.edits.map((e) => e.gateId) : [] };
      // As the plot sends an edit of a gate the viewed file tailors: to that file's copy.
      const d1 = on.hierarchies.find((h) => h.owner_sample_id === "D1.fcs" && h.source_hierarchy_id === on.active_hierarchy_id)!;
      const own = Object.entries(on.stored_hierarchies[d1.id].source_gate_ids ?? {}).find(([, source]) => source === seen!.gateIds[0])![0];
      return { type: "editGatesIn", groups: [{ hierarchyId: d1.id, edits: [{ gateId: own, vertices: [[20, 20], [60, 60]] }] }] };
    })!;
    const newId = currentHierarchyId(next);
    expect(seen).toEqual({ live: newId, gateIds: [Object.keys(treeOf(next, newId).gates).find((id) => treeOf(next, newId).gates[id].name === state.gates[cells].name)] });
    const d1New = next.file_hierarchies["D1.fcs"];
    const d1Gate = treeOf(next, d1New).gate_order[0];
    expect(vertices(next, d1New, d1Gate)).toEqual([[20, 20], [60, 60]]);
    // The original's tailoring is untouched.
    expect(vertices(next, "d1-main", treeOf(state, "d1-main").gate_order[0])).toEqual([[5, 5], [50, 50]]);
  });

  it("is refused while a file's copy is the tree in view, whose gate ids are not the tree's", () => {
    const { state, cd4 } = fixture();
    const onCopy = coreReducer(state, { type: "switchHierarchy", id: "d1-main", silent: true });
    expect(onCopy.active_hierarchy_id).toBe("d1-main");
    expect(refinedIntoNewTree(onCopy, "Main refined", [{ gateId: cd4, vertices: [[1, 1], [2, 2]] }])).toBeNull();
  });
});
