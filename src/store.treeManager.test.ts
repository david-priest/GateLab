// A workspace may hold several trees. One is the current tree, and every file is gated with it,
// each through its own tailoring of that tree where it has any. These pin the store's side of a
// tree manager: making a tree current, adding one without making it current, duplicating one with
// its tailoring, and deleting one with what belongs to it. Synthetic trees and file ids.

import { describe, expect, it } from "vitest";
import { coreReducer, currentHierarchyId, duplicateHierarchyFamily, initialCoreState, openedHierarchyId, type CoreState } from "./store";
import { cloneHierarchyTree, emptyHierarchyTree, storeHierarchy, type StoredHierarchy } from "./engine/hierarchies";
import { groupsOf, templateOf } from "./engine/groups";

const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));

/** Tree "main" with two gated populations, and a second tree "sort" added beside it. */
function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 100 });
  for (const name of ["Cells", "CD4_positive"]) {
    state = coreReducer(state, { type: "addGate", gateType: "rectangle", name,
      xChannel: "FSC-A", yChannel: "SSC-A", vertices: [[0, 0], [100, 100]],
      createPop: { name, parentId: state.active_population_id! } });
  }
  const main = storeHierarchy(state.hierarchies[0], state);
  const sort: StoredHierarchy = { id: "sort", name: "Sort", gates: {}, gate_order: [], selected_pop_ids: [], active_population_id: null, ...emptyHierarchyTree(100) };
  sort.active_population_id = sort.root_population_id;
  state = coreReducer(state, { type: "addHierarchyFamily", template: sort });
  const copyOf = (id: string, owner: string, source: StoredHierarchy): StoredHierarchy => {
    const c = cloneHierarchyTree(source.populations, source.root_population_id!, source.gates, source.gate_order);
    return { id, name: `${owner} · ${source.name}`, owner_sample_id: owner, structure_locked: true, source_hierarchy_id: source.id,
      source_gate_ids: invert(c.gateIdMap), source_population_ids: invert(c.idMap),
      gates: c.gates, gate_order: c.gate_order, populations: c.populations, root_population_id: c.root_population_id,
      active_population_id: c.root_population_id, selected_pop_ids: [] };
  };
  return { state, main, sort, copyOf };
}

/** D1.fcs tailors a gate of "main" in its own copy; "main" is back in view afterwards. */
function withTailoring() {
  const base = fixture();
  const copy = base.copyOf("d1-main", "D1.fcs", base.main);
  let state = coreReducer(base.state, { type: "addHierarchyCopies", copies: [copy], activeHierarchyId: "d1-main", assignments: { "D1.fcs": "d1-main" } });
  state = coreReducer(state, { type: "editGate", gateId: copy.gate_order[0], vertices: [[5, 5], [50, 50]] });
  state = coreReducer(state, { type: "switchHierarchy", id: "main", silent: true });
  return { ...base, state, copy };
}

const ids = (s: CoreState) => s.hierarchies.map((h) => h.id);
const treeOf = (s: CoreState, id: string) => (id === s.active_hierarchy_id ? storeHierarchy(s.hierarchies.find((h) => h.id === id)!, s) : s.stored_hierarchies[id]);

describe("a tree added beside the current one", () => {
  it("is listed and stored, and neither the tree in view nor any file's gating changes", () => {
    const { state } = fixture();
    expect(ids(state)).toEqual(["main", "sort"]);
    expect(state.active_hierarchy_id).toBe("main");
    expect(currentHierarchyId(state)).toBe("main");
    expect(state.file_hierarchies).toEqual({});
    expect(state.stored_hierarchies.sort.root_population_id).toBeTruthy();
    const undone = coreReducer(state, { type: "undo" });
    expect(ids(undone)).toEqual(["main"]);
  });

  it("is refused under an id already listed, as a copy, or with a copy that follows nothing arriving with it", () => {
    const { state, main, sort, copyOf } = fixture();
    expect(coreReducer(state, { type: "addHierarchyFamily", template: sort })).toBe(state);
    expect(coreReducer(state, { type: "addHierarchyFamily", template: copyOf("x", "D1.fcs", main) })).toBe(state);
    const other: StoredHierarchy = { ...sort, id: "other", name: "Other" };
    expect(coreReducer(state, { type: "addHierarchyFamily", template: other, copies: [copyOf("x", "D1.fcs", main)] })).toBe(state);
  });
});

