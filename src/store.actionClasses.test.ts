// store.actionClasses.test.ts — the class each reducer action is given in ACTION_PROPAGATION
// (store.ts) is the class it had when two hand-written sets held it (master ebdfaad5, store.ts:566
// and :580, copied below verbatim): in LOCKED_STRUCTURE_ACTIONS, "structure"; in
// PROPAGATED_ACTIONS only, "geometry"; in neither, "local". The record compiles only with every
// Action type in it, and the reducer's default only with every type handled.

import { describe, expect, it } from "vitest";
import { ACTION_PROPAGATION } from "./store";

const LOCKED_STRUCTURE_ACTIONS_BEFORE = [
  "addGate", "addEllipse", "addQuadrant", "addPopulation",
  "renameGate", "renamePopulation", "renamePopulations", "setPopulationColor", "setPopulationGateRefs",
  "movePopulation", "movePopulations", "copyPopulations", "editPopulation",
  "deletePopulations", "bulkRenamePopulations", "bulkEditPopulations",
  "moveSelectedPopulations", "duplicateSelectedPopulations", "deleteGates",
  "importGating",
];

const PROPAGATED_ACTIONS_BEFORE = [
  ...LOCKED_STRUCTURE_ACTIONS_BEFORE,
  "editGate", "editGates", "moveEllipse", "reshapeEllipse", "moveQuadrantCenter", "setQuadrantCurl",
  "setQuadrantArm", "growSpiderBox", "sortGatesAlpha", "sortPopulationsAlpha",
];

const before = (type: string) =>
  LOCKED_STRUCTURE_ACTIONS_BEFORE.includes(type) ? "structure" : PROPAGATED_ACTIONS_BEFORE.includes(type) ? "geometry" : "local";

describe("reducer action classes", () => {
  it("gives every action the class it had in the two hand-written sets", () => {
    const types = Object.keys(ACTION_PROPAGATION);
    expect(types.length).toBe(76);
    expect(Object.fromEntries(types.map((type) => [type, ACTION_PROPAGATION[type as keyof typeof ACTION_PROPAGATION]])))
      .toEqual(Object.fromEntries(types.map((type) => [type, before(type)])));
    // And every type the sets named is still an action.
    expect(PROPAGATED_ACTIONS_BEFORE.filter((type) => !types.includes(type))).toEqual([]);
  });

  it("lists each class", () => {
    const of = (c: string) => Object.entries(ACTION_PROPAGATION).filter(([, v]) => v === c).map(([k]) => k).sort();
    expect(of("structure")).toEqual([...LOCKED_STRUCTURE_ACTIONS_BEFORE].sort());
    expect(of("geometry")).toEqual(PROPAGATED_ACTIONS_BEFORE.filter((t) => !LOCKED_STRUCTURE_ACTIONS_BEFORE.includes(t)).sort());
    expect(of("local")).toHaveLength(76 - PROPAGATED_ACTIONS_BEFORE.length);
  });
});
