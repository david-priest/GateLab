// A malformed compensation matrix (compensation.ts invertMatrix over flowCompensationEngine; sample.ts
// for a $SPILLOVER naming a parameter the file lacks). The rules the code states: a malformed,
// singular or numerically unsafe matrix has no inverse (null), so nothing is compensated with it;
// a matrix naming a parameter the file lacks is cut down to the rest and the dropped parameters
// are recorded, "instead of being absorbed silently" (sample.ts). These hold today; the tests
// guard them. Seeded generator (seeded.ts); synthetic channels only.

import { describe, expect, it } from "vitest";
import { invertMatrix } from "../engine/compensation";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { forSeeds, int, pick, real, NON_FINITE } from "./seeded";

function wellConditioned(n: number, rng: () => number): number[][] {
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : real(rng, 0, 0.1))));
}

describe("Compensation with a malformed matrix", () => {
  it("a matrix with a value that is not finite, a singular one, or one that is not square has no inverse (guard)", () => {
    forSeeds(200, (rng) => {
      const n = int(rng, 2, 6);
      const holed = wellConditioned(n, rng);
      holed[int(rng, 0, n - 1)][int(rng, 0, n - 1)] = pick(rng, NON_FINITE);
      expect(invertMatrix(holed), "not finite").toBeNull();
      const singular = wellConditioned(n, rng);
      singular[1] = [...singular[0]];
      expect(invertMatrix(singular), "singular").toBeNull();
      expect(invertMatrix(wellConditioned(n, rng).slice(1)), "not square").toBeNull();
      expect(invertMatrix(wellConditioned(n, rng)), "well conditioned").not.toBeNull();
    });
  });

  it("a $SPILLOVER naming a parameter the file lacks is recorded as cut down, not absorbed (guard)", () => {
    const channels = ["FITC-A", "PE-A", "APC-A"].map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 }));
    const fcs = {
      version: "FCS3.1", nEvents: 2, instrument: "flow", keywords: {}, channels,
      columns: channels.map(() => Float32Array.from([100, 200])),
      spillover: { channels: ["FITC-A", "PE-A", "APC-A", "BV421-A"], matrix: [[1, 0.1, 0, 0.05], [0.02, 1, 0.1, 0], [0, 0.03, 1, 0], [0.1, 0, 0, 1]] },
    } as FcsFile;
    const sample = new Sample(fcs);
    expect(sample.spillover?.channels.length).toBe(3);
    expect(sample.spilloverOrigin).toMatchObject({ kind: "fcs", droppedChannels: ["BV421-A"] });
  });
});
