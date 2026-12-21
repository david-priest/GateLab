// STAT-2 (second code review, 2026-12-12). Files with no value in the replicate-unit column must
// not become one unit: pooled into one point per group, and in a paired chart the blank donor in
// control paired with the blank donor in treated as if they were one donor.
//
// Synthetic files D1 to D6, groups control and treated, donors B1 and B2; D5 has a blank donor
// cell and D6 none at all. Small = FSC-A below 25 (raw).

import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation } from "../../engine/models";
import { Sample } from "../../engine/sample";
import type { FcsFile } from "../../engine/fcs";
import { initialCoreState, type CoreState } from "../../store";
import { BASE_PROPORTIONS_SETTINGS, type ProportionsSettings } from "../../engine/proportionsSettings";
import { buildProportionsModel, type ProportionsSampleRef } from "../../engine/proportionsModel";
import { perUnitProps } from "../../engine/proportions";
import { proportionPanelTests } from "../../ui/ProportionsChart";

const FSC: Record<string, number[]> = {
  D1: [10, 20, 30, 40, 50],
  D2: [15, 18, 35, 45],
  D3: [12, 22, 36],
  D4: [19, 21, 41, 47],
  D5: [11, 30, 31, 32],
  D6: [14, 16, 17, 60],
};
const METADATA: Record<string, Record<string, string>> = {
  D1: { condition: "control", donor: "B1" },
  D2: { condition: "treated", donor: "B1" },
  D3: { condition: "control", donor: "B2" },
  D4: { condition: "treated", donor: "B2" },
  D5: { condition: "control", donor: "" },
  D6: { condition: "treated" },
};

function fixture() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const small = { ...newGate("Small", "rectangle", "FSC-A", "SSC-A", [[0, 0], [25, 1000]]), space: "raw" as const };
  const large = { ...newGate("Large", "rectangle", "FSC-A", "SSC-A", [[25, 0], [1000, 1000]]), space: "raw" as const };
  const smallPop = newPopulation("Small", [newGateRef(small.gate_id)], root.population_id);
  const largePop = newPopulation("Large", [newGateRef(large.gate_id)], root.population_id);
  root.children = [smallPop.population_id, largePop.population_id];
  Object.assign(state, {
    gates: { [small.gate_id]: small, [large.gate_id]: large },
    gate_order: [small.gate_id, large.gate_id],
    populations: { [root.population_id]: root, [smallPop.population_id]: smallPop, [largePop.population_id]: largePop },
    root_population_id: root.population_id,
    active_population_id: root.population_id,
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
    parent: root.population_id,
    selectedPops: [smallPop.population_id, largePop.population_id],
    groupSel: "condition",
    unitSel: "donor",
    includeUngated: false,
    valueKind: "proportion",
    plotType: "box",
    paired: true,
  };
  return { state: s, files, settings };
}

describe("STAT-2 files without a replicate-unit value", () => {
  it("files with no replicate-unit value are kept as separate units and are not paired across groups [STAT-2]", () => {
    const fx = fixture();
    const model = buildProportionsModel(fx.settings, fx.files, fx.state, METADATA, {});
    const units = perUnitProps(model.perSample, model.catLevels.length);
    // No unit spans both groups except the two recorded donors.
    const groupsOf = new Map<string, Set<string>>();
    for (const u of units) groupsOf.set(u.unit, (groupsOf.get(u.unit) ?? new Set()).add(u.group));
    const paired = [...groupsOf].filter(([, groups]) => groups.size > 1).map(([unit]) => unit).sort();
    expect(paired, `units: ${JSON.stringify(units.map((u) => `${u.unit}/${u.group}`))}`).toEqual(["B1", "B2"]);
    // The signed-rank test pairs B1 and B2 only, not D5 with D6.
    const tests = proportionPanelTests(model, [null], ["control", "treated"], "parent", { comparisons: "overall", comparisonsShow: "all", paired: true });
    const smallTest = tests.get(`p0-${model.catLevels.indexOf("Small")}`);
    expect(smallTest?.overall?.pairs ?? 0).toBe(2);
  });
});
