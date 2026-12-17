// Which gating applies to a file, and where an edit of a gate on it goes (gatingFor.ts). Synthetic
// files f1 and f2 on a 20 x 20 grid of events; nothing here is a real experiment.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { coreReducer, initialCoreState, recomputeGating, recomputeOwnTreeGating, type Action, type CoreState, type GateEditAction } from "../store";
import { cloneHierarchyTree, storeHierarchy, type StoredHierarchy } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import {
  fileTreeIdOf,
  gatingFor,
  isGateEditAction,
  ownTreeIdOf,
  pendingTargetOf,
  populationInFileTree,
  routeGateEdit,
  scopeKey,
  type GateEditContext,
  type PlainDispatch,
} from "./gatingFor";

// 400 events at half-integer positions: no event on an integer-cornered edge.
function gridSample(): Sample {
  const n = 400;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = (i % 20) + 0.5;
    y[i] = Math.floor(i / 20) + 0.5;
  }
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [x, y],
  };
  return new Sample(fcs);
}

/** The tree with Cells (x 0-10) and, beneath it, Low (y 0-10); f1 on its own copy c1, f2 on the tree. */
function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 400 });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "Cells", space: "raw",
    xChannel: "FSC-A", yChannel: "SSC-A", vertices: [[0, 0], [10, 20]], createPop: { name: "Cells", parentId: state.active_population_id! } });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "Low", space: "raw",
    xChannel: "FSC-A", yChannel: "SSC-A", vertices: [[0, 0], [20, 10]], createPop: { name: "Low", parentId: state.active_population_id! } });
  const template = storeHierarchy(state.hierarchies[0], state);
  const c = cloneHierarchyTree(template.populations, template.root_population_id!, template.gates, template.gate_order);
  const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));
  const copy: StoredHierarchy = { id: "c1", name: "f1 · Main", owner_sample_id: "f1", structure_locked: true, source_hierarchy_id: "main",
    source_gate_ids: invert(c.gateIdMap), source_population_ids: invert(c.idMap),
    gates: c.gates, gate_order: c.gate_order, populations: c.populations, root_population_id: c.root_population_id,
    active_population_id: c.root_population_id, selected_pop_ids: [] };
  state = coreReducer(state, { type: "addHierarchyCopies", copies: [copy], activeHierarchyId: "main", assignments: { f1: "c1", f2: "main" } });
  const [cells, low] = state.gate_order;
  const popOf = (name: string) => Object.values(state.populations).find((p) => p.name === name)!.population_id;
  return { state, cells, low, copyCells: copy.gate_order[0], copyLow: copy.gate_order[1], cellsPop: popOf("Cells"), lowPop: popOf("Low") };
}

/** f1 tailors Cells to x 0-5. */
function tailored() {
  const f = fixture();
  let state = coreReducer(f.state, { type: "setGateTailored", fileId: "f1", gateId: f.cells, on: true });
  state = coreReducer(state, { type: "editGateIn", hierarchyId: "c1", edit: { type: "editGate", gateId: f.copyCells, vertices: [[0, 0], [5, 20]] } });
  return { ...f, state };
}

const context = (fileId: string | null, pendingScopes: GateEditContext["pendingScopes"] = {}): GateEditContext => ({ fileId, pendingScopes });
const vertices = (state: CoreState, treeId: string, gateId: string) =>
  (treeId === state.active_hierarchy_id ? state.gates[gateId] : state.stored_hierarchies[treeId].gates[gateId]) as unknown as { vertices: number[][] };

