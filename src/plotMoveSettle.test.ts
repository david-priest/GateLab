import { describe, expect, it } from "vitest";
import { coreReducer, initialCoreState, type CoreState } from "./store";
import { movesGatesOnly } from "./plotMoveSettle";

function withGate(): CoreState {
  const state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 10 });
  return coreReducer(state, {
    type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "CD4_positive",
    vertices: [[0, 0], [5, 0], [5, 5], [0, 5]], name: "CD4_positive", createPop: { name: "CD4_positive", parentId: state.root_population_id! },
  });
}

describe("movesGatesOnly", () => {
  it("is true for a gate moved, and for the same state", () => {
    const before = withGate();
    const moved = coreReducer(before, { type: "editGate", gateId: "CD4_positive", vertices: [[1, 1], [6, 1], [6, 6], [1, 6]] });
    expect(moved.gate_version).toBeGreaterThan(before.gate_version);
    expect(movesGatesOnly(before, moved)).toBe(true);
    expect(movesGatesOnly(before, before)).toBe(true);
  });

  it("is false once a gate or population is added or deleted", () => {
    const before = withGate();
    const added = coreReducer(before, {
      type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "treated",
      vertices: [[0, 0], [2, 0], [2, 2]], name: "treated",
    });
    expect(movesGatesOnly(before, added)).toBe(false);
    expect(movesGatesOnly(before, coreReducer(before, { type: "deleteGates", gateIds: ["CD4_positive"] }))).toBe(false);
    expect(movesGatesOnly(before, coreReducer(before, { type: "loadSample", nEvents: 10 }))).toBe(false);
  });
});
