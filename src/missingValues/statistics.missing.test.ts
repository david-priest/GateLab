// Missing and non-finite values in the Statistics tab's numbers (stats.ts computePopulationStats,
// summaryStats.ts), which the tab shows and its CSV writes ("" for null). The rules the code
// states: MFI statistics are computed over the finite values of the population's events
// ("finite-filtered", stats.ts); a channel the file lacks, a population with no finite value, an
// SD or CV of one value, and a CV of a zero mean are null, shown "—" and written empty; the
// geometric mean is over the positive values (summaryStats.ts geometricMean). These hold today;
// the tests guard them. Whether a population's MFI should say how many of its events were left
// out as not finite is an open question (the PR body), not tested here.
// Seeded generator (seeded.ts); a failure names its seed. Synthetic files only.

import { describe, expect, it } from "vitest";
import { recomputeGating } from "../store";
import { computePopulationStats, type StatType } from "../engine/stats";
import { median, mean, sampleSd } from "../engine/summaryStats";
import { forSeeds, int, pick, real, NON_FINITE } from "./seeded";
import { cd4Tree, syntheticSample } from "./syntheticFiles";

const ALL: StatType[] = ["count", "pct_parent", "pct_total", "median", "mean", "geomean", "sd", "cv"];

describe("Statistics tab values over missing and non-finite events", () => {
  it("every MFI cell is a finite number or null, never NaN or Infinity, and is computed from the finite values (guard)", () => {
    const { state } = cd4Tree();
    forSeeds(200, (rng) => {
      const n = int(rng, 0, 30);
      const cd8 = Array.from({ length: n }, () => (rng() < 0.3 ? pick(rng, NON_FINITE) : rng() < 0.2 ? 777 : real(rng, -500, 50000)));
      const cd4 = Array.from({ length: n }, () => real(rng, 0, 5000));
      const sample = syntheticSample({ "FITC-A": cd4, "PE-A": cd8, "SSC-A": Array(n).fill(100) });
      const g = recomputeGating(sample, state);
      const table = computePopulationStats(sample, state.populations, state.root_population_id!, g.masks, g.stats.event_count, ["CD8"], ALL, "raw");
      for (const row of table.rows) {
        for (const [key, v] of Object.entries(row.cells)) if (v !== null) expect(Number.isFinite(v), `${row.name} ${key} = ${v}`).toBe(true);
        const mask = g.masks[row.popId];
        const finite = Float32Array.from(cd8).filter((v, i) => (!mask || mask[i]) && Number.isFinite(v));
        const values = [...finite];
        if (!values.length) {
          expect(row.cells["CD8::Median"], `${row.name}: no finite value`).toBeNull();
          continue;
        }
        expect(row.cells["CD8::Median"]).toBe(median(values));
        expect(row.cells["CD8::Mean"]).toBe(mean(values));
        if (values.length < 2) {
          expect(row.cells["CD8::SD"], `${row.name}: one value has no SD`).toBeNull();
          expect(row.cells["CD8::CV%"], `${row.name}: one value has no CV`).toBeNull();
        } else expect(row.cells["CD8::SD"]).toBe(sampleSd(values));
      }
    });
  });

  it("a channel the file does not have gives null MFI cells, not 0 (guard)", () => {
    const { state } = cd4Tree();
    forSeeds(50, (rng) => {
      const n = int(rng, 1, 20);
      const sample = syntheticSample({ "FITC-A": Array.from({ length: n }, () => real(rng, 0, 5000)), "SSC-A": Array(n).fill(100) });
      const g = recomputeGating(sample, state);
      const table = computePopulationStats(sample, state.populations, state.root_population_id!, g.masks, g.stats.event_count, ["CD8"], ALL, "raw");
      for (const row of table.rows) for (const key of ["CD8::Median", "CD8::Mean", "CD8::GeoMean", "CD8::SD", "CD8::CV%"]) expect(row.cells[key], `${row.name} ${key}`).toBeNull();
    });
  });

  it("all events identical give SD 0 and CV 0, and a mean of 0 gives no CV (guard)", () => {
    const { state } = cd4Tree();
    forSeeds(50, (rng) => {
      const n = int(rng, 2, 20);
      const c = pick(rng, [0, 500, real(rng, 1, 10000)]);
      const sample = syntheticSample({ "FITC-A": Array(n).fill(100), "PE-A": Array(n).fill(c), "SSC-A": Array(n).fill(100) });
      const g = recomputeGating(sample, state);
      const table = computePopulationStats(sample, state.populations, state.root_population_id!, g.masks, g.stats.event_count, ["CD8"], ALL, "raw");
      const root = table.rows[0];
      expect(root.cells["CD8::SD"]).toBe(0);
      expect(root.cells["CD8::CV%"]).toBe(Math.fround(c) === 0 ? null : 0);
      if (c > 0) expect(root.cells["CD8::GeoMean"]).toBeCloseTo(Math.fround(c), 6);
      else expect(root.cells["CD8::GeoMean"]).toBeNull();
    });
  });
});
