// @vitest-environment node
// A gate dragged 20 times: every superseded gating result gives up its population masks (they
// were kept by old App renders' closures, 1.5-1.8 GB per 20 drags on a 3.2M-event file), counts
// stay exact, and a superseded result read again gives back the same bytes.
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReducer, derivePopulationView, initialCoreState, recomputeGating, type CoreState, type GatingDerived } from "./store";
import { Sample } from "./engine/sample";
import type { FcsFile } from "./engine/fcs";
import { SUPERSEDED_MASKS_GRACE_MS, holdsMasks } from "./gatingMaskRetention";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

// 400 events on a 20 x 20 grid at half-integer positions, so a gate with integer corners never
// has an event on its edge.
function gridSample(): Sample {
  const n = 400;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = (i % 20) + 0.5;
    y[i] = Math.floor(i / 20) + 0.5;
  }
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: n,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [x, y],
  };
  return new Sample(fcs);
}

const square = (x0: number, x1: number, y0: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** CD4_positive (moved gate, x in [a, a + 8], every row) > treated (also x in [5, 15], rows 0-9). */
function drawTree(sample: Sample): CoreState {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: sample.fcs.nEvents });
  const root = state.root_population_id!;
  state = coreReducer(state, {
    type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "moved",
    vertices: square(0, 8, 0, 20), name: "CD4_positive", createPop: { name: "CD4_positive", parentId: root },
  });
  const parent = state.active_population_id!;
  state = coreReducer(state, {
    type: "addGate", gateType: "polygon", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "fixed",
    vertices: square(5, 15, 0, 10), name: "treated", createPop: { name: "treated", parentId: parent },
  });
  return state;
}

const popId = (state: CoreState, name: string) => Object.values(state.populations).find((p) => p.name === name)!.population_id;

describe("gating results superseded by gate moves", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("give up their masks once unread, keep exact counts, and rebuild the same bytes", async () => {
    const sample = gridSample();
    let state = drawTree(sample);
    const cd4 = popId(state, "CD4_positive");
    const treated = popId(state, "treated");
    // Every result is kept, as closures of old App renders keep them.
    const kept: GatingDerived[] = [recomputeGating(sample, state)];
    const views = [derivePopulationView(sample, state, kept[0])];
    const before: Uint8Array[] = [];
    const released: WeakRef<Uint8Array>[] = [];
    for (let k = 1; k <= 20; k++) {
      const a = k % 12;
      state = coreReducer(state, { type: "editGate", gateId: "moved", vertices: square(a, a + 8, 0, 20) });
      const gating = recomputeGating(sample, state);
      const view = derivePopulationView(sample, state, gating);
      // Counted independently: columns c with a < c + 0.5 < a + 8, times 20 rows; within treated,
      // columns also inside 5 < c + 0.5 < 15, times 10 rows.
      const inTreated = Math.max(0, Math.min(a + 8, 15) - Math.max(a, 5)) * 10;
      expect(gating.stats.event_count[cd4]).toBe(8 * 20);
      expect(gating.stats.event_count[treated]).toBe(inTreated);
      // treated is the active population: the moved gate counted within it.
      expect(view.gateCounts.moved.event_count).toBe(inTreated);
      kept.push(gating);
      views.push(view);
    }
    for (const result of kept.slice(0, -1)) {
      // CD4_positive's mask: treated's is also the view's active mask, which the view holds.
      before.push(Uint8Array.from(result.masks[cd4]));
      released.push(new WeakRef(result.masks[cd4]));
    }

    vi.advanceTimersByTime(SUPERSEDED_MASKS_GRACE_MS + 1);

    expect(kept.slice(0, -1).map(holdsMasks)).toEqual(new Array(20).fill(false));
    expect(holdsMasks(kept[20])).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    gc();
    expect(released.filter((ref) => ref.deref() !== undefined)).toHaveLength(0);

    // Read again: the same bytes, and the view built on it reads them too.
    for (const [i, result] of kept.slice(0, -1).entries()) {
      expect(result.masks[cd4]).toEqual(before[i]);
      expect(views[i].masks[cd4]).toBe(result.masks[cd4]);
    }
    // A result read again keeps its masks while read, and gives them up after the grace period.
    vi.advanceTimersByTime(SUPERSEDED_MASKS_GRACE_MS + 1);
    expect(holdsMasks(kept[0])).toBe(false);
    expect(holdsMasks(kept[20])).toBe(true);
  });

  it("gives the newest result again for the same gates and tree, rather than a second copy", () => {
    const sample = gridSample();
    const state = drawTree(sample);
    const first = recomputeGating(sample, state);
    // Another state object (a selection changed) over the same gates and tree.
    const again = recomputeGating(sample, { ...state, active_population_id: state.root_population_id });
    expect(again).toBe(first);
    const moved = coreReducer(state, { type: "editGate", gateId: "moved", vertices: square(1, 9, 0, 20) });
    expect(recomputeGating(sample, moved)).not.toBe(first);
  });

  it("does not release the masks of the newest result of another tree on the same sample", () => {
    const sample = gridSample();
    const state = drawTree(sample);
    const live = recomputeGating(sample, state);
    const other = drawTree(sample);
    const otherGating = recomputeGating(sample, other);
    vi.advanceTimersByTime(SUPERSEDED_MASKS_GRACE_MS + 1);
    expect(holdsMasks(live)).toBe(true);
    expect(holdsMasks(otherGating)).toBe(true);
  });
});
