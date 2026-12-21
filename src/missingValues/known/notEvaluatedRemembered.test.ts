// The count of events with no value on a gate's axis, read through a Sample. A Sample remembers,
// per stored column, whether the column holds a NaN (engine/sample.ts, columnHasNaN), so that the
// gating walk does not read every gated column on every evaluation of the tree: that reading made
// the many-samples benchmark about a third slower between 0.11.6 and the first 0.11.7 candidate.
// What is remembered must follow the column: a derived channel given new values, the
// compensated layer on and off, and a provider that does not say (it is read every time, as before).
// Synthetic file D1 only: channels CD4 (FITC-A), CD8 (PE-A), SSC-A and a derived channel Objects.

import { describe, expect, it } from "vitest";
import { applyGatingStrategy } from "../../engine/populations";
import { Sample } from "../../engine/sample";
import type { FcsFile } from "../../engine/fcs";
import type { GateAssayData } from "../../engine/gates";
import type { Gate, Population, PopulationMap } from "../../engine/models";
import { syntheticSample } from "../syntheticFiles";

const pop = (id: string, parent: string | null, children: string[], refs: Population["gate_refs"] = []): Population => ({
  population_id: id, name: id, gate_refs: refs, gate_logic: "and", parent_id: parent, children, event_count: null, percent_of_parent: null,
});
const rect = (id: string, channel: string, min: number, max: number): Gate => ({
  gate_id: id, name: id, gate_type: "rectangle", x_channel: channel, y_channel: channel,
  vertices: [[min, -1e6], [max, 1e6]], color: "#000000", label_offset: null,
});
/** All Events with one population, "inside", on a rectangle from 0 to 10 on the channel. */
const tree = (channel: string): { gates: Record<string, Gate>; pops: PopulationMap } => ({
  gates: { g: rect("g", channel, 0, 10) },
  pops: { root: pop("root", null, ["inside"]), inside: pop("inside", "root", [], [{ gate_id: "g", include: true }]) },
});
const evaluate = (channel: string, data: GateAssayData) => {
  const { gates, pops } = tree(channel);
  return applyGatingStrategy(gates, pops, "root", data);
};

describe("the count of events with no value, through a Sample that remembers its columns", () => {
  it("is the same on a second evaluation of the same file", () => {
    const sample = syntheticSample({ "FITC-A": [5, NaN, 5, NaN, NaN], "SSC-A": [1, 1, 1, 1, 1] });
    const first = evaluate("CD4", sample.gateAssayData());
    const second = evaluate("CD4", sample.gateAssayData());
    expect([...first.masks.inside]).toEqual([1, 0, 1, 0, 0]);
    expect(first.notEvaluated.inside).toBe(3);
    expect([...second.masks.inside]).toEqual([1, 0, 1, 0, 0]);
    expect(second.notEvaluated.inside).toBe(3);
  });

  it("follows a derived channel whose values are replaced", () => {
    const sample = syntheticSample({ "SSC-A": [1, 1, 1, 1] });
    const spec = { name: "Objects", feature: "ObjectCount", range: 11 };
    const index = sample.addDerivedChannel({ ...spec, values: Float32Array.from([1, 2, 3, 4]) });
    const channel = sample.channels[index];
    if (!channel) throw new Error("the derived channel was not added");
    const key = channel.key;
    const whole = evaluate(key, sample.gateAssayData());
    expect([...whole.masks.inside]).toEqual([1, 1, 1, 1]);
    expect(whole.notEvaluated.inside).toBeUndefined();

    sample.addDerivedChannel({ ...spec, values: Float32Array.from([1, NaN, 3, NaN]) });
    const holed = evaluate(key, sample.gateAssayData());
    expect([...holed.masks.inside]).toEqual([1, 0, 1, 0]);
    expect(holed.notEvaluated.inside).toBe(2);

    sample.addDerivedChannel({ ...spec, values: Float32Array.from([4, 3, 2, 1]) });
    const wholeAgain = evaluate(key, sample.gateAssayData());
    expect([...wholeAgain.masks.inside]).toEqual([1, 1, 1, 1]);
    expect(wholeAgain.notEvaluated.inside).toBeUndefined();
  });

  it("is the same with the compensated layer on and off", () => {
    // Compensation refuses a value that is not finite, so a compensated column never holds a NaN;
    // SSC-A is outside the matrix and is the same column on both layers. Event 1 has no SSC-A.
    const names = ["FITC-A", "PE-A", "SSC-A"];
    const columns = [[100, 200, 100], [5, 5, 5], [1, NaN, 1]];
    const fcs = {
      version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {},
      spillover: { channels: ["FITC-A", "PE-A"], matrix: [[1, 0.01], [0.01, 1]] },
      channels: names.map((name, index) => ({ index, name, marker: ({ "FITC-A": "CD4", "PE-A": "CD8" } as Record<string, string>)[name] ?? null, bits: 32, range: 262144 })),
      columns: columns.map((values) => Float32Array.from(values)),
    } as FcsFile;
    const sample = new Sample(fcs);
    for (const compensated of [false, true, false]) {
      sample.setCompensation(compensated);
      const ssc = evaluate("SSC-A", sample.gateAssayData());
      expect([...ssc.masks.inside], `SSC-A, compensation ${compensated}`).toEqual([1, 0, 1]);
      expect(ssc.notEvaluated.inside, `SSC-A, compensation ${compensated}`).toBe(1);
      const cd8 = evaluate("CD8", sample.gateAssayData());
      expect([...cd8.masks.inside], `CD8, compensation ${compensated}`).toEqual([1, 1, 1]);
      expect(cd8.notEvaluated.inside, `CD8, compensation ${compensated}`).toBeUndefined();
    }
  });
});

describe("the gating walk and a provider of measured columns", () => {
  it("does not read a measured column its provider says holds no NaN", () => {
    // Before the answer was remembered, the walk read every gated column on every evaluation.
    const values = [5, 50, 5];
    const unreadable = new Proxy(values, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) throw new Error(`the walk read event ${property} of a column said to hold no NaN`);
        return Reflect.get(target, property, receiver);
      },
    });
    const data: GateAssayData = {
      n: 3,
      forGate: () => ({ n: 3, column: () => values }),
      measured: () => unreadable,
      measuredHasNaN: () => false,
    };
    const r = evaluate("A", data);
    expect([...r.masks.inside]).toEqual([1, 0, 1]);
    expect(r.notEvaluated.inside).toBeUndefined();
  });

  it("reads the column every time when the provider does not say, so a value written in place is counted", () => {
    const values = [5, 50, 5];
    const data: GateAssayData = { n: 3, forGate: () => ({ n: 3, column: () => values }), measured: () => values };
    expect(evaluate("A", data).notEvaluated.inside).toBeUndefined();
    values[2] = Number.NaN;
    const after = evaluate("A", data);
    expect([...after.masks.inside]).toEqual([1, 0, 0]);
    expect(after.notEvaluated.inside).toBe(1);
  });

  it("counts the events with no value when the provider says the column holds one", () => {
    const values = [5, NaN, NaN];
    const data: GateAssayData = { n: 3, forGate: () => ({ n: 3, column: () => values }), measured: () => values, measuredHasNaN: () => true };
    expect(evaluate("A", data).notEvaluated.inside).toBe(2);
  });
});
