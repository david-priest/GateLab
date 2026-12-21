// Events not evaluated and populations not available (defects 1, 2, 5 and 6 of the 2026-12-20 bug
// hunt; #1111's gating.missing.test.ts holds them as expected failures), in the variant that keeps
// Gating-ML's NOT. The rule: an event whose measured value on an axis of a referenced gate is NaN is
// outside that gate, so in its NOT population, as FlowJo, FlowKit, flowCore and Gating-ML readers
// have it, and is counted beside both populations; a population referring to a gate on a channel the
// file lacks, and everything beneath it, has no count (null), never 0 and never every event; a
// percentage of no events is not available (null), never 0. Synthetic files D1 and D2 only;
// seeded generator (seeded.ts), a failure names its seed.

import { describe, expect, it } from "vitest";
import { recomputeGating, type CoreState } from "../../store";
import { gatingStateForTree, buildHostedMemberships, type HierarchyTree } from "../../host/hostedMemberships";
import { computePopulationStats } from "../../engine/stats";
import { applyGatingStrategy, computeGateCounts } from "../../engine/populations";
import { aggregatePopulationTreeStats } from "../../engine/multiSamplePlot";
import type { GateAssayData } from "../../engine/gates";
import type { Gate, Population, PopulationMap } from "../../engine/models";
import { forSeeds, int, pick, real, NON_FINITE, type Rng } from "../seeded";
import { cd4Tree, syntheticSample, CD4_RANGE } from "../syntheticFiles";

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
const countOf = (mask: Uint8Array) => mask.reduce((sum, bit) => sum + bit, 0);

