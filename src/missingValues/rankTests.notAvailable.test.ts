// Missing and degenerate input to the comparison tests, as fixed on 2026-12-20 (bug hunt #1111) (layoutChart.ts wilcoxonRankSum and
// kruskalWallis, rankTests.ts wilcoxonSignedRank and pairwiseWilcoxon), whose p values the
// Plotting, Statistics-chart and Layout charts print. The rule tested is the one the code states:
// "as R's wilcox.test computes it" / R's kruskal.test. R drops values that are not finite before
// ranking (wilcox.test.default: x <- x[is.finite(x)]; paired: the differences likewise), and gives
// p = NA when every value is tied, the variance of the statistic being 0. A p value that cannot be
// computed is not available (null or NaN, printed "p = ?" by formatP), never p = 1.
// Seeded generator (seeded.ts); a failure names its seed.

import { describe, expect, it } from "vitest";
import { formatP, kruskalWallis, wilcoxonRankSum } from "../engine/layoutChart";
import { holmAdjust, pairwiseWilcoxon, wilcoxonSignedRank } from "../engine/rankTests";
import { comparisonsDataTable } from "../ui/plottingData";
import { forSeeds, int, pick, real, NON_FINITE, type Rng } from "./seeded";

const notAvailable = (p: number | null | undefined) => p == null || Number.isNaN(p);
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

  it("the rank-sum test of two groups whose values are all the same reports p not available, as R gives NA", () => {
    // Smallest case: [5, 5, 5] against [5, 5, 5]. GateLab: "Wilcoxon p = 1"; R: p-value = NA.
    // In a chart, every unit at 0% in both groups (a population no file holds) prints p = 1.
    forSeeds(100, (rng) => {
      const c = pick(rng, [0, 0.5, real(rng, 0, 100)]);
      const test = wilcoxonRankSum(Array(int(rng, 2, 12)).fill(c), Array(int(rng, 2, 12)).fill(c));
      expect(notAvailable(test?.p), `p = ${test?.p}`).toBe(true);
    });
  });

  it("the Kruskal–Wallis test of groups whose values are all the same reports p not available, as R gives NA", () => {
    // Smallest case: [5, 5], [5, 5], [5, 5]. GateLab: H = 0, "Kruskal–Wallis p = 1.00"; R: NA.
    forSeeds(100, (rng) => {
      const c = real(rng, 0, 100);
      const groups = Array.from({ length: int(rng, 3, 5) }, () => Array(int(rng, 2, 6)).fill(c));
      const test = kruskalWallis(groups);
      expect(notAvailable(test?.p), `p = ${test?.p}`).toBe(true);
    });
  });

  it("a value that is not finite is left out of the rank-sum test, which gives the finite values' p and says how many were left out", () => {
    // Smallest case: [1, 2, NaN] against [3, 4, 5]: GateLab p = 0.1; R (and the finite values
    // [1, 2] against [3, 4, 5]) p = 0.2. No caller found passes such a value today: the chart
    // builders drop non-finite shares (proportions.ts computeBoxes) and medians (LayoutChart.tsx).
    forSeeds(100, (rng) => {
      const a = values(rng, int(rng, 2, 8));
      const b = values(rng, int(rng, 2, 8));
      const holed = [...a];
      holed.splice(int(rng, 0, holed.length), 0, pick(rng, NON_FINITE));
      const expected = wilcoxonRankSum(a, b)!;
      const test = wilcoxonRankSum(holed, b);
      expect(test?.p, `finite p = ${expected.p}`).toBe(expected.p);
      expect(test?.omitted).toBe(1);
      expect(test?.label).toContain("1 value not finite left out");
    });
  });

  it("a pair whose difference is not finite is left out of the signed-rank test, and the label says so", () => {
    // Smallest case: [1, 2, 3, NaN] paired with [0, 0, 0, 0]: GateLab n = 4, p = 0.875; R drops the
    // pair: n = 3, p = 0.25. Latent like the case above.
    forSeeds(100, (rng) => {
      const n = int(rng, 3, 10);
      const a = values(rng, n).map((v) => v + 200);
      const b = values(rng, n);
      const expected = wilcoxonSignedRank(a, b)!;
      const test = wilcoxonSignedRank([...a, pick(rng, NON_FINITE)], [...b, real(rng, 0, 100)]);
      expect(test?.n, "pairs counted").toBe(expected.n);
      expect(test?.p).toBe(expected.p);
      expect(test?.omitted).toBe(1);
    });
  });

  it("a Kruskal–Wallis group's non-finite values are left out and counted", () => {
    forSeeds(100, (rng) => {
      const groups = Array.from({ length: 3 }, () => values(rng, int(rng, 2, 6)));
      const expected = kruskalWallis(groups)!;
      const holed = groups.map((g) => [...g]);
      holed[int(rng, 0, 2)].push(pick(rng, NON_FINITE));
      const test = kruskalWallis(holed)!;
      expect(test.p).toBe(expected.p);
      expect(test.omitted).toBe(1);
    });
  });

  it("a p not available is not counted in Holm's adjustment, nor adjusted, and prints as not available", () => {
    expect(holmAdjust([0.01, Number.NaN, 0.04, null])).toEqual([0.02, null, 0.04, null]);
    const pairs = pairwiseWilcoxon([[5, 5, 5], [5, 5, 5], [1, 2, 3]]);
    const tied = pairs.find((pair) => pair.a === 0 && pair.b === 1)!;
    expect(tied.p).toBeNaN();
    expect(tied.pAdjusted).toBeNull();
    expect(formatP(Number.NaN)).toBe("p not available");
    expect(formatP(Number.NaN)).not.toContain("1");
  });

  it("the tests table writes a p not available as an empty cell, never 1", () => {
    const overall = wilcoxonRankSum([5, 5], [5, 5])!;
    const table = comparisonsDataTable([{ population: "CD4_positive", facet: null, tests: { overall, pairs: [] } }], false);
    const row = table.rows[0];
    const pColumn = table.header.indexOf("p");
    expect(row[pColumn]).toBe("");
  });
});
