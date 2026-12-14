// A rectangle drawn on a biex axis at or below its floor, and a gate edited on the plot without
// moving an edge that lies below the floor (second code review, GATE-1 and GATE-2).
//
// Synthetic flow file D1: CD4 on FITC-A, FSC-A linear. CD4 is shown on FlowJo's commonest biex
// (maxValue 262144, pos 4.418539922, neg 0, width -100, 4096-channel table), whose table starts
// near raw -1,636: every CD4 value below that is drawn at display 0, the floor.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import { isUnbounded, newGate, type Gate, type PolyRectGate } from "../engine/models";
import { biexBreakpoints, type BiexParams } from "../engine/biex";
import { buildPlotGates, gateVerticesFromPlot, rectangleSideFromDisplay } from "./gatePayload";

const FLOWJO_BIEX: BiexParams = {
  maxValue: 262144, pos: 4.418539922, neg: 0, widthBasis: -100, channelRange: 256, tableChannels: 4096,
};

function d1(cd4: number[]): Sample {
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "FSC-A", marker: null, bits: 32, range: 262144 },
  ];
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: cd4.length, instrument: "flow", keywords: {}, spillover: null, channels,
    columns: [Float32Array.from(cd4), Float32Array.from(cd4.map(() => 50000))],
  };
  return new Sample(fcs);
}

function onFlowJoBiex(cd4: number[]): Sample {
  const s = d1(cd4);
  const idx = s.index("CD4")!;
  s.setFluorScale(idx, "biex");
  expect(s.setFluorBiexParams(idx, FLOWJO_BIEX)).toBe(true);
  return s;
}

const count = (mask: ArrayLike<number>) => Array.from(mask).reduce((a, b) => a + b, 0);

/** The corners a drawn rectangle is stored with, as the "Name this gate" dialog converts them. */
function drawnRectangle(s: Sample, space: "raw" | "display", corners: [number, number][]): PolyRectGate {
  const fields = s.newGateSpaceFields(space, "CD4", "FSC-A");
  const vertices = corners.map(([x, y]) => [
    rectangleSideFromDisplay(s, fields, "CD4", x),
    rectangleSideFromDisplay(s, fields, "FSC-A", y),
  ] as [number, number]);
  return { ...newGate("CD4_negative", "rectangle", "CD4", "FSC-A", vertices), ...fields };
}

describe("a rectangle drawn at or below the floor of a biex axis (GATE-1)", () => {
  // Events 0-2 lie below the table, 3-5 between it and display 80, 6-7 above display 80.
  const CD4 = [-9000, -5000, -2500, -800, 0, 100, 60000, 200000];

  it("holds the events drawn on the floor, as the plot shows them", () => {
    const s = onFlowJoBiex(CD4);
    const idx = s.index("CD4")!;
    expect(biexBreakpoints(FLOWJO_BIEX).raw[0]).toBeGreaterThan(-2500);
    expect(Array.from(s.displayColumn(idx)).slice(0, 3)).toEqual([0, 0, 0]);

    // Drawn from display -5 (below the floor) to 80 on CD4, over every FSC-A value.
    const gate = drawnRectangle(s, "raw", [[-5, 0], [80, 100000]]);
    expect(isUnbounded(Math.min(...gate.vertices.map((v) => v[0])))).toBe(true);
    expect(Array.from(getGateMask(gate, s.gatingDataFor(gate)))).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  });

  it("holds them when the side is drawn exactly on the floor", () => {
    const s = onFlowJoBiex(CD4);
    const gate = drawnRectangle(s, "raw", [[0, 0], [80, 100000]]);
    expect(count(getGateMask(gate, s.gatingDataFor(gate)))).toBe(6);
  });

  it("keeps a side drawn above the floor where it was drawn", () => {
    const s = onFlowJoBiex(CD4);
    const gate = drawnRectangle(s, "raw", [[30, 0], [80, 100000]]);
    const lo = Math.min(...gate.vertices.map((v) => v[0]));
    expect(lo).toBeCloseTo(s.displayToRaw("CD4", 30), 6);
    // Display 30 is above raw 0 and 100 (both near display 50) only if the table says so; count
    // independently from the raw values: the events at or above the drawn lower edge and at or
    // below display 80.
    const hi = s.displayToRaw("CD4", 80);
    const expected = CD4.filter((v) => v >= lo && v <= hi).length;
    expect(count(getGateMask(gate, s.gatingDataFor(gate)))).toBe(expected);
  });

  it("leaves a display-space rectangle, which already holds the floor, as it was", () => {
    const s = onFlowJoBiex(CD4);
    const gate = drawnRectangle(s, "display", [[-5, 0], [80, 100000]]);
    expect(gate.vertices.every((v) => v.every(Number.isFinite))).toBe(true);
    expect(Array.from(getGateMask(gate, s.gatingDataFor(gate)))).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  });

  it("is unchanged on a logicle axis, which has no floor", () => {
    const s = d1(CD4);
    const idx = s.index("CD4")!;
    s.setFluorScale(idx, "logicle");
    const fields = s.newGateSpaceFields("raw", "CD4", "FSC-A");
    const lowest = s.displayRange(idx)[0];
    expect(rectangleSideFromDisplay(s, fields, "CD4", lowest)).toBe(s.displayToGate(fields, "CD4", lowest));
  });

  it("on the default auto-width biex, holds every event drawn inside it", () => {
    // 500 negatives evenly from -3000 to 300, 500 positives evenly from 5000 to 100000.
    const cd4: number[] = [];
    for (let i = 0; i < 500; i++) cd4.push(-3000 + (3300 * i) / 499);
    for (let i = 0; i < 500; i++) cd4.push(5000 + (95000 * i) / 499);
    const s = d1(cd4);
    const idx = s.index("CD4")!;
    s.setFluorScale(idx, "biex");
    const floor = biexBreakpoints(s.fluorBiexParams(idx)!).raw[0];
    expect(cd4.filter((v) => v < floor).length).toBeGreaterThan(0); // some events lie below the table
    const lo = s.displayRange(idx)[0] / 2; // between the frame's bottom and the floor
    expect(lo).toBeLessThan(0);
    // Up to raw 1000: every negative (at most 300) and no positive (at least 5000).
    const gate = drawnRectangle(s, "raw", [[lo, 0], [s.rawToDisplay("CD4", 1000), 100000]]);
    expect(count(getGateMask(gate, s.gatingDataFor(gate)))).toBe(500);
  });
});

