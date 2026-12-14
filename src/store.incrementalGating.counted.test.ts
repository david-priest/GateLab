// Regating after a gate move takes the populations that do not depend on the moved gate from the
// last gating: gates drawn and counted, every mask and count the same as a full regate.
import { describe, expect, it } from "vitest";
import { coreReducer, initialCoreState, recomputeGating, type CoreState } from "./store";
import { applyGatingStrategy, computeGateMasks } from "./engine/populations";
import { Sample } from "./engine/sample";
import type { FcsFile } from "./engine/fcs";
import type { PopulationMap } from "./engine/models";

// 400 events on a 20 x 20 grid at half-integer positions: no event on an integer-cornered edge.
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
type Box = [number, number, number, number];
const square = ([x0, x1, y0, y1]: Box): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const inBox = (b: Box, c: number, r: number) => c + 0.5 > b[0] && c + 0.5 < b[1] && r + 0.5 > b[2] && r + 0.5 < b[3];
/** Grid events inside every box. */
const counted = (...boxes: Box[]) => {
  let n = 0;
  for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++) if (boxes.every((b) => inBox(b, c, r))) n++;
  return n;
};

describe("regating after a gate move", () => {
  it("takes the populations that do not use the moved gate from the last gating, with the same masks and counts", () => {
    const sample = gridSample();
    const boxes: Record<string, Box> = { QC: [1, 19, 1, 19], CD4_positive: [2, 10, 0, 20], treated: [0, 20, 4, 12], control: [9, 18, 0, 20] };
    let state: CoreState = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 400 });
    const root = state.root_population_id!;
    const add = (gateId: string, parentId?: string) => {
      state = coreReducer(state, {
        type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId, vertices: square(boxes[gateId]), name: gateId,
        ...(parentId ? { createPop: { name: gateId, parentId } } : {}),
      });
    };
    add("QC", root);
    const qc = state.active_population_id!;
    add("CD4_positive", qc);
    const cd4 = state.active_population_id!;
    add("treated", cd4);
    const cd4Treated = state.active_population_id!;
    add("control", qc);
    const ctrl = state.active_population_id!;
    // CD4_positive outside treated (a reference that excludes), and a quadrant on control.
    state = coreReducer(state, { type: "addPopulation", name: "untreated", parentId: cd4, gateRefs: [{ gate_id: "treated", include: false }] });
    const untreated = Object.values(state.populations).find((p) => p.name === "untreated")!.population_id;
    state = coreReducer(state, { type: "addQuadrant", xChannel: "FSC-A", yChannel: "SSC-A", center: [12, 10], prefix: "D1", parentId: ctrl });
    const quadrant = state.gate_order.at(-1)!;
    const quadrantPops = state.populations[ctrl].children;
    expect(quadrantPops).toHaveLength(4);

    const check = (state: CoreState) => {
      const gating = recomputeGating(sample, state);
      expect(gating.stats.event_count[qc]).toBe(counted(boxes.QC));
      expect(gating.stats.event_count[cd4]).toBe(counted(boxes.QC, boxes.CD4_positive));
      expect(gating.stats.event_count[cd4Treated]).toBe(counted(boxes.QC, boxes.CD4_positive, boxes.treated));
      expect(gating.stats.event_count[ctrl]).toBe(counted(boxes.QC, boxes.control));
      expect(gating.stats.event_count[untreated]).toBe(counted(boxes.QC, boxes.CD4_positive) - counted(boxes.QC, boxes.CD4_positive, boxes.treated));
      expect(quadrantPops.reduce((sum, pid) => sum + (gating.stats.event_count[pid] ?? 0), 0)).toBe(counted(boxes.QC, boxes.control));
      // A full regate, from nothing: the same bytes and the same counts and percentages.
      const pops = structuredClone(state.populations) as PopulationMap;
      const full = applyGatingStrategy(state.gates, pops, root, sample.gateAssayData(), computeGateMasks(state.gates, sample.gateAssayData()));
      for (const pid of Object.keys(state.populations)) expect(gating.masks[pid]).toEqual(full.masks[pid]);
      for (const pid of Object.keys(state.populations)) {
        expect(gating.populations[pid].event_count).toBe(full.populations[pid].event_count);
        expect(gating.populations[pid].percent_of_parent).toBe(full.populations[pid].percent_of_parent);
      }
      return gating;
    };

    let before = check(state);
    // Move treated (used only by CD4_positive > treated): everything else taken as it was.
    for (const y0 of [5, 2, 9]) {
      boxes.treated = [0, 20, y0, y0 + 8];
      state = coreReducer(state, { type: "editGate", gateId: "treated", vertices: square(boxes.treated) });
      const after = check(state);
      expect(after.masks[cd4]).toBe(before.masks[cd4]);
      expect(after.masks[ctrl]).toBe(before.masks[ctrl]);
      expect(after.masks[qc]).toBe(before.masks[qc]);
      expect(after.masks[cd4Treated]).not.toBe(before.masks[cd4Treated]);
      expect(after.masks[untreated]).not.toBe(before.masks[untreated]);
      for (const pid of quadrantPops) expect(after.masks[pid]).toBe(before.masks[pid]);
      before = after;
    }
    // Move the quadrant's centre: its four populations are regated, nothing else.
    state = coreReducer(state, { type: "moveQuadrantCenter", gateId: quadrant, center: [14, 7] });
    const moved = check(state);
    for (const pid of quadrantPops) expect(moved.masks[pid]).not.toBe(before.masks[pid]);
    for (const pid of [qc, cd4, cd4Treated, untreated, ctrl]) expect(moved.masks[pid]).toBe(before.masks[pid]);
    before = moved;
    // Move CD4_positive: it and its child are regated, control is taken as it was.
    boxes.CD4_positive = [4, 13, 0, 20];
    state = coreReducer(state, { type: "editGate", gateId: "CD4_positive", vertices: square(boxes.CD4_positive) });
    let after = check(state);
    expect(after.masks[ctrl]).toBe(before.masks[ctrl]);
    for (const pid of quadrantPops) expect(after.masks[pid]).toBe(before.masks[pid]);
    expect(after.masks[cd4]).not.toBe(before.masks[cd4]);
    before = after;
    // Move QC, at the top: every population below is regated.
    boxes.QC = [2, 18, 0, 17];
    state = coreReducer(state, { type: "editGate", gateId: "QC", vertices: square(boxes.QC) });
    after = check(state);
    for (const pid of [qc, cd4, cd4Treated, untreated, ctrl, ...quadrantPops]) expect(after.masks[pid]).not.toBe(before.masks[pid]);
  });
});
