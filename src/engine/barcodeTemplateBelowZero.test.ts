// The barcode template's edges along the axes, from one parameter (David, 2026-12-16): the default
// template's at BARCODE_BELOW_ZERO, and any template's set to another depth by the import's field.

import { describe, expect, it } from "vitest";
import { BARCODE_BELOW_ZERO, DEFAULT_BARCODE_TEMPLATE, templateBelowZero, templateWithBelowZero, type BarcodeTemplate } from "./barcodeTemplate";
import { REFINE_BELOW_ZERO } from "../refine/refineGates";

describe("the barcode template's edges below zero", () => {
  it("are 0.2 below zero in the default template, Refine gates' default the same", () => {
    expect(BARCODE_BELOW_ZERO).toBe(0.2);
    expect(REFINE_BELOW_ZERO).toBe(BARCODE_BELOW_ZERO);
    const s = DEFAULT_BARCODE_TEMPLATE.states;
    expect(s["--"]).toEqual([[-0.2, -0.2], [1.5, -0.2], [1.5, 1.0], [1.0, 1.5], [-0.2, 1.5]]);
    expect(s["+-"]).toEqual([[1.8, -0.2], [6.2, -0.2], [6.2, 2.2], [3.4, 1.7], [1.8, 0.2]]);
    expect(s["-+"]).toEqual([[-0.2, 1.8], [0.2, 1.8], [1.7, 3.4], [2.2, 6.2], [-0.2, 6.2]]);
    expect(templateBelowZero(DEFAULT_BARCODE_TEMPLATE)).toBe(0.2);
  });

  it("move to another depth on the channels a state is negative for only, a plane's own states as well", () => {
    const plane = { "--": [[-0.5, -0.4], [1, -0.4], [1, 1], [-0.5, 1]], "+-": [[2, -0.4], [5, -0.4], [5, 1], [2, 1]], "-+": [[-0.4, 2], [1, 2], [1, 5], [-0.4, 5]], "++": [[-0.1, 2], [5, 2], [5, 5], [2, 5]] } as BarcodeTemplate["states"];
    const template: BarcodeTemplate = { ...DEFAULT_BARCODE_TEMPLATE, states: plane, planes: { "113Inx115In": { states: plane } as BarcodeTemplate["planes"][string] } };
    expect(templateBelowZero(template)).toBe(0.5);
    const moved = templateWithBelowZero(template, 0.3);
    for (const states of [moved.states, moved.planes["113Inx115In"].states]) {
      expect(states["--"]).toEqual([[-0.3, -0.3], [1, -0.3], [1, 1], [-0.3, 1]]);
      expect(states["+-"]).toEqual([[2, -0.3], [5, -0.3], [5, 1], [2, 1]]);
      expect(states["-+"]).toEqual([[-0.3, 2], [1, 2], [1, 5], [-0.3, 5]]);
      // A positive state is not set on an axis, even where a vertex lies below zero.
      expect(states["++"]).toEqual([[-0.1, 2], [5, 2], [5, 5], [2, 5]]);
    }
    // The template itself is left as it is.
    expect(template.states["--"][0]).toEqual([-0.5, -0.4]);
  });
});
