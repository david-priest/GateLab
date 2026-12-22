// Missing and non-finite values in gate masks and population counts (populations.ts, gates.ts,
// store.ts recomputeGating, host/hostedMemberships.ts). The rule tested: a population's count says
// how many events were measured and found inside; an event or a file that was not measured on a
// gate's channel is not evidence for either side of the gate, and a percentage over no events is
// not available rather than 0. Where the code states the rule:
//   - gates.ts gateMaskQuadrant: "An undefined (NaN) coordinate belongs to no quadrant, as for the
//     other gate shapes" (positive side; nothing is said of the complement);
//   - gates.ts getGateMask: a missing channel gives an all-false mask (no rule for the complement);
//   - stats.ts computePopulationStats: % parent is null when the parent holds no event;
//   - proportions.ts perUnitProps: "A unit with no events in the parent has no composition: left
//     out, not averaged in as 0%";
//   - populations.ts applyGatingStrategy and store.ts recomputeGatingWith give 0 instead.
// Seeded generator (seeded.ts); a failure names its seed. Synthetic files D1 and D2 only.

import { describe, expect, it } from "vitest";
import { recomputeGating, type CoreState } from "../store";
import { forSeeds, int, pick, real, NON_FINITE, type Rng } from "./seeded";
import { cd4Tree, syntheticSample, CD4_RANGE, SSC_RANGE } from "./syntheticFiles";

/** A random event's CD4: inside the gate, outside it, or (with `holes`) not finite. */
function cd4Values(rng: Rng, n: number, holes: boolean): number[] {
  return Array.from({ length: n }, () => {
    if (holes && rng() < 0.3) return pick(rng, NON_FINITE);
    return rng() < 0.5 ? real(rng, CD4_RANGE[0] + 1, 200000) : real(rng, 0, CD4_RANGE[0] - 1);
  });
}
const sscValues = (rng: Rng, n: number) => Array.from({ length: n }, () => real(rng, 0, 1000));

function gate(state: CoreState, columns: Record<string, number[]>) {
  const sample = syntheticSample(columns);
  const g = recomputeGating(sample, state);
  return { sample, g };
}

describe("Gate masks and counts where a value or a channel is missing", () => {
  it("a positive gate holds no event whose value on its axis is NaN (guard)", () => {
    const { state, id } = cd4Tree();
    forSeeds(200, (rng) => {
      const n = int(rng, 1, 40);
      const cd4 = cd4Values(rng, n, true);
      const { g } = gate(state, { "FITC-A": cd4, "SSC-A": sscValues(rng, n) });
      const pos = g.masks[id("CD4_positive")];
      for (let i = 0; i < n; i++) if (Number.isNaN(cd4[i])) expect(pos[i], `event ${i}`).toBe(0);
    });
  });

  it("an event at +Infinity or -Infinity is outside a gate with finite bounds and inside its complement (guard)", () => {
    // Infinity is a measured value beyond the scale, not a missing one: it lies outside a closed
    // finite range, as for any value above it.
    const { state, id } = cd4Tree();
    const cd4 = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 5000];
    const { g } = gate(state, { "FITC-A": cd4, "SSC-A": [100, 100, 100] });
    expect([...g.masks[id("CD4_positive")]]).toEqual([0, 0, 1]);
    expect([...g.masks[id("CD4_negative")]]).toEqual([1, 1, 0]);
    expect(SSC_RANGE[0]).toBeLessThan(100);
  });
});
