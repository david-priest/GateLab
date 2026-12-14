// @vitest-environment jsdom
// With "Change from" a baseline group, the chart's table (shown under the chart and exported as
// CSV) gives in its unit column each replicate unit's change from its own baseline value, as the
// boxplot draws it, not the unit's share; with the rank test off as well as on. Small is drawn as a
// gate (FSC below 25, raw) and counted in each file. Synthetic files D1 to D4, donors B1 and B2,
// control and treated; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { BASE_PROPORTIONS_SETTINGS, type ProportionsSettings } from "../engine/proportionsSettings";
import { buildProportionsModel, type ProportionsSampleRef } from "../engine/proportionsModel";
import { proportionsDataTable } from "./plottingData";
import { chartUnitRows } from "./ProportionsChart";
import { I18nProvider } from "./i18n";
import { PlottingTab } from "./PlottingTab";
import { clearPersistedTabState, writeProportionsSettings } from "./tabState";

// Small / all events per file, counted by hand from FSC below 25:
// D1 (B1, control) 2/5 = 40 %; D2 (B1, treated) 2/4 = 50 %;
// D3 (B2, control) 2/3 = 66.667 %; D4 (B2, treated) 2/4 = 50 %.
const FSC: Record<string, number[]> = { D1: [10, 20, 30, 40, 50], D2: [15, 18, 35, 45], D3: [12, 22, 36], D4: [19, 21, 41, 47] };
const METADATA = {
  D1: { condition: "control", donor: "B1" },
  D2: { condition: "treated", donor: "B1" },
  D3: { condition: "control", donor: "B2" },
  D4: { condition: "treated", donor: "B2" },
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
  const files: ProportionsSampleRef[] = ["D1", "D2", "D3", "D4"].map((id) => {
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
    baselineGroup: "control",
  };
  return { state: s, files, settings, small: smallPop.population_id };
}

const cell = (table: { header: string[]; rows: (string | number)[][] }, donor: string, group: string, population: string) => {
  const at = (name: string) => table.header.indexOf(name);
  return table.rows.find((r) => r[at("donor")] === donor && r[at("condition")] === group && r[at("Population")] === population)!.at(-1);
};

describe("The chart's table under a change from a baseline group", () => {
  it("gives each donor's drawn change in percentage points as its unit value, and none in the baseline's rows", () => {
    const fx = fixture();
    // The gate counted in each file: 2 of 5, 2 of 4, 2 of 3, 2 of 4.
    expect(fx.files.map((f) => recompute(f.sample, fx.state).populations[fx.small].event_count)).toEqual([2, 2, 2, 2]);
    const model = buildProportionsModel(fx.settings, fx.files, fx.state, METADATA, {});
    const change = { group: "control", kind: "difference" as const };
    // What the boxplot draws: B1 50 - 40 = +10 points; B2 50 - 66.667 = -16.667 points.
    const drawn = chartUnitRows(model.perSample, model.catLevels.length, "parent", change);
    const smallAt = model.catLevels.indexOf("Small");
    expect(Object.fromEntries(drawn.map((u) => [u.unit, u.shares[smallAt] * 100]))).toEqual({ B1: expect.closeTo(10, 6), B2: expect.closeTo(-16.6667, 3) });

    const table = proportionsDataTable(model, { group: "condition", unit: "donor" }, (id) => `${id}.fcs`, false, {}, "parent", undefined, change);
    expect(table.header.at(-1)).toBe("Unit change from control in percent, percentage points (boxplot)");
    expect(Number(cell(table, "B1", "treated", "Small"))).toBeCloseTo(10, 4);
    expect(Number(cell(table, "B2", "treated", "Small"))).toBeCloseTo(-16.6667, 3);
    // Large is the rest: 60 to 50 and 33.333 to 50.
    expect(Number(cell(table, "B1", "treated", "Large"))).toBeCloseTo(-10, 4);
    expect(Number(cell(table, "B2", "treated", "Large"))).toBeCloseTo(16.6667, 3);
    // The baseline is not along x: no change of its own.
    expect(cell(table, "B1", "control", "Small")).toBe("");
    // The share columns are unchanged: D2's whole percent is still 50.
    expect(Number(table.rows.find((r) => r[0] === "B1" && r[1] === "treated" && r[2] === "Small")![table.header.indexOf("Whole percent (boxplot)")])).toBeCloseTo(50, 6);
  });

  it("gives the log2 ratio to the baseline as drawn, and follows the change the tests carry", () => {
    const fx = fixture();
    const model = buildProportionsModel(fx.settings, fx.files, fx.state, METADATA, {});
    const log2 = proportionsDataTable(model, { group: "condition", unit: "donor" }, (id) => `${id}.fcs`, false, {}, "parent", undefined, { group: "control", kind: "log2ratio" });
    expect(log2.header.at(-1)).toBe("Unit log2 ratio to control (boxplot)");
    expect(Number(cell(log2, "B1", "treated", "Small"))).toBeCloseTo(Math.log2(50 / 40), 5);
    expect(Number(cell(log2, "B2", "treated", "Small"))).toBeCloseTo(Math.log2(50 / (200 / 3)), 5);
    // With the tests on, the change they carry is the chart's.
    const tested = proportionsDataTable(model, { group: "condition", unit: "donor" }, (id) => `${id}.fcs`, false, {}, "parent", {
      comparisons: "overall",
      comparisonsShow: "all",
      paired: true,
      change: { group: "control", kind: "difference" },
    });
    expect(Number(cell(tested, "B2", "treated", "Small"))).toBeCloseTo(-16.6667, 3);
    // Without a change the column is the share, as before.
    const plain = proportionsDataTable(model, { group: "condition", unit: "donor" }, (id) => `${id}.fcs`, false, {}, "parent");
    expect(plain.header.at(-1)).toBe("Unit percent (boxplot)");
    expect(Number(cell(plain, "B2", "control", "Small"))).toBeCloseTo(66.6667, 3);
  });
});

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearPersistedTabState();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("The Plotting tab's table under a change, the rank test off", () => {
  it("shows each donor's change from control in the unit column", () => {
    const fx = fixture();
    writeProportionsSettings({ ...fx.settings, test: false });
    act(() =>
      root.render(
        <I18nProvider>
          <PlottingTab
            samples={fx.files}
            activeSampleId="D1"
            state={fx.state}
            derived={recompute(fx.files[0].sample, fx.state)}
            metadata={METADATA}
            metadataColumns={[{ name: "condition" }, { name: "donor" }]}
            divisionProfiles={{}}
            dataRevisionKey="r1"
          />
        </I18nProvider>,
      ),
    );
    const fold = host.querySelector<HTMLDetailsElement>("details.gl-plotting-data")!;
    act(() => {
      fold.open = true;
      fold.dispatchEvent(new Event("toggle"));
    });
    const table = host.querySelector(".gl-plotting-data table")!;
    const header = [...table.querySelectorAll("th")].map((th) => th.textContent ?? "");
    expect(header.at(-1)).toBe("Unit change from control in percent, percentage points (boxplot)");
    const rows = [...table.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((td) => td.textContent ?? ""));
    const value = (donor: string, population: string) => rows.find((r) => r[header.indexOf("donor")] === donor && r[header.indexOf("condition")] === "treated" && r[header.indexOf("Population")] === population)!.at(-1);
    expect(Number(value("B1", "Small"))).toBeCloseTo(10, 4);
    expect(Number(value("B2", "Small"))).toBeCloseTo(-16.6667, 3);
  });
});
