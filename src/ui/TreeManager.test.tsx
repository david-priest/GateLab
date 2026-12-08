// @vitest-environment jsdom
// The tree manager: one row per tree with its populations, its tailored files and the current tree
// marked, and each action reaching the store as the action it names. Synthetic trees and files.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReducer, currentHierarchyId, initialCoreState, type Action, type CoreState } from "../store";
import { cloneHierarchyTree, emptyHierarchyTree, storeHierarchy, type StoredHierarchy } from "../engine/hierarchies";
import { TreeManager, treeRows } from "./TreeManager";

let root: Root;
let host: HTMLDivElement;
let uuid = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  uuid = 0;
});

const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));

/** Tree "Main" (Cells, CD4_positive), D1.fcs tailoring Cells in its own copy, and an empty tree "Sort" beside it. */
function fixture(withSort = true): CoreState {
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
  state = coreReducer(state, { type: "switchHierarchy", id: main.id, silent: true });
  if (withSort) {
    const sort: StoredHierarchy = { id: "sort", name: "Sort", gates: {}, gate_order: [], selected_pop_ids: [], active_population_id: null, ...emptyHierarchyTree(100) };
    sort.active_population_id = sort.root_population_id;
    state = coreReducer(state, { type: "addHierarchyFamily", template: sort });
  }
  return { ...state, undo: [], redo: [] };
}

interface Calls { actions: Action[]; exported: string[]; imported: number; closed: number }

function render(initial: CoreState, transferBlocked: string | null = null): { calls: Calls; state: () => CoreState } {
  const calls: Calls = { actions: [], exported: [], imported: 0, closed: 0 };
  let latest = initial;
  function Harness() {
    const [state, setState] = useState(initial);
    latest = state;
    const dispatch = (action: Action) => { calls.actions.push(action); setState((s) => coreReducer(s, action)); };
    return (
      <TreeManager state={state} dispatch={dispatch} fileIds={["D1.fcs", "D2.fcs"]} transferBlocked={transferBlocked}
        onExport={(id) => calls.exported.push(id)} onImport={() => { calls.imported++; }} onClose={() => { calls.closed++; }} />
    );
  }
  act(() => root.render(<Harness />));
  return { calls, state: () => latest };
}