describe("making a tree current", () => {
  it("puts every file on it, first in the list and in view, as one undo entry", () => {
    const { state } = withTailoring();
    const next = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
    expect(currentHierarchyId(next)).toBe("sort");
    expect(next.active_hierarchy_id).toBe("sort");
    expect(next.hierarchies[0].id).toBe("sort");
    // No file has tailoring of "sort": none is assigned, which means the first tree.
    expect(next.file_hierarchies).toEqual({});
    expect(next.undo.length).toBe(state.undo.length + 1);
    const undone = coreReducer(next, { type: "undo" });
    expect(currentHierarchyId(undone)).toBe("main");
    expect(undone.file_hierarchies).toEqual({ "D1.fcs": "d1-main" });
    expect(ids(undone)).toEqual(ids(state));
  });

  it("keeps the tailoring of the tree it leaves, and gives it back when that tree is current again", () => {
    const { state, copy } = withTailoring();
    const tailored = state.stored_hierarchies["d1-main"].gates[copy.gate_order[0]];
    const away = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
    expect(ids(away)).toContain("d1-main");
    expect(away.stored_hierarchies["d1-main"].gates[copy.gate_order[0]]).toEqual(tailored);
    const back = coreReducer(away, { type: "makeCurrentHierarchy", id: "main" });
    expect(currentHierarchyId(back)).toBe("main");
    expect(back.hierarchies[0].id).toBe("main");
    expect(back.file_hierarchies).toEqual({ "D1.fcs": "d1-main" });
    expect(treeOf(back, "d1-main").gates[copy.gate_order[0]]).toEqual(tailored);
  });

  it("does not drop another tree's copy when a file is tailored under the current one", () => {
    const { state, sort, copyOf } = withTailoring();
    let next = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
    const own = copyOf("d1-sort", "D1.fcs", sort);
    next = coreReducer(next, { type: "addHierarchyCopies", copies: [own], activeHierarchyId: "d1-sort", assignments: { "D1.fcs": "d1-sort" } });
    expect(ids(next)).toEqual(expect.arrayContaining(["d1-main", "d1-sort"]));
    // Within one tree a copy its file has left still goes, as before.
    next = coreReducer(next, { type: "assignFileHierarchies", assignments: { "D1.fcs": "sort" } });
    expect(ids(next)).toContain("d1-main");
    expect(ids(next)).not.toContain("d1-sort");
  });

  it("keeps a tree's file copies while another is current, though groupsOf reads them as copies of removed files", () => {
    const { state, sort, copyOf } = withTailoring();
    let next = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
    next = coreReducer(next, { type: "addHierarchyCopies", copies: [copyOf("d1-sort", "D1.fcs", sort), copyOf("d2-sort", "D2.fcs", sort)],
      activeHierarchyId: "d1-sort", assignments: { "D1.fcs": "d1-sort", "D2.fcs": "d2-sort" } });
    // The engine's view: D1's copy of "main" belongs to no file gated now, so it is listed as an
    // orphan of "main". Nothing in the app offers to remove orphanCopies; the store must keep it.
    const files = [{ id: "D1.fcs", name: "D1.fcs" }, { id: "D2.fcs", name: "D2.fcs" }];
    const mainGroup = groupsOf(next.hierarchies, files, next.file_hierarchies).find((g) => g.template.id === "main")!;
    expect(mainGroup.orphanCopies.map((h) => h.id)).toEqual(["d1-main"]);
    // A file removed (bookkeeping, silent) and a file pointed back at the tree both drop orphans
    // within one tree; neither drops "main"'s copy.
    next = coreReducer(next, { type: "assignFileHierarchies", assignments: { "D2.fcs": null }, silent: true });
    next = coreReducer(next, { type: "assignFileHierarchies", assignments: { "D1.fcs": "sort" } });
    expect(ids(next)).toContain("d1-main");
    expect(ids(next)).not.toContain("d1-sort");
    const back = coreReducer(next, { type: "makeCurrentHierarchy", id: "main" });
    expect(back.file_hierarchies["D1.fcs"]).toBe("d1-main");
  });

  it("is nothing for a tree already current, a copy, or an id not listed", () => {
    const { state } = withTailoring();
    expect(coreReducer(state, { type: "makeCurrentHierarchy", id: "main" })).toBe(state);
    expect(coreReducer(state, { type: "makeCurrentHierarchy", id: "d1-main" })).toBe(state);
    expect(coreReducer(state, { type: "makeCurrentHierarchy", id: "nope" })).toBe(state);
  });

  it("gives each group its own tree under the new current tree, and its files follow that", () => {
    const { state } = fixture();
    let next = coreReducer(state, { type: "addGroup", id: "g1", name: "treated", fileIds: ["D2.fcs"] });
    const underMain = next.hierarchies.find((h) => h.owner_group_id === "g1")!;
    expect(next.file_hierarchies).toEqual({ "D2.fcs": underMain.id });
    next = coreReducer(next, { type: "makeCurrentHierarchy", id: "sort" });
    const underSort = next.hierarchies.find((h) => h.owner_group_id === "g1" && templateOf(h.id, next.hierarchies)?.id === "sort")!;
    expect(underSort).toBeTruthy();
    expect(underSort.id).not.toBe(underMain.id);
    expect(next.file_hierarchies).toEqual({ "D2.fcs": underSort.id });
    expect(next.file_groups).toEqual({ "D2.fcs": "g1" });
    // Back again: the group's tree under "main" was kept, and no second one is made.
    next = coreReducer(next, { type: "makeCurrentHierarchy", id: "main" });
    expect(next.file_hierarchies).toEqual({ "D2.fcs": underMain.id });
    expect(next.hierarchies.filter((h) => h.owner_group_id === "g1")).toHaveLength(2);
    // Deleting the group removes its tree under every tree.
    next = coreReducer(next, { type: "deleteGroup", id: "g1" });
    expect(next.hierarchies.filter((h) => h.owner_group_id === "g1")).toHaveLength(0);
    expect(next.groups).toEqual([]);
    expect(ids(next).sort()).toEqual(["main", "sort"]);
  });
});

