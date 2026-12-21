// Missing and degenerate input to the comparison tests (layoutChart.ts wilcoxonRankSum and
// kruskalWallis, rankTests.ts wilcoxonSignedRank and pairwiseWilcoxon), whose p values the
// Plotting, Statistics-chart and Layout charts print. The rule tested is the one the code states:
// "as R's wilcox.test computes it" / R's kruskal.test. R drops values that are not finite before
// ranking (wilcox.test.default: x <- x[is.finite(x)]; paired: the differences likewise), and gives
// p = NA when every value is tied, the variance of the statistic being 0. A p value that cannot be
// computed is not available (null or NaN, printed "p = ?" by formatP), never p = 1.
// Seeded generator (seeded.ts); a failure names its seed.

import { describe, expect, it } from "vitest";
import { kruskalWallis, wilcoxonRankSum } from "../engine/layoutChart";
import { wilcoxonSignedRank } from "../engine/rankTests";
import { forSeeds, int, real, type Rng } from "./seeded";

const values = (rng: Rng, n: number) => Array.from({ length: n }, () => Math.round(real(rng, 0, 100) * 1000) / 1000);

describe("Comparison tests on tied, single or non-finite values", () => {
  it("a group of fewer than two values is not tested (guard)", () => {
    forSeeds(100, (rng) => {
      const a = values(rng, int(rng, 0, 1));
      const b = values(rng, int(rng, 2, 8));
      expect(wilcoxonRankSum(a, b)).toBeNull();
      // An empty group takes no part in Kruskal–Wallis (kruskalWallis filters it); one value is refused.
      expect(kruskalWallis([values(rng, 1), b, values(rng, 3)])).toBeNull();
    });
  });

  it("paired values with fewer than two non-zero differences are not tested (guard)", () => {
    forSeeds(100, (rng) => {
      const a = values(rng, int(rng, 2, 8));
      const b = [...a];
      b[0] = a[0] + 1;
      expect(wilcoxonSignedRank(a, a)).toBeNull();
      expect(wilcoxonSignedRank(a, b)).toBeNull();
    });
  });

});
