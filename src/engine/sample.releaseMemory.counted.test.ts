import { describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { ReleasedSampleError, Sample } from "./sample";
import { coreReducer, initialCoreState, recompute, releaseGateMaskMemos, type CoreState } from "../store";

// Two ways a Sample gives memory back (David, 2026-12-14). dropDisplayColumns lets go of the
// display-space columns of channels not kept; they are rebuilt on the next read from the same
// values by the same transform, so a gate drawn on them counts the same events and every value is
// identical. release() frees a sample that left the workspace; any later use of its values
// throws ReleasedSampleError rather than answering from nothing. Synthetic files D1 and D2.

let seed = 20261214;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

// 4,000 events; the first 600 high on CD3 and CD4 (counts 200 to 400), the rest low (0 to 20).
const KNOWN = 600;
const EVENTS = 4000;
function cytofFile(name: string): FcsFile {
  const markers = ["CD3", "CD4", "CD8a", "CD19"];
  const column = (c: number) => Float32Array.from({ length: EVENTS }, (_, e) =>
    e < KNOWN && c < 2 ? 200 + 200 * rand() : 20 * rand());
  return {
    version: "FCS3.1", nEvents: EVENTS, instrument: "cytof", keywords: { $FIL: name },
    spillover: null,
    channels: markers.map((marker, index) => ({ index, name: `X${141 + index}Di`, marker, bits: 32, range: 65536 })),
    columns: markers.map((_, c) => column(c)),
  } as FcsFile;
}

/** CD4_positive: CD3 and CD4 both at asinh(count / 5) from 3 to 6 (counts about 50 to 1,000). */
function gated(sample: Sample): { state: CoreState; populationId: string } {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: sample.fcs.nEvents });
  state = coreReducer(state, {
    type: "addGate", gateType: "rectangle", xChannel: "CD3", yChannel: "CD4", gateId: "gate-cd4",
    vertices: [[3, 3], [6, 6]], name: "CD4_positive", createPop: { name: "CD4_positive", parentId: state.root_population_id! },
  });
  const populationId = Object.values(state.populations).find((p) => p.name === "CD4_positive")!.population_id;
  return { state, populationId };
}

describe("dropping a live sample's display columns", () => {
  it("frees the columns not kept, and rebuilds them with identical values and counts", () => {
    const sample = new Sample(cytofFile("D1.fcs"));
    const { state, populationId } = gated(sample);
    expect(sample.channelNames()).toEqual(["CD3", "CD4", "CD8a", "CD19"]);
    const before = sample.channels.map((_, idx) => Float32Array.from(sample.displayColumn(idx)));
    const keptColumn = sample.displayColumn(sample.index("CD3")!);
    const droppedColumn = sample.displayColumn(sample.index("CD8a")!);
    expect(recompute(sample, state).populations[populationId].event_count).toBe(KNOWN);

    // Three of four channels let go: 3 x 4,000 x 4 bytes.
    expect(sample.dropDisplayColumns(new Set(["CD3"]))).toBe(3 * EVENTS * 4);
    expect(sample.displayColumn(sample.index("CD3")!)).toBe(keptColumn);
    const rebuilt = sample.displayColumn(sample.index("CD8a")!);
    expect(rebuilt).not.toBe(droppedColumn);
    expect(sample.channels.map((_, idx) => Array.from(sample.displayColumn(idx))))
      .toEqual(before.map((column) => Array.from(column)));
    // The gate's masks are computed again, from the rebuilt columns, not taken from the memo.
    releaseGateMaskMemos(sample);
    expect(recompute(sample, state).populations[populationId].event_count).toBe(KNOWN);

    // Nothing kept: every column goes, and comes back the same.
    expect(sample.dropDisplayColumns()).toBe(4 * EVENTS * 4);
    expect(sample.dropDisplayColumns()).toBe(0);
    releaseGateMaskMemos(sample);
    expect(recompute(sample, state).populations[populationId].event_count).toBe(KNOWN);
    expect(Array.from(sample.displayColumn(sample.index("CD4")!))).toEqual(Array.from(before[1]));
  });
});

describe("releasing a sample that left the workspace", () => {
  it("frees its data, refuses any later use by name, and leaves another sample alone", () => {
    const d1 = new Sample(cytofFile("D1.fcs"));
    const d2 = new Sample(cytofFile("D2.fcs"));
    const { state, populationId } = gated(d1);
    expect(recompute(d1, state).populations[populationId].event_count).toBe(KNOWN);
    const d2Count = recompute(d2, state).populations[populationId].event_count;

    d1.release();
    expect(d1.released).toBe(true);
    expect(d2.released).toBe(false);
    expect(() => d1.fcs).toThrow(ReleasedSampleError);
    expect(() => d1.fcs).toThrow("GateLab tried to use D1.fcs after its data were released");
    expect(() => d1.displayColumn(0)).toThrow(ReleasedSampleError);
    expect(() => d1.gatingColumn(0)).toThrow(ReleasedSampleError);
    expect(() => d1.rawColumnData(0)).toThrow(ReleasedSampleError);
    expect(() => d1.dropDisplayColumns()).toThrow(ReleasedSampleError);
    expect(() => recompute(d1, state)).toThrow(ReleasedSampleError);
    // Releasing again does nothing; the other file still counts as before.
    expect(() => d1.release()).not.toThrow();
    expect(recompute(d2, state).populations[populationId].event_count).toBe(d2Count);
  });
});