describe("which gating applies to a file", () => {
  it("is the live tree's for a file on the tree, and the file's own copy for a file gated under one", () => {
    const { state } = tailored();
    expect(ownTreeIdOf(fileTreeIdOf(state, "f2"), state.active_hierarchy_id, state.hierarchies, state.stored_hierarchies)).toBeNull();
    expect(ownTreeIdOf(fileTreeIdOf(state, "f1"), state.active_hierarchy_id, state.hierarchies, state.stored_hierarchies)).toBe("c1");
    expect(ownTreeIdOf(undefined, state.active_hierarchy_id, state.hierarchies, state.stored_hierarchies)).toBeNull();
    // A tree with no gating is not one a file is counted under.
    expect(ownTreeIdOf("c1", state.active_hierarchy_id, state.hierarchies, { c1: { root_population_id: null } })).toBeNull();
  });

  it("counts a tailored file under its own gates, keyed by the live tree's populations (STRAT-1)", () => {
    const { state, cellsPop, lowPop } = tailored();
    const sample = gridSample();
    const live = recomputeGating(sample, state);
    const own = recomputeOwnTreeGating(sample, state.stored_hierarchies.c1);
    const ownCells = populationInFileTree(state, "c1", cellsPop)!;
    expect(ownCells).not.toBe(cellsPop);
    expect(live.stats.event_count[cellsPop]).toBe(200);
    expect(own.stats.event_count[ownCells]).toBe(100);

    const f1 = gatingFor(sample, state, "f1");
    expect(f1.ownTree?.id).toBe("c1");
    expect(f1.gating.stats.event_count[cellsPop]).toBe(100);
    expect(f1.gating.stats.event_count[lowPop]).toBe(50);

    const f2 = gatingFor(sample, state, "f2");
    expect(f2.ownTree).toBeNull();
    expect(f2.gating.stats.event_count[cellsPop]).toBe(200);
    expect(f2.gating.stats.event_count[lowPop]).toBe(100);
  });
});

describe("where an edit of a gate goes", () => {
  it("goes to the live tree for a gate the viewed file follows", () => {
    const { state, low } = tailored();
    const edit: GateEditAction = { type: "editGate", gateId: low, vertices: [[0, 0], [20, 8]] };
    for (const fileId of ["f1", "f2", null]) {
      const routed = routeGateEdit(state, edit, context(fileId));
      expect(routed.action).toEqual(edit);
      expect(routed.usedPendingKeys).toEqual([]);
    }
  });

  it("goes to the file's own version for a gate the file tailors, and leaves the tree's gate alone", () => {
    const { state, cells, copyCells } = tailored();
    const routed = routeGateEdit(state, { type: "editGate", gateId: cells, vertices: [[0, 0], [4, 20]] }, context("f1"));
    expect(routed.action).toEqual({ type: "editGateIn", hierarchyId: "c1", edit: { type: "editGate", gateId: copyCells, vertices: [[0, 0], [4, 20]] } });
    const next = coreReducer(state, routed.action);
    expect(vertices(next, "main", cells).vertices).toEqual(vertices(state, "main", cells).vertices);
    expect(vertices(next, "c1", copyCells).vertices).toEqual([[0, 0], [4, 20]]);
  });

  it("in a pool, goes to the clicked file's version: f1's copy for f1, the tree for f2", () => {
    const { state, cells } = tailored();
    const edit: GateEditAction = { type: "editGate", gateId: cells, vertices: [[0, 0], [6, 20]] };
    expect(routeGateEdit(state, edit, context("f1")).action).toMatchObject({ type: "editGateIn", hierarchyId: "c1" });
    expect(routeGateEdit(state, edit, context("f2")).action).toEqual(edit);
  });

  it("sends every kind of gate edit on a tailored gate to the file's version, a spider arm included (REND-3)", () => {
    const { state, cells, copyCells } = tailored();
    const edits: GateEditAction[] = [
      { type: "setQuadrantArm", gateId: cells, arm: "up", end: [1, 1] },
      { type: "growSpiderBox", gateId: cells, box: [0, 0, 1, 1] },
      { type: "moveQuadrantCenter", gateId: cells, center: [1, 1] },
    ];
    for (const edit of edits) {
      expect(routeGateEdit(state, edit, context("f1")).action).toEqual({ type: "editGateIn", hierarchyId: "c1", edit: { ...edit, gateId: copyCells } });
    }
  });

  it("splits one move of several gates by the tree each version is in", () => {
    const { state, cells, low, copyCells } = tailored();
    const routed = routeGateEdit(state, { type: "editGates", edits: [
      { gateId: cells, vertices: [[0, 0], [4, 20]] },
      { gateId: low, vertices: [[0, 0], [20, 9]] },
    ] }, context("f1"));
    expect(routed.action).toEqual({ type: "editGatesIn", groups: [
      { hierarchyId: "c1", edits: [{ gateId: copyCells, vertices: [[0, 0], [4, 20]] }] },
      { hierarchyId: "main", edits: [{ gateId: low, vertices: [[0, 0], [20, 9]] }] },
    ] });
  });

  it("uses a pending file scope once: the first drag goes to the file's copy and reports the scope used", () => {
    const { state, low, copyLow } = tailored();
    const key = scopeKey(state, "f1", low);
    const pending = context("f1", { [key]: "file" });
    expect(pendingTargetOf(state, pending, low)).toEqual({ hierarchyId: "c1", gateId: copyLow });
    const routed = routeGateEdit(state, { type: "editGate", gateId: low, vertices: [[0, 0], [20, 7]] }, pending);
    expect(routed.action).toEqual({ type: "editGateIn", hierarchyId: "c1", edit: { type: "editGate", gateId: copyLow, vertices: [[0, 0], [20, 7]] } });
    expect(routed.usedPendingKeys).toEqual([key]);
    // A pending scope on f1 does not move f2's edits.
    expect(routeGateEdit(state, { type: "editGate", gateId: low, vertices: [[0, 0], [20, 7]] }, { ...pending, fileId: "f2" }).action)
      .toMatchObject({ type: "editGate", gateId: low });
  });

  it("reads the drawn gates the caller passes for the state routed, and computes them when none are passed", () => {
    const { state, cells } = tailored();
    const edit: GateEditAction = { type: "editGate", gateId: cells, vertices: [[0, 0], [3, 20]] };
    const computed = routeGateEdit(state, edit, context("f1"));
    const passed = routeGateEdit(state, edit, { ...context("f1"), drawn: new Map() });
    expect(computed.action).toMatchObject({ type: "editGateIn" });
    // With no drawn version passed, nothing is tailored as far as the router can see.
    expect(passed.action).toEqual(edit);
  });
});