describe("an event whose value on a gate's axis is NaN is outside the gate, and counted", () => {
  it("is in the NOT population, not the gate's own, and is counted beside both", () => {
    // Smallest case: CD4 [100, NaN]: CD4_negative holds both events, 2 of 2 (100%), and one event
    // of All Events has no CD4, counted beside CD4_positive and CD4_negative.
    const { state, id } = cd4Tree();
    forSeeds(200, (rng) => {
      const n = int(rng, 1, 40);
      const cd4 = cd4Values(rng, n, true);
      if (!cd4.some(Number.isNaN)) cd4[int(rng, 0, n - 1)] = Number.NaN;
      const { g } = gate(state, { "FITC-A": cd4, "SSC-A": sscValues(rng, n) });
      const pos = g.masks[id("CD4_positive")];
      const neg = g.masks[id("CD4_negative")];
      const nan = cd4.filter(Number.isNaN).length;
      for (let i = 0; i < n; i++) {
        if (Number.isNaN(cd4[i])) {
          expect(pos[i], `event ${i} (CD4 NaN) is not CD4_positive`).toBe(0);
          expect(neg[i], `event ${i} (CD4 NaN) is CD4_negative`).toBe(1);
        } else {
          expect(pos[i] + neg[i], `event ${i} is on exactly one side`).toBe(1);
        }
      }
      expect(g.stats.event_count[id("CD4_positive")]! + g.stats.event_count[id("CD4_negative")]!).toBe(n);
      expect(g.stats.event_count[id("CD4_negative")]).toBe(countOf(neg));
      expect(g.stats.not_evaluated?.[id("CD4_positive")]).toBe(nan);
      expect(g.stats.not_evaluated?.[id("CD4_negative")]).toBe(nan);
      expect(g.stats.percent_of_parent[id("CD4_negative")]).toBe(Math.round((countOf(neg) / n) * 10000) / 100);
    });
  });

  it("an Infinity is a measured value: outside a finite gate and inside its complement (guard)", () => {
    const { state, id } = cd4Tree();
    const { g } = gate(state, { "FITC-A": [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 5000], "SSC-A": [100, 100, 100] });
    expect([...g.masks[id("CD4_positive")]]).toEqual([0, 0, 1]);
    expect([...g.masks[id("CD4_negative")]]).toEqual([1, 1, 0]);
    expect(g.stats.not_evaluated?.[id("CD4_negative")]).toBeUndefined();
  });

  // Engine-level: references combine as before; the count is of events with a NaN on any referenced axis.
  const pop = (id: string, parent: string | null, children: string[], refs: Population["gate_refs"] = [], logic: "and" | "or" = "and"): Population => ({
    population_id: id, name: id, gate_refs: refs, gate_logic: logic, parent_id: parent, children, event_count: null, percent_of_parent: null,
  });
  const rect = (id: string, x: string, y: string, min: number, max: number): Gate => ({
    gate_id: id, name: id, gate_type: "rectangle", x_channel: x, y_channel: y,
    vertices: [[min, -1e6], [max, 1e6]], color: "#000000", label_offset: null,
  });
  const data = (columns: Record<string, number[]>): GateAssayData => {
    const n = Object.values(columns)[0].length;
    const column = (channel: string) => columns[channel];
    return { n, forGate: () => ({ n, column }), measured: column };
  };

  it("under 'or' and 'and', a NaN is outside its gate, and every event with one is counted", () => {
    // a on channel A, b on channel B. Events: [A, B] = [5, NaN] inside a; [NaN, 5] inside b;
    // [NaN, 50] outside both; [50, 50] outside both; [NaN, NaN] outside both.
    const gates = { a: rect("a", "A", "A", 0, 10), b: rect("b", "B", "B", 0, 10) };
    const pops: PopulationMap = {
      root: pop("root", null, ["either", "neither"]),
      either: pop("either", "root", [], [{ gate_id: "a", include: true }, { gate_id: "b", include: true }], "or"),
      neither: pop("neither", "root", [], [{ gate_id: "a", include: false }, { gate_id: "b", include: false }], "and"),
    };
    const r = applyGatingStrategy(gates, pops, "root", data({ A: [5, NaN, NaN, 50, NaN], B: [NaN, 5, 50, 50, NaN] }));
    expect([...r.masks.either]).toEqual([1, 1, 0, 0, 0]);
    expect(r.notEvaluated.either).toBe(4);
    // NOT a and NOT b is the complement of "either": events 2, 3 and 4.
    expect([...r.masks.neither]).toEqual([0, 0, 1, 1, 1]);
    expect(r.notEvaluated.neither).toBe(4);
    expect(r.populations.either.event_count).toBe(2);
    expect(r.populations.neither.percent_of_parent).toBe(60);
  });

  it("an event with no value above is among a NOT population's children's events, and counted below only for a gate it has no value on", () => {
    const gates = { a: rect("a", "A", "A", 0, 10), b: rect("b", "B", "B", 0, 10) };
    const pops: PopulationMap = {
      root: pop("root", null, ["notA"]),
      notA: pop("notA", "root", ["b"], [{ gate_id: "a", include: false }]),
      b: pop("b", "notA", [], [{ gate_id: "b", include: true }]),
    };
    const r = applyGatingStrategy(gates, pops, "root", data({ A: [50, NaN, 50, 5], B: [5, 5, NaN, 5] }));
    expect([...r.masks.notA]).toEqual([1, 1, 1, 0]);
    expect(r.notEvaluated.notA).toBe(1);
    expect([...r.masks.b]).toEqual([1, 1, 0, 0]);
    expect(r.notEvaluated.b).toBe(1);
    expect(r.populations.b.percent_of_parent).toBe(66.67);
  });

  it("a regate that takes a population as it was keeps its count of events not evaluated", () => {
    // Moving the SSC gate regates SSC_high only; CD4_negative is taken from the last gating.
    const { state, id } = cd4Tree();
    const sample = syntheticSample({ "FITC-A": [100, Number.NaN, 5000, 5000], "SSC-A": [10, 10, 10, 100] });
    const first = recomputeGating(sample, state);
    expect(first.stats.not_evaluated?.[id("CD4_negative")]).toBe(1);
    const sscGateId = state.populations[id("SSC_high")].gate_refs[0].gate_id;
    const moved: CoreState = { ...state, gates: { ...state.gates, [sscGateId]: { ...state.gates[sscGateId], vertices: [[5, 0], [262144, 262144]] } as Gate } };
    const second = recomputeGating(sample, moved);
    expect(second.stats.event_count[id("SSC_high")]).toBe(2);
    expect(second.stats.not_evaluated?.[id("CD4_negative")]).toBe(1);
    expect(second.stats.event_count[id("CD4_negative")]).toBe(2);
  });
});

