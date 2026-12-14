// @vitest-environment jsdom
// The Plotting tab's note "N of the M imported comparisons are drawn in this chart" counts the rows
// the chart draws: not a row naming a line chart's reference group, which takes no part in its
// tests, nor one naming the baseline of a change or a group with no change from it, neither of
// which is along x. Synthetic files D1 to D7, donors B1 to B3, days D0, D7, D14 and ctrl; nothing
// here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { I18nProvider } from "./i18n";
import { PlottingTab } from "./PlottingTab";
import { clearPersistedTabState, restorePlottingState } from "./tabState";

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

// B1 and B2 on D0, D7 and D14; B3 a control with no D0.
const DAYS: Record<string, Record<string, string>> = {
  D1: { day: "D0", donor: "B1" },
  D2: { day: "D0", donor: "B2" },
  D3: { day: "D7", donor: "B1" },
  D4: { day: "D7", donor: "B2" },
  D5: { day: "ctrl", donor: "B3" },
  D6: { day: "D14", donor: "B1" },
  D7: { day: "D14", donor: "B2" },
};
const EVENTS: Record<string, number> = { D1: 3, D2: 4, D3: 6, D4: 8, D5: 5, D6: 7, D7: 9 };

function mount(held: Record<string, unknown>) {
  restorePlottingState({ "prop.valueKind": "proportion", "prop.proportionValue": "count", "prop.groupSel": "day", "prop.unitSel": "donor", "prop.test": true, "prop.comparisons": "overall", ...held });
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("Lymphocytes", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const fcsOf = (n: number): FcsFile => ({
    version: "FCS3.1",
    nEvents: n,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from({ length: n }, (_, i) => 10 * (i + 1)), Float32Array.from({ length: n }, (_, i) => 10 * (n - i))],
  });
  const samples = Object.keys(DAYS).map((id) => ({ id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcsOf(EVENTS[id])) }));
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={samples}
          activeSampleId="D1"
          state={state as CoreState}
          derived={recompute(samples[0].sample, state as CoreState)}
          metadata={DAYS}
          metadataColumns={[{ name: "day" }, { name: "donor" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
}

const imported = (group1: string, group2: string) => ({ file: "tests.csv", rows: [{ category: "Lymphocytes", group1, group2, p: 0.01 }] });
const note = () => [...host.querySelectorAll(".gl-prop-import-tests .gl-hint")].map((n) => n.textContent ?? "").find((text) => text.includes("imported comparisons are drawn")) ?? "";
const brackets = () => host.querySelectorAll(".gl-prop-bracket").length;

describe("The count of imported comparisons drawn", () => {
  it("line chart: counts a row naming two tested days, as drawn", () => {
    mount({ "prop.plotType": "lines", "prop.referenceGroups": ["ctrl"], "prop.importedTests": imported("D0", "D7") });
    expect(brackets()).toBe(1);
    expect(note()).toMatch(/^1 of the 1 imported comparisons are drawn/);
  });

  it("line chart: does not count a row naming a reference group, which the chart does not test or draw", () => {
    mount({ "prop.plotType": "lines", "prop.referenceGroups": ["ctrl"], "prop.importedTests": imported("ctrl", "D7") });
    expect(brackets()).toBe(0);
    expect(note()).toMatch(/^0 of the 1 imported comparisons are drawn/);
  });

  it("change from D0: does not count a row naming the baseline, which is not along x", () => {
    mount({ "prop.plotType": "box", "prop.baselineGroup": "D0", "prop.importedTests": imported("D0", "D7") });
    expect(brackets()).toBe(0);
    expect(note()).toMatch(/^0 of the 1 imported comparisons are drawn/);
  });

  it("change from D0: does not count a row naming a group with no change from D0 (ctrl has no D0)", () => {
    mount({ "prop.plotType": "box", "prop.baselineGroup": "D0", "prop.importedTests": imported("ctrl", "D7") });
    expect(brackets()).toBe(0);
    expect(note()).toMatch(/^0 of the 1 imported comparisons are drawn/);
  });

  it("change from D0: counts a row naming two changed days, as drawn", () => {
    mount({ "prop.plotType": "box", "prop.baselineGroup": "D0", "prop.importedTests": imported("D7", "D14") });
    expect(brackets()).toBe(1);
    expect(note()).toMatch(/^1 of the 1 imported comparisons are drawn/);
  });
});
