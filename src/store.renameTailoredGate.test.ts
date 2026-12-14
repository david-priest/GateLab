// Renaming a gate of the tree discarded every file's tailored version of it (FJI-1, second review 2026-12-12).
// Synthetic: one tree with a rectangle "CD4_positive"; file f1 follows it on a locked copy whose
// CD4_positive gate was tailored (moved) for f1. The user renames the gate in the tree. Renaming is
// not a change of geometry, so f1's tailored rectangle must stay where f1 put it.
import { describe, expect, it } from "vitest";
import { coreReducer, initialCoreState } from "./store";
import { cloneHierarchyTree, storeHierarchy, type StoredHierarchy } from "./engine/hierarchies";

function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 100 });
  state = coreReducer(state, {
    type: "addGate", gateType: "rectangle", name: "CD4_positive", xChannel: "FSC-A", yChannel: "SSC-A",
    vertices: [[0, 0], [100, 100]], createPop: { name: "CD4_positive", parentId: state.active_population_id! },
  });
  const template = storeHierarchy(state.hierarchies[0], state);
  const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));
  const a = cloneHierarchyTree(template.populations, template.root_population_id!, template.gates, template.gate_order);
  // f1's own (tailored) rectangle: 500..600 instead of the tree's 0..100.
  const gates = { ...a.gates };
  const gid = a.gate_order[0];
  gates[gid] = { ...gates[gid], vertices: [[500, 500], [600, 600]] } as typeof gates[string];
  const c1: StoredHierarchy = {
    id: "c1", name: "f1 · Main", owner_sample_id: "f1", structure_locked: true, source_hierarchy_id: state.active_hierarchy_id,
    source_gate_ids: invert(a.gateIdMap), source_population_ids: invert(a.idMap),
    gates, gate_order: a.gate_order, populations: a.populations, root_population_id: a.root_population_id,
    active_population_id: a.root_population_id, selected_pop_ids: [],
  };
  state = coreReducer(state, { type: "addHierarchyCopies", copies: [c1], activeHierarchyId: state.active_hierarchy_id, assignments: { f1: "c1" } });
  return { state, gateId: state.gate_order[0] };
}

const vertsOf = (g: unknown) => (g as { vertices: number[][] }).vertices;

describe("renaming a gate a file tailored", () => {
  it("keeps the file's tailored geometry when the tree's gate is renamed", () => {
    const { state, gateId } = fixture();
    // Precondition: f1's copy holds its own rectangle.
    const before = Object.values(state.stored_hierarchies.c1.gates)[0];
    expect(vertsOf(before)).toEqual([[500, 500], [600, 600]]);
    // A geometry edit of another kind would be propagated only to untailored copies; a rename is
    // not a geometry edit at all.
    const next = coreReducer(state, { type: "renameGate", gateId, name: "CD4_pos" });
    const after = Object.values(next.stored_hierarchies.c1.gates)[0];
    expect(after.name).toBe("CD4_pos");
    expect(vertsOf(after)).toEqual([[500, 500], [600, 600]]);
  });
});