describe("the gate-edit action types", () => {
  it("are recognised as gate edits, and other actions are not", () => {
    const edits: Action["type"][] = ["editGate", "editGates", "moveEllipse", "reshapeEllipse", "moveQuadrantCenter",
      "setQuadrantCurl", "setQuadrantArm", "growSpiderBox", "revertGateToGroup", "applyGateToGroup"];
    for (const type of edits) expect(isGateEditAction({ type } as Action)).toBe(true);
    for (const type of ["editGateIn", "editGatesIn", "addGate", "renameGate", "setGateTailored"] as const) {
      expect(isGateEditAction({ type } as Action)).toBe(false);
    }
  });

  it("do not compile on the plain dispatch", () => {
    const sent: Action[] = [];
    const dispatch: PlainDispatch = (action) => { sent.push(action); };
    dispatch({ type: "renameGate", gateId: "g1", name: "Cells" });
    // @ts-expect-error A gate edit is routed (routeGateEdit), not sent on the plain dispatch.
    dispatch({ type: "editGate", gateId: "g1", vertices: [[0, 0], [1, 1]] });
    // @ts-expect-error As above, for a spider arm (REND-3).
    dispatch({ type: "setQuadrantArm", gateId: "g1", arm: "up", end: [1, 1] });
    expect(sent).toHaveLength(3);
  });

  it("reach App's reducer only through the routed dispatch and the agent's prepared path", () => {
    // App.tsx hands out `dispatch` typed PlainDispatch. The reducer's own dispatch is named
    // dispatchToReducer and used in exactly these places; a new use is a new way round the routing.
    const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    const uses = app.split("\n").filter((line) => /\bdispatchToReducer\b/.test(line)).map((line) => line.trim());
    expect(uses).toEqual([
      "const [state, dispatchToReducer] = useReducer(coreReducer, undefined, initialCoreState);",
      "const dispatch: PlainDispatch = dispatchToReducer;",
      "const dispatchRouted = (action: RoutedAction) => dispatchToReducer(action);",
      "dispatch: dispatchToReducer,",
    ]);
  });
});