describe("a population on a channel the file lacks is not available", () => {
  it("has no count (null) and no percentage, nor has its NOT population or anything beneath [E18]", () => {
    // Smallest case: D2 measures SSC-A only, three events. Before: CD4_positive 0 of 3 and
    // CD4_negative 3 of 3 (100%).
    const { state, id } = cd4Tree();
    forSeeds(50, (rng) => {
      const n = int(rng, 1, 40);
      const { g } = gate(state, { "SSC-A": sscValues(rng, n) });
      for (const name of ["CD4_positive", "CD4_negative", "SSC_high"]) {
        expect(g.stats.event_count[id(name)], `${name} count`).toBeNull();
        expect(g.stats.percent_of_parent[id(name)], `${name} % parent`).toBeNull();
        expect(g.stats.percent_of_total[id(name)], `${name} % total`).toBeNull();
        expect(countOf(g.masks[id(name)]), `${name} mask`).toBe(0);
      }
      expect(g.stats.event_count[state.root_population_id!]).toBe(n);
      expect(g.stats.percent_of_total[state.root_population_id!]).toBe(100);
    });
  });

  it("the memberships sent to R mark it not evaluated (NA there), with the reason [E18]", () => {
    const { state, id } = cd4Tree();
    const d1 = syntheticSample({ "FITC-A": [100, 5000, 100], "SSC-A": [10, 100, 10] });
    const d2 = syntheticSample({ "SSC-A": [10, 100, 10] });
    const samples = [d1, d2].map((sample, i) => ({
      sampleId: `D${i + 1}`,
      eventCount: sample.fcs.nEvents,
      hierarchyId: state.active_hierarchy_id,
      name: `D${i + 1}.fcs`,
      gatingFor: (tree: HierarchyTree) => recomputeGating(sample, gatingStateForTree(state, tree)),
    }));
    const memberships = buildHostedMemberships(state, samples);
    for (const name of ["CD4_positive", "CD4_negative", "SSC_high"]) {
      const p = memberships.populations.find((m) => m.populationId === id(name))!;
      expect(p.sampleMasks[0].notEvaluated, `D1 measures CD4 (${name})`).toBeUndefined();
      expect(p.sampleMasks[1].notEvaluated, `D2's ${name}`).toMatch(/channel the file lacks/);
      expect(p.sampleMasks[1].membershipBitsBase64).toBe("");
    }
  });

  it("the Statistics table gives its row no value in any column", () => {
    const { state, id } = cd4Tree();
    const { sample, g } = gate(state, { "SSC-A": [10, 100, 10] });
    const table = computePopulationStats(sample, state.populations, state.root_population_id!, g.masks, g.stats.event_count, ["SSC-A"], ["count", "pct_parent", "pct_total", "median"], "raw");
    const row = table.rows.find((r) => r.popId === id("CD4_negative"))!;
    expect(Object.values(row.cells).every((v) => v === null), JSON.stringify(row.cells)).toBe(true);
    const all = table.rows.find((r) => r.popId === state.root_population_id)!;
    expect(all.cells.count).toBe(3);
  });

  it("the gate list's counts give the gate no count rather than 0", () => {
    const { state } = cd4Tree();
    const sample = syntheticSample({ "SSC-A": [10, 100, 10] });
    const counts = computeGateCounts(state.gates, null, sample.gateAssayData());
    const cd4Gate = Object.values(state.gates).find((g) => g.name === "CD4")!;
    expect(counts[cd4Gate.gate_id]).toEqual({ event_count: null, percent_of_parent: null });
  });

  it("pooled over files, a population not available on one file has no pooled count", () => {
    const { state, id } = cd4Tree();
    const d1 = recomputeGating(syntheticSample({ "FITC-A": [100, 5000, 100], "SSC-A": [10, 100, 10] }), state);
    const d2 = recomputeGating(syntheticSample({ "SSC-A": [10, 100, 10] }), state);
    const pooled = aggregatePopulationTreeStats(state.populations, state.root_population_id!, [d1.stats, d2.stats]);
    expect(pooled.event_count[state.root_population_id!]).toBe(6);
    expect(pooled.event_count[id("CD4_negative")]).toBeNull();
    expect(pooled.percent_of_parent[id("CD4_negative")]).toBeNull();
    expect(pooled.percent_of_total[id("CD4_negative")]).toBeNull();
  });
});

