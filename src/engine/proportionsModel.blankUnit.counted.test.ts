// A file with no value in the replicate-unit column is a unit of its own ("(NA)" and its file name):
// two such files are neither pooled into one unit nor paired across groups as if they were one
// donor. A missing group value stays the one group "(NA)". Small is drawn as a gate (FSC below 25,
// raw) and counted in each file. Synthetic files D1 to D8, donors B1 and B2, control and treated;
// nothing here is a real experiment.

import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "./hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation } from "./models";
import { Sample } from "./sample";
import type { FcsFile } from "./fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { BASE_PROPORTIONS_SETTINGS, type ProportionsSettings } from "./proportionsSettings";
import { buildProportionsModel, type ProportionsSampleRef } from "./proportionsModel";
import { buildCellValuesModel } from "./cellValuesModel";
import { perUnitProps } from "./proportions";
import { proportionPanelTests } from "../ui/ProportionsChart";
import { plottingColumnBy, plottingFactorLevels } from "../ui/plottingColours";

// Small (FSC below 25) of all events, counted by hand:
// D1 2/5, D2 2/4, D3 2/3, D4 2/4 (donors B1, B2); D5 1/4, D6 3/4, D7 2/2 (no donor); D8 1/3 (no condition).
const FSC: Record<string, number[]> = {
  D1: [10, 20, 30, 40, 50],
  D2: [15, 18, 35, 45],
  D3: [12, 22, 36],
  D4: [19, 21, 41, 47],
  D5: [11, 30, 31, 32],
  D6: [14, 16, 17, 60],
  D7: [13, 23],
  D8: [24, 70, 80],
};
const METADATA: Record<string, Record<string, string>> = {
  D1: { condition: "control", donor: "B1" },
  D2: { condition: "treated", donor: "B1" },
  D3: { condition: "control", donor: "B2" },
  D4: { condition: "treated", donor: "B2" },
  // Three files with no donor recorded: three unknown samples, not one donor.
  D5: { condition: "control", donor: "" },
  D6: { condition: "treated" },
  D7: { condition: "control", donor: "" },
  // No condition: the group "(NA)".
  D8: { donor: "B3" },
};

function fixture() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const small = { ...newGate("Small", "rectangle", "FSC-A", "SSC-A", [[0, 0], [25, 1000]]), space: "raw" as const };
  const large = { ...newGate("Large", "rectangle", "FSC-A", "SSC-A", [[25, 0], [1000, 1000]]), space: "raw" as const };
  const smallPop = newPopulation("Small", [newGateRef(small.gate_id)], rootPop.population_id);
  const largePop = newPopulation("Large", [newGateRef(large.gate_id)], rootPop.population_id);
  rootPop.children = [smallPop.population_id, largePop.population_id];
  Object.assign(state, {
    gates: { [small.gate_id]: small, [large.gate_id]: large },
    gate_order: [small.gate_id, large.gate_id],
    populations: { [rootPop.population_id]: rootPop, [smallPop.population_id]: smallPop, [largePop.population_id]: largePop },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const files: ProportionsSampleRef[] = Object.keys(FSC).map((id) => {
    const fsc = FSC[id];
    const fcs: FcsFile = {
      version: "FCS3.1",
      nEvents: fsc.length,
      instrument: "flow",
      keywords: {},
      spillover: null,
      channels: [
        { index: 0, name: "SSC-A", marker: null, bits: 32, range: 262144 },
        { index: 1, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      ],
      columns: [Float32Array.from(fsc.map(() => 100)), Float32Array.from(fsc)],
    };
    return { id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
  });
  const s = state as CoreState;
  const settings: ProportionsSettings = {
    ...BASE_PROPORTIONS_SETTINGS,
    files: files.map((f) => f.id),
    hierarchy: s.active_hierarchy_id,
    parent: rootPop.population_id,
    selectedPops: [smallPop.population_id, largePop.population_id],
    groupSel: "condition",
    unitSel: "donor",
    includeUngated: false,
    valueKind: "proportion",
    plotType: "box",
    paired: true,
  };
  return { state: s, files, settings, small: smallPop.population_id };
}

describe("A file with no replicate-unit value", () => {
  it("is a unit of its own: not pooled with another such file, and not paired across groups", () => {
    const fx = fixture();
    expect(fx.files.map((f) => recompute(f.sample, fx.state).populations[fx.small].event_count)).toEqual([2, 2, 2, 2, 1, 3, 2, 1]);
    const model = buildProportionsModel(fx.settings, fx.files, fx.state, METADATA, {});
    const smallAt = model.catLevels.indexOf("Small");
    const units = Object.fromEntries(perUnitProps(model.perSample, model.catLevels.length).map((u) => [`${u.unit}/${u.group}`, u.shares[smallAt]]));
    // D5 and D7 (both control, no donor) keep their own shares, 1/4 and 2/2, not one pooled 3/6.
    expect(units).toEqual({
      "B1/control": 2 / 5,
      "B1/treated": 2 / 4,
      "B2/control": 2 / 3,
      "B2/treated": 2 / 4,
      "(NA) D5.fcs/control": 1 / 4,
      "(NA) D6.fcs/treated": 3 / 4,
      "(NA) D7.fcs/control": 2 / 2,
      // A missing group value is still the group "(NA)".
      "B3/(NA)": 1 / 3,
    });
    // The signed-rank test pairs only B1 and B2.
    const tests = proportionPanelTests(model, [null], ["control", "treated"], "parent", { comparisons: "overall", comparisonsShow: "all", paired: true });
    expect(tests.get(`p0-${smallAt}`)!.overall?.pairs).toBe(2);
  });

  it("is its own unit in the statistic chart's units, the unit levels and the units' shapes", () => {
    const fx = fixture();
    const cells = buildCellValuesModel({ ...fx.settings, valueKind: "statistic", channel: "FSC-A", selectedPops: [fx.small] }, fx.files, fx.state, METADATA, { poolBy: "unit", values: "raw" });
    const pooled = Object.fromEntries(cells.violins.map((v) => [`${v.unit}/${v.group}`, v.files]));
    expect(pooled["(NA) D5.fcs/control"]).toEqual(["D5.fcs"]);
    expect(pooled["(NA) D7.fcs/control"]).toEqual(["D7.fcs"]);
    expect(Object.keys(pooled)).not.toContain("(NA)/control");
    const levels = plottingFactorLevels(fx.settings, "donor", fx.files, METADATA, undefined, true);
    expect(levels).toEqual(["B1", "B2", "(NA) D5.fcs", "(NA) D6.fcs", "(NA) D7.fcs", "B3"]);
    // As a group, a missing value stays one level.
    expect(plottingFactorLevels(fx.settings, "condition", fx.files, METADATA)).toEqual(["control", "treated", "(NA)"]);
    const shapes = plottingColumnBy(fx.settings, "unit", "condition", fx.files, METADATA);
    expect(shapes.byKey.get("(NA) D5.fcs")).toBe("control");
    expect(shapes.byKey.get("(NA) D6.fcs")).toBe("treated");
  });
});
