// E13 (first code review, 2026-12-10), fixed 2026-12-20 (expected failure in the bug hunt #1111):
// Logicle.scale returned -1 for a value it could not place, and the display transform then took
// every -1, valid ones included, to asinh with cofactor 150. A failure is now NaN, so a coordinate
// of exactly -1 stays -1. Logicle T 100, W 0, M 2, A 0: raw -100 maps to -1. Synthetic values only.

import { describe, expect, it } from "vitest";
import { Logicle } from "./transforms";
import { transformFromSpec } from "./sample";

describe("a logicle coordinate of exactly -1 [E13]", () => {
  it("is kept, between its neighbours, not replaced by an asinh value [E13]", () => {
    const lg = new Logicle(100, 0, 2, 0);
    const raw = lg.inverse(-1);
    expect(lg.scale(raw)).toBeCloseTo(-1, 9);
    const forward = transformFromSpec({ kind: "logicle", T: 100, W: 0, M: 2, A: 0 }).forward;
    const [below, at, above] = [raw * 1.001, raw, raw * 0.999].map(forward);
    expect(at).toBeCloseTo(-1, 6);
    expect(below).toBeLessThan(at);
    expect(above).toBeGreaterThan(at);
  });

  it("a value Logicle cannot place is NaN, and the transform still gives a number for it (guard)", () => {
    const lg = new Logicle(100, 0, 2, 0);
    expect(lg.scale(Number.POSITIVE_INFINITY)).toBeNaN();
    const forward = transformFromSpec({ kind: "logicle", T: 100, W: 0, M: 2, A: 0 }).forward;
    expect(forward(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(forward(Number.NaN)).toBeNaN();
  });
});