describe("a file that changed group while a tree was parked", () => {
  it("does not follow the group it left when that tree is made current again", () => {
    const { state: base, copyOf } = fixture();
    let state = coreReducer(base, { type: "addGroup", id: "gA", name: "A", fileIds: ["D1.fcs"] });
    state = coreReducer(state, { type: "addGroup", id: "gB", name: "B", fileIds: ["D2.fcs"] });
    const gA = state.hierarchies.find((h) => h.owner_group_id === "gA")!.id;
    const gB = state.hierarchies.find((h) => h.owner_group_id === "gB")!.id;
    // D1.fcs tailors a gate of group A's tree under "main".
    const copy = copyOf("d1-main", "D1.fcs", state.stored_hierarchies[gA]);
    state = coreReducer(state, { type: "addHierarchyCopies", copies: [copy], activeHierarchyId: "d1-main", assignments: { "D1.fcs": "d1-main" } });
    state = coreReducer(state, { type: "editGate", gateId: copy.gate_order[0], vertices: [[5, 5], [50, 50]] });
    state = coreReducer(state, { type: "switchHierarchy", id: "main", silent: true });
    const tailored = treeOf(state, "d1-main").gates[copy.gate_order[0]];
    expect(state.hierarchies.find((h) => h.id === "d1-main")!.source_hierarchy_id).toBe(gA);
    // Under "sort", D1.fcs moves from group A to group B.
    state = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
    state = coreReducer(state, { type: "setFileGroup", fileIds: ["D1.fcs"], groupId: "gB" });
    expect(state.file_groups["D1.fcs"]).toBe("gB");
    // Back on "main": D1.fcs is gated through group B's tree, its tailoring kept.
    const next = coreReducer(state, { type: "makeCurrentHierarchy", id: "main" });
    expect(next.file_groups["D1.fcs"]).toBe("gB");
    const onD1 = next.hierarchies.find((h) => h.id === next.file_hierarchies["D1.fcs"])!;
    expect(onD1.id).toBe("d1-main");
    expect(onD1.source_hierarchy_id).toBe(gB);
    expect(treeOf(next, "d1-main").gates[copy.gate_order[0]]).toEqual(tailored);
    const groupB = treeOf(next, gB);
    for (const source of Object.values(onD1.source_gate_ids ?? {})) expect(groupB.gates[source]).toBeTruthy();
    // One undo entry brings back the state before.
    expect(coreReducer(next, { type: "undo" }).file_hierarchies).toEqual(state.file_hierarchies);
  });
});