describe("a gate edited on the plot without moving an edge beyond a biex table (GATE-2)", () => {
  const CD4 = [-9000, -4000, -3000, -2000, -800, 0, 100, 60000];

  /** The display vertices the plot draws for a gate, as buildPlotGates hands them over. */
  function drawn(s: Sample, gate: Gate): [number, number][] {
    const [plotGate] = buildPlotGates(s, { [gate.gate_id]: gate }, [gate.gate_id], {}, "CD4", "FSC-A");
    return plotGate.vertices!.map((v) => [v[0], v[1]] as [number, number]);
  }

  it("a click on a rectangle changes nothing", () => {
    const s = onFlowJoBiex(CD4);
    expect(biexBreakpoints(FLOWJO_BIEX).raw[0]).toBeGreaterThan(-2000); // events 1-3 lie below the table
    // CD4_dim: raw -5,000 to 500, drawn while CD4 was on another scale, or imported.
    const gate = { ...newGate("CD4_dim", "rectangle", "CD4", "FSC-A", [[-5000, 0], [500, 0], [500, 100000], [-5000, 100000]]), space: "raw" as const };
    const before = Array.from(getGateMask(gate, s.gatingDataFor(gate)));
    expect(before).toEqual([0, 1, 1, 1, 1, 1, 1, 0]);

    const back = gateVerticesFromPlot(s, gate, drawn(s, gate));
    expect(back).toEqual([[-5000, 0], [500, 0], [500, 100000], [-5000, 100000]]);
    expect(Array.from(getGateMask({ ...gate, vertices: back }, s.gatingDataFor(gate)))).toEqual(before);
  });

  it("a drag of the upper side keeps the lower side's stored value", () => {
    const s = onFlowJoBiex(CD4);
    const gate = { ...newGate("CD4_dim", "rectangle", "CD4", "FSC-A", [[-5000, 0], [500, 0], [500, 100000], [-5000, 100000]]), space: "raw" as const };
    const shown = drawn(s, gate);
    // The right side dragged from raw 500 to the display position of raw 50: corners 1 and 2.
    const to = s.rawToDisplay("CD4", 50);
    const moved = shown.map(([x, y], i) => [i === 1 || i === 2 ? to : x, y] as [number, number]);
    const back = gateVerticesFromPlot(s, gate, moved);
    expect(back[0][0]).toBe(-5000);
    expect(back[3][0]).toBe(-5000);
    expect(back[1][0]).toBeCloseTo(50, 3);
    // Events -4000, -3000, -2000, -800 and 0: at or above -5000 and at or below 50.
    expect(count(getGateMask({ ...gate, vertices: back }, s.gatingDataFor(gate)))).toBe(5);
  });

  it("a click on a polygon changes nothing", () => {
    const s = onFlowJoBiex(CD4);
    const verts: [number, number][] = [[-5000, 0], [500, 0], [500, 100000], [-2500, 100000]];
    const gate = { ...newGate("CD4_dim", "polygon", "CD4", "FSC-A", verts), space: "raw" as const };
    const before = Array.from(getGateMask(gate, s.gatingDataFor(gate)));
    // FSC-A is 50,000 throughout: the polygon at that height runs from raw -3,750 to 500.
    expect(before).toEqual([0, 0, 1, 1, 1, 1, 1, 0]);
    const back = gateVerticesFromPlot(s, gate, drawn(s, gate));
    expect(back).toEqual(verts);
    expect(Array.from(getGateMask({ ...gate, vertices: back }, s.gatingDataFor(gate)))).toEqual(before);
  });
});
