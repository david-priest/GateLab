// Gate counts after moves: counting again only the gates whose masks changed gives the counts a
// full count gives, gate drawn and counted, whichever population they are counted within.
import { describe, expect, it } from "vitest";
import { coreReducer, derivePopulationView, initialCoreState, recomputeGating, type CoreState } from "./store";
import { computeGateCounts } from "./engine/populations";
import { Sample } from "./engine/sample";
import type { FcsFile } from "./engine/fcs";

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
const square = (x0: number, x1: number, y0: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** Grid events inside [x0, x1] x [y0, y1], within those inside `within` (or all). */
function inside(box: number[], within?: number[]): number {
  let n = 0;
  for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++) {
    const [x, y] = [c + 0.5, r + 0.5];
    const inBox = (b: number[]) => x > b[0] && x < b[1] && y > b[2] && y < b[3];
    if (inBox(box) && (!within || inBox(within))) n++;
  }
  return n;
}

describe("gate counts after gate moves", () => {
  it("count each gate as a full count does, as gates move and the active population changes", () => {
    const sample = gridSample();
    let state: CoreState = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 400 });
    const root = state.root_population_id!;
    let boxA = [0, 8, 0, 20];
    const boxB = [5, 15, 0, 10];
    state = coreReducer(state, { type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "CD4_positive", vertices: square(0, 8, 0, 20), name: "CD4_positive", createPop: { name: "CD4_positive", parentId: root } });
    const cd4 = state.active_population_id!;
    state = coreReducer(state, { type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "treated", vertices: square(5, 15, 0, 10), name: "treated" });
    state = coreReducer(state, { type: "setActivePopulation", popId: root });
    const check = (within?: number[]) => {
      const gating = recomputeGating(sample, state);
      const view = derivePopulationView(sample, state, gating);
      expect(view.gateCounts["CD4_positive"].event_count).toBe(inside(boxA, within));
      expect(view.gateCounts["treated"].event_count).toBe(inside(boxB, within));
      // And exactly what counting every gate afresh gives, percentages included.
      expect(view.gateCounts).toEqual(computeGateCounts(state.gates, view.activeMask, sample.gateAssayData()));
    };
    check();
    for (const a of [1, 3, 7, 12]) {
      boxA = [a, a + 8, 0, 20];
      state = coreReducer(state, { type: "editGate", gateId: "CD4_positive", vertices: square(a, a + 8, 0, 20) });
      check();
    }
    // Counted within CD4_positive: its events moved with it.
    state = coreReducer(state, { type: "setActivePopulation", popId: cd4 });
    check(boxA);
    boxA = [2, 10, 0, 20];
    state = coreReducer(state, { type: "editGate", gateId: "CD4_positive", vertices: square(2, 10, 0, 20) });
    check(boxA);
    state = coreReducer(state, { type: "setActivePopulation", popId: root });
    check();
  });
});