describe("a percentage of no events is not available", () => {
  it("a population whose parent holds no event has no percentage of it", () => {
    // Smallest case: CD4 [100, 100]: CD4_positive holds none; SSC_high under it was given 0%.
    const { state, id } = cd4Tree();
    forSeeds(100, (rng) => {
      const n = int(rng, 1, 40);
      const cd4 = Array.from({ length: n }, () => real(rng, 0, CD4_RANGE[0] - 1));
      const { sample, g } = gate(state, { "FITC-A": cd4, "SSC-A": sscValues(rng, n) });
      const table = computePopulationStats(sample, state.populations, state.root_population_id!, g.masks, g.stats.event_count, [], ["pct_parent"], "raw");
      const row = table.rows.find((r) => r.popId === id("SSC_high"))!;
      expect(row.cells.pct_parent, "the Statistics table's % parent").toBeNull();
      expect(g.stats.percent_of_parent[id("SSC_high")], "the gating's % parent").toBeNull();
      expect(g.stats.event_count[id("SSC_high")], "its count is still 0, which is measured").toBe(0);
      expect(g.stats.percent_of_total[id("SSC_high")], "its % of total is 0 of a file that has events").toBe(0);
    });
  });

  it("a file with no events gives every population, the root included, no percentage of total or of parent", () => {
    const { state, id } = cd4Tree();
    const { sample, g } = gate(state, { "FITC-A": [], "SSC-A": [] });
    for (const name of ["All Events", "CD4_positive", "CD4_negative", "SSC_high"]) {
      expect(g.stats.percent_of_total[id(name)], `${name} % total`).toBeNull();
      expect(g.stats.percent_of_parent[id(name)], `${name} % parent`).toBeNull();
      expect(g.stats.event_count[id(name)], `${name} count`).toBe(0);
    }
    const table = computePopulationStats(sample, state.populations, state.root_population_id!, g.masks, g.stats.event_count, [], ["count", "pct_parent", "pct_total"], "raw");
    for (const row of table.rows) {
      expect(row.cells.pct_parent, `${row.name} table % parent`).toBeNull();
      expect(row.cells.pct_total, `${row.name} table % total`).toBeNull();
    }
  });
});

describe("what does not change: finite values on every gate's channel", () => {
  it("counts every event on exactly one side of each gate, with nothing not evaluated and a percentage wherever the parent has events", () => {
    const { state, id } = cd4Tree();
    forSeeds(200, (rng) => {
      const n = int(rng, 1, 60);
      const { g } = gate(state, { "FITC-A": cd4Values(rng, n, false), "SSC-A": sscValues(rng, n) });
      const pos = g.stats.event_count[id("CD4_positive")]!;
      const neg = g.stats.event_count[id("CD4_negative")]!;
      expect(pos + neg).toBe(n);
      expect(g.stats.not_evaluated).toEqual({});
      expect(g.stats.percent_of_parent[id("CD4_negative")]).toBe(Math.round((neg / n) * 10000) / 100);
      expect(g.stats.percent_of_total[state.root_population_id!]).toBe(100);
      expect(g.stats.percent_of_parent[id("SSC_high")] === null).toBe(pos === 0);
    });
  });
});
