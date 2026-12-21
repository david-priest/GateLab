// I02 (first code review, 2026-12-10), fixed 2026-12-20; these were expected failures in the bug hunt (#1111). The CyTOF compensation screen reads each source -> receiver
// pair's floor from the receiver's counts. Floating-point FCS data keeps non-finite values, and the
// floor fit takes them in: with no finite receiver count at all the slope and bound are NaN, every
// comparison in the classifier is false, and the pair falls through to "consistent". A pair the
// events cannot read must be refused by name, never reported as agreeing with the matrix.
//
// Synthetic CyTOF counts: source Nd143Di rises 0..7497 over 2,500 events; receiver Nd144Di (its
// M+1 neighbour) is NaN in every event in the defect case, and 2% of the source in the control.
// The matrix holds 0.02 for the pair.

import { describe, expect, it } from "vitest";
import { runCompensationScreen, type ScreenData, type ScreenMatrix } from "./screenPairs";

const N = 2500;
const SOURCE = Float64Array.from({ length: N }, (_, e) => e * 3);

function data(receiver: Float64Array): ScreenData {
  const columns: Record<string, Float64Array> = { Nd143Di: SOURCE, Nd144Di: receiver };
  return {
    eventCount: N,
    channels: [{ pnn: "Nd143Di", marker: "CD4" }, { pnn: "Nd144Di", marker: null }],
    values: (pnn) => columns[pnn] ?? null,
  };
}

const matrix: ScreenMatrix = {
  sourceChannels: ["Nd143Di", "Nd144Di"],
  receiverChannels: ["Nd143Di", "Nd144Di"],
  matrix: [[1, 0.02], [0, 1]],
};

const pairOf = (receiver: Float64Array) =>
  runCompensationScreen(data(receiver), matrix).pairs.find((p) => p.source === "Nd143Di" && p.receiver === "Nd144Di");

describe("I02 a CyTOF receiver with no finite counts in the compensation screen", () => {
  it("control: a receiver measured in every event is read, and agrees with the matrix", () => {
    const pair = pairOf(Float64Array.from(SOURCE, (v) => Math.round(0.02 * v)));
    expect(pair?.verdict).toBe("consistent");
    expect(Number.isFinite(pair!.floor!.slope)).toBe(true);
  });

  it("a CyTOF receiver with no finite counts is not read: the pair is unreadable, not consistent [I02]", () => {
    const pair = pairOf(new Float64Array(N).fill(NaN));
    // Either the pair is left out of the readings, or it is read with a verdict that is not
    // agreement; a reading it does report rests on finite numbers.
    const shown = pair ? { verdict: pair.verdict, slope: pair.floor?.slope, upperBound: pair.floor?.upperBound } : null;
    expect(pair?.verdict, `pair as reported: ${JSON.stringify(shown)}`).not.toBe("consistent");
    expect(pair?.verdict).toBe("unreadable");
    expect(pair?.unmeasuredEvents).toBeGreaterThan(0);
    if (pair?.floor) expect(Number.isFinite(pair.floor.slope)).toBe(true);
  });

  it("a CyTOF receiver missing only in the brightest 5% of source events is not read either [I02]", () => {
    const pair = pairOf(Float64Array.from(SOURCE, (v, e) => (e < 0.95 * N ? Math.round(0.02 * v) : NaN)));
    const shown = pair ? { verdict: pair.verdict, slope: String(pair.floor?.slope), upperBound: String(pair.floor?.upperBound) } : null;
    // Read on its finite events (slope near 0.02), or refused; never a NaN reading called agreement.
    expect(pair?.floor && Number.isFinite(pair.floor.slope) ? "read" : pair?.verdict, `pair as reported: ${JSON.stringify(shown)}`).not.toBe("consistent");
    expect(pair?.verdict).toBe("unreadable");
  });
});