describe("a duplicate of a tree", () => {
  it("brings each file's tailoring with it under fresh ids, following the duplicate", () => {
    const { state, copy } = withTailoring();
    const made = duplicateHierarchyFamily(state, "main", "Main copy")!;
    expect(made.template.name).toBe("Main copy");
    expect(made.template.source_hierarchy_id).toBeUndefined();
    expect(made.copies).toHaveLength(1);
    const dup = made.copies[0];
    expect(dup.owner_sample_id).toBe("D1.fcs");
    expect(dup.name).toBe("D1.fcs · Main copy");
    expect(dup.source_hierarchy_id).toBe(made.template.id);
    // Every gate of the copy follows a gate of the duplicate, and no id is shared with the original.
    for (const [own, source] of Object.entries(dup.source_gate_ids!)) {
      expect(dup.gates[own]).toBeTruthy();
      expect(made.template.gates[source]).toBeTruthy();
    }
    expect(Object.keys(dup.source_gate_ids!)).toHaveLength(copy.gate_order.length);
    const originalIds = new Set([...Object.keys(state.gates), ...Object.keys(state.stored_hierarchies["d1-main"].gates)]);
    expect([...Object.keys(made.template.gates), ...Object.keys(dup.gates)].filter((id) => originalIds.has(id))).toEqual([]);
    // The tailored gate keeps its coordinates.
    const tailored = state.stored_hierarchies["d1-main"].gates[copy.gate_order[0]] as { vertices: unknown };
    expect((dup.gates[dup.gate_order[0]] as { vertices: unknown }).vertices).toEqual(tailored.vertices);

    const added = coreReducer(state, { type: "addHierarchyFamily", template: made.template, copies: made.copies });
    expect(currentHierarchyId(added)).toBe("main");
    expect(added.file_hierarchies).toEqual(state.file_hierarchies);
    const current = coreReducer(added, { type: "makeCurrentHierarchy", id: made.template.id });
    expect(current.file_hierarchies).toEqual({ "D1.fcs": dup.id });
  });

  it("is made of a tree only", () => {
    const { state } = withTailoring();
    expect(duplicateHierarchyFamily(state, "d1-main", "x")).toBeNull();
    expect(duplicateHierarchyFamily(state, "nope", "x")).toBeNull();
  });
});

describe("deleting a tree", () => {
  it("takes its file copies with it and leaves the current tree as it is", () => {
    const { state } = withTailoring();
    const away = coreReducer(state, { type: "makeCurrentHierarchy", id: "sort" });
    const next = coreReducer(away, { type: "deleteHierarchyFamily", id: "main" });
    expect(ids(next)).toEqual(["sort"]);
    expect(Object.keys(next.stored_hierarchies)).toEqual([]);
    expect(currentHierarchyId(next)).toBe("sort");
    expect(next.undo.length).toBe(away.undo.length + 1);
    expect(ids(coreReducer(next, { type: "undo" }))).toEqual(ids(away));
  });

  it("makes another tree current first when the current one is deleted, in one undo entry", () => {
    const { state } = withTailoring();
    const next = coreReducer(state, { type: "deleteHierarchyFamily", id: "main" });
    expect(ids(next)).toEqual(["sort"]);
    expect(currentHierarchyId(next)).toBe("sort");
    expect(next.active_hierarchy_id).toBe("sort");
    expect(next.file_hierarchies).toEqual({});
    expect(next.undo.length).toBe(state.undo.length + 1);
    const undone = coreReducer(next, { type: "undo" });
    expect(currentHierarchyId(undone)).toBe("main");
    expect(undone.file_hierarchies).toEqual({ "D1.fcs": "d1-main" });
  });

  it("never deletes the last tree, nor a copy by this action", () => {
    const { state } = withTailoring();
    const one = coreReducer(state, { type: "deleteHierarchyFamily", id: "sort" });
    expect(ids(one)).toEqual(["main", "d1-main"]);
    expect(coreReducer(one, { type: "deleteHierarchyFamily", id: "main" })).toBe(one);
    expect(coreReducer(state, { type: "deleteHierarchyFamily", id: "d1-main" })).toBe(state);
  });
});

describe("the current tree of a workspace as it opens", () => {
  it("is the tree its active hierarchy belongs to, the first listed when that is not listed, and the default for none", () => {
    const { state, main, copy } = withTailoring();
    const opened = (active?: string) => openedHierarchyId({ hierarchies: state.hierarchies, active_hierarchy_id: active });
    expect(opened(copy.id)).toBe(main.id);
    expect(opened("sort")).toBe("sort");
    expect(opened("not listed")).toBe(state.hierarchies[0].id);
    expect(opened(undefined)).toBe(state.hierarchies[0].id);
    expect(openedHierarchyId({})).toBe(initialCoreState().active_hierarchy_id);
    const loaded = coreReducer(state, { type: "loadWorkspace", gates: state.gates, gate_order: state.gate_order, populations: state.populations,
      root_population_id: state.root_population_id, active_population_id: null, selected_gate_id: null,
      hierarchies: state.hierarchies, active_hierarchy_id: "sort", stored_hierarchies: Object.values(state.stored_hierarchies) });
    expect(currentHierarchyId(loaded)).toBe(opened("sort"));
  });
});
