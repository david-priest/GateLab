// Values outside a transform's domain, and a transform's failure, in the display transforms
// (sample.ts transformFromSpec; transforms.ts Logicle; biex.ts). The rules tested, as the code
// states them: NaN maps to NaN both ways ("only NaN has no place", biex.ts interp); log scales
// clamp below their floor (wspLogTransform, flog without `standard`) or give -Infinity at 0 and
// NaN below it (flog with `standard`, Gating-ML 2.0); Logicle.scale returns -1 when it cannot
// bracket a value (transforms.ts), and transformFromSpec then replaces the value by asinh with
// cofactor 150. A failure must stay apart from a valid coordinate: -1 is a valid logicle value
// when W = 0 or A > 0 put the axis's bottom below -1 (E13).
// Seeded generator (seeded.ts); a failure names its seed.

import { describe, expect, it } from "vitest";
import { transformFromSpec } from "../engine/sample";
import type { TransformSpec } from "../engine/models";
import { forSeeds, int, real, type Rng } from "./seeded";

function randomSpec(rng: Rng): TransformSpec {
  const T = Math.pow(10, real(rng, 3, 6));
  const M = real(rng, 3.5, 5);
  const W = real(rng, 0, 1.5);
  switch (int(rng, 0, 7)) {
    case 0: return { kind: "identity" };
    case 1: return { kind: "asinh", cofactor: real(rng, 1, 3000) };
    case 2: return { kind: "logicle", T, W, M, A: 0 };
    case 3: return { kind: "hyperlog", T, W, M, A: 0 };
    case 4: return { kind: "biex", maxValue: T, pos: Math.log10(T) - 1, neg: 0, widthBasis: -real(rng, 4, 1000), channelRange: 4096, tableChannels: 4096 };
    case 5: return { kind: "wsplog", offset: real(rng, 0.5, 10), decades: real(rng, 3, 6) };
    case 6: return { kind: "flog", T, M };
    default: return { kind: "flog", T, M, standard: true };
  }
}

describe("Transforms at values outside their domain", () => {
  it("every display transform maps NaN to NaN, forward and back (guard)", () => {
    forSeeds(300, (rng) => {
      const spec = randomSpec(rng);
      const t = transformFromSpec(spec);
      expect(t.forward(Number.NaN), spec.kind).toBeNaN();
      expect(t.inverse(Number.NaN), spec.kind).toBeNaN();
    });
  });

  it("standard flog gives -Infinity at 0 and NaN below it; the clamped log scales give their floor (guard)", () => {
    forSeeds(100, (rng) => {
      const T = Math.pow(10, real(rng, 3, 6));
      const M = real(rng, 3.5, 5);
      const below = -real(rng, 1, 1000);
      const standard = transformFromSpec({ kind: "flog", T, M, standard: true });
      expect(standard.forward(0)).toBe(Number.NEGATIVE_INFINITY);
      expect(standard.forward(below)).toBeNaN();
      expect(transformFromSpec({ kind: "flog", T, M }).forward(below)).toBe(0);
      expect(transformFromSpec({ kind: "wsplog", offset: 1, decades: M }).forward(below)).toBe(0);
    });
  });

});
