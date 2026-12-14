import { afterEach, describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { DISPLAY_COLUMN_CACHE_BYTES, Sample } from "./sample";
import { coreReducer, initialCoreState, recompute, type CoreState } from "../store";

// The display-column cache is bounded (David, 2026-12-14, option 1c): past its budget the least
// recently used column is let go and computed again when next read, from the same values by the
// same transform. With a budget of two columns, so that nearly every read evicts one, every
// value and every count is the one an unbounded cache gives; a gate column let go is computed
// again and its gate's mask with it (the memo is keyed on the column object, so a new column
// cannot meet an old mask); a pinned channel is never let go. Synthetic file D1.

let seed = 20261215;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

// 4,000 events of 4 channels; the first 600 high on CD3 and CD4 (counts 200 to 400), the rest low.
const KNOWN = 600;
const EVENTS = 4000;
const COLUMN_BYTES = EVENTS * 4;
const FILE: FcsFile = (() => {
  const markers = ["CD3", "CD4", "CD8a", "CD19"];
  return {
    version: "FCS3.1", nEvents: EVENTS, instrument: "cytof", keywords: { $FIL: "D1.fcs" },
    spillover: null,
    channels: markers.map((marker, index) => ({ index, name: `X${141 + index}Di`, marker, bits: 32, range: 65536 })),
    columns: markers.map((_, c) => Float32Array.from({ length: EVENTS }, (_, e) =>
      e < KNOWN && c < 2 ? 200 + 200 * rand() : 20 * rand())),
  } as FcsFile;
})();

/** CD4_positive: CD3 and CD4 both at asinh(count / 5) from 3 to 6. */
function cd4Gate(): { state: CoreState; populationId: string } {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: EVENTS });
  state = coreReducer(state, {
    type: "addGate", gateType: "rectangle", xChannel: "CD3", yChannel: "CD4", gateId: "gate-cd4",
    vertices: [[3, 3], [6, 6]], name: "CD4_positive", createPop: { name: "CD4_positive", parentId: state.root_population_id! },
  });
  return { state, populationId: Object.values(state.populations).find((p) => p.name === "CD4_positive")!.population_id };
}

afterEach(() => {
  Sample.setDisplayColumnCacheBudget(DISPLAY_COLUMN_CACHE_BYTES);
  Sample.pinDisplayChannels("gating", []);
});

describe("display columns past the cache's budget", () => {
  it("are computed again with identical values, and a gate drawn on them counts the same events", () => {
    // What an unbounded cache gives.
    const reference = new Sample(FILE);
    const expected = reference.channels.map((_, idx) => Array.from(reference.displayColumn(idx)));
    const { state, populationId } = cd4Gate();
    expect(recompute(reference, state).populations[populationId].event_count).toBe(KNOWN);
    reference.release();

    Sample.setDisplayColumnCacheBudget(2 * COLUMN_BYTES);
    const sample = new Sample(FILE);
    const cd3 = sample.index("CD3")!;
    const first = sample.gatingColumn(cd3);
    expect(recompute(sample, state).populations[populationId].event_count).toBe(KNOWN);
    for (let round = 0; round < 3; round++) {
      // Every channel read in turn: each read past the second lets the oldest go.
      for (let idx = 0; idx < 4; idx++) expect(Array.from(sample.displayColumn(idx))).toEqual(expected[idx]);
      expect(Sample.cachedDisplayColumnBytes()).toBe(2 * COLUMN_BYTES);
      expect(recompute(sample, state).populations[populationId].event_count).toBe(KNOWN);
    }
    // CD3's column was let go and computed again: a new object, the same values, the same count.
    const again = sample.gatingColumn(cd3);
    expect(again).not.toBe(first);
    expect(Array.from(again)).toEqual(Array.from(first));
    sample.release();
    expect(Sample.cachedDisplayColumnBytes()).toBe(0);
  });

  it("keep the pinned channels whatever the budget, and the ranges read do not fill the cache", () => {
    Sample.setDisplayColumnCacheBudget(COLUMN_BYTES);
    Sample.pinDisplayChannels("gating", ["CD3", "CD4"]);
    const sample = new Sample(FILE);
    const { state, populationId } = cd4Gate();
    const cd3 = sample.displayColumn(sample.index("CD3")!);
    const cd4 = sample.displayColumn(sample.index("CD4")!);
    for (let round = 0; round < 3; round++) {
      sample.displayColumn(sample.index("CD8a")!);
      sample.displayColumn(sample.index("CD19")!);
      expect(recompute(sample, state).populations[populationId].event_count).toBe(KNOWN);
    }
    expect(sample.displayColumn(sample.index("CD3")!)).toBe(cd3);
    expect(sample.displayColumn(sample.index("CD4")!)).toBe(cd4);
    // Pinned, both stay over the one-column budget; nothing else does.
    expect(Sample.cachedDisplayColumnBytes()).toBe(2 * COLUMN_BYTES);

    // An axis range is computed from the column and does not keep it.
    sample.dropDisplayColumns(new Set(["CD3", "CD4"]));
    const range = sample.displayRange(sample.index("CD19")!);
    expect(range[1]).toBeGreaterThan(range[0]);
    expect(Sample.cachedDisplayColumnBytes()).toBe(2 * COLUMN_BYTES);
    sample.release();
  });
});