const rows = () => [...host.querySelectorAll<HTMLElement>(".gl-tree-row")];
const row = (name: string) => rows().find((r) => r.querySelector(".gl-tree-row-name")!.textContent === name)!;
const btn = (cls: string) => host.querySelector<HTMLButtonElement>(`.${cls}`)!;
const modalButton = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => b.textContent === label)!;
function typeName(name: string) {
  const input = host.querySelector<HTMLInputElement>(".gl-modal-field input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the tree manager", () => {
  it("lists each tree with its populations and tailored files, and marks the current one", () => {
    const state = fixture();
    expect(treeRows(state, ["D1.fcs"])).toEqual([
      { id: state.hierarchies[0].id, name: "Main", populations: 2, tailoredFiles: 1, current: true },
      { id: "sort", name: "Sort", populations: 0, tailoredFiles: 0, current: false },
    ]);
    // A copy of a file not loaded is not counted.
    expect(treeRows(state, [])[0].tailoredFiles).toBe(0);
    render(state);
    expect(rows().map((r) => r.querySelector(".gl-tree-row-name")!.textContent)).toEqual(["Main", "Sort"]);
    expect(row("Main").className).toContain("is-current");
    expect(row("Main").textContent).toContain("2 populations");
    expect(row("Main").textContent).toContain("1 files tailored");
    expect(row("Main").querySelector(".gl-tree-row-current")!.textContent).toBe("current");
    expect(row("Sort").className).not.toContain("is-current");
    expect(row("Sort").querySelector(".gl-tree-row-current")!.textContent).toBe("");
    // The current tree starts selected, and cannot be made current again.
    expect(row("Main").getAttribute("aria-selected")).toBe("true");
    expect(btn("gl-tree-make-current").disabled).toBe(true);
  });

  it("makes the selected tree current, in one store action", () => {
    const { calls, state } = render(fixture());
    act(() => row("Sort").click());
    expect(btn("gl-tree-make-current").disabled).toBe(false);
    act(() => btn("gl-tree-make-current").click());
    expect(calls.actions).toEqual([{ type: "makeCurrentHierarchy", id: "sort" }]);
    expect(currentHierarchyId(state())).toBe("sort");
    expect(state().undo).toHaveLength(1);
    expect(row("Sort").className).toContain("is-current");
    // Main keeps D1's tailoring while it is not current.
    expect(row("Main").textContent).toContain("1 files tailored");
  });

  it("adds a new empty tree beside the current one, which stays current", () => {
    const { calls, state } = render(fixture());
    act(() => btn("gl-tree-new").click());
    expect(host.querySelector<HTMLInputElement>(".gl-modal-field input")!.value).toBe("Tree");
    typeName("treated");
    act(() => modalButton("Create").click());
    expect(calls.actions.map((a) => a.type)).toEqual(["addHierarchyFamily"]);
    const added = (calls.actions[0] as Extract<Action, { type: "addHierarchyFamily" }>).template;
    expect(added.name).toBe("treated");
    expect(Object.keys(added.populations)).toEqual([added.root_population_id]);
    expect(added.gates).toEqual({});
    expect(currentHierarchyId(state())).toBe(state().hierarchies[0].id);
    expect(row("treated").getAttribute("aria-selected")).toBe("true");
    expect(row("treated").className).not.toContain("is-current");
  });

  it("duplicates the selected tree with each file's tailoring, not current", () => {
    const { calls, state } = render(fixture());
    act(() => btn("gl-tree-duplicate").click());
    expect(host.querySelector<HTMLInputElement>(".gl-modal-field input")!.value).toBe("Main copy");
    act(() => modalButton("Create").click());
    expect(calls.actions).toHaveLength(1);
    const action = calls.actions[0] as Extract<Action, { type: "addHierarchyFamily" }>;
    expect(action.type).toBe("addHierarchyFamily");
    expect(action.template.name).toBe("Main copy");
    expect(action.copies!.map((c) => c.owner_sample_id)).toEqual(["D1.fcs"]);
    expect(row("Main copy").textContent).toContain("1 files tailored");
    expect(row("Main copy").textContent).toContain("2 populations");
    expect(currentHierarchyId(state())).not.toBe(action.template.id);
  });

  it("renames the selected tree", () => {
    const { calls } = render(fixture());
    act(() => row("Sort").click());
    act(() => btn("gl-tree-rename").click());
    expect(host.querySelector<HTMLInputElement>(".gl-modal-field input")!.value).toBe("Sort");
    typeName("control");
    act(() => modalButton("Rename").click());
    expect(calls.actions).toEqual([{ type: "renameHierarchy", id: "sort", name: "control" }]);
    expect(row("control")).toBeTruthy();
  });

  it("deletes a tree after a confirmation that names it and its tailoring, and never the last one", () => {
    const { calls, state } = render(fixture());
    act(() => btn("gl-tree-delete").click());
    expect(host.textContent).toContain("Delete the tree \"Main\"? Its populations and gates go with it, and so does every file's tailoring of it.");
    act(() => modalButton("Delete").click());
    expect(calls.actions).toEqual([{ type: "deleteHierarchyFamily", id: fixture().hierarchies[0].id }]);
    // The current tree went: Sort is current, and D1's copy of Main went with it.
    expect(rows().map((r) => r.querySelector(".gl-tree-row-name")!.textContent)).toEqual(["Sort"]);
    expect(row("Sort").className).toContain("is-current");
    expect(state().hierarchies.some((h) => h.owner_sample_id === "D1.fcs")).toBe(false);
    // One tree left: Delete is refused, and says why.
    expect(btn("gl-tree-delete").disabled).toBe(true);
    expect(btn("gl-tree-delete").title).toBe("A workspace keeps at least one tree, so the last one cannot be deleted.");
  });

  it("refuses Delete with only one tree from the start", () => {
    render(fixture(false));
    expect(rows()).toHaveLength(1);
    expect(btn("gl-tree-delete").disabled).toBe(true);
  });

  it("hands Export the selected tree, Import and Close to the app, and holds both transfers without a file", () => {
    const { calls } = render(fixture());
    act(() => row("Sort").click());
    act(() => btn("gl-tree-export").click());
    expect(calls.exported).toEqual(["sort"]);
    act(() => btn("gl-tree-import").click());
    expect(calls.imported).toBe(1);
    act(() => btn("gl-tree-close").click());
    expect(calls.closed).toBe(1);
    expect(calls.actions).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    render(fixture(), "Load a file first.");
    expect(btn("gl-tree-export").disabled).toBe(true);
    expect(btn("gl-tree-import").disabled).toBe(true);
    expect(btn("gl-tree-import").title).toBe("Load a file first.");
  });
});
