// @vitest-environment jsdom
// Where the Plotting tab draws a comparison read from a file in a chart faceted by day (review
// finding PLOT-1, case c): a facet counts for a row only where it has plotted values for both of
// the row's groups, with a change from a baseline group the units' changes. The chart, the note
// under it and the data table all place the row by placedImportedTests, so they agree.
// Synthetic files D1 to D6, donors A and B, groups control, treated and stim, days day1 and day2,
// a CD4 population; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import type { SampleComposition } from "../engine/proportions";
import { initialCoreState, recompute, type CoreState } from "../store";
import { I18nProvider } from "./i18n";
import { PlottingTab } from "./PlottingTab";
import { placedImportedTests } from "./ProportionsChart";
import { clearPersistedTabState, restorePlottingState } from "./tabState";

let root: Root;
let host: HTMLDivElement;
let exported: Blob[];
const objectUrls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearPersistedTabState();
  exported = [];
  URL.createObjectURL = (blob: Blob | MediaSource) => (exported.push(blob as Blob), "blob:test");
  URL.revokeObjectURL = () => {};
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  URL.createObjectURL = objectUrls.create;
  URL.revokeObjectURL = objectUrls.revoke;
  vi.unstubAllGlobals();
});

// day1: donor A in control, treated and stim. day2: donor B in treated and stim, no control.
const DAY2_NO_CONTROL: Record<string, Record<string, string>> = {
  D1: { condition: "control", donor: "A", day: "day1" },
  D2: { condition: "treated", donor: "A", day: "day1" },
  D3: { condition: "stim", donor: "A", day: "day1" },
  D4: { condition: "treated", donor: "B", day: "day2" },
  D5: { condition: "stim", donor: "B", day: "day2" },
};
// As above, with donor B also in control on day2: both days have changes from control.
const BOTH_DAYS_CONTROL = { ...DAY2_NO_CONTROL, D6: { condition: "control", donor: "B", day: "day2" } };

function mount(metadata: Record<string, Record<string, string>>, held: Record<string, unknown>) {
  restorePlottingState({
    "prop.valueKind": "proportion",
    "prop.plotType": "box",
    "prop.groupSel": "condition",
    "prop.unitSel": "donor",
    "prop.facetSel": "day",
    "prop.test": true,
    "prop.importedTests": { file: "tests.csv", rows: [{ category: "CD4", group1: "treated", group2: "stim", p: 0.012 }] },
    ...held,
  });
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("CD4", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: 3,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from([10, 20, 30]), Float32Array.from([30, 20, 10])],
  };
  const samples = Object.keys(metadata).map((id) => ({ id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) }));
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={samples}
          activeSampleId="D1"
          state={state as CoreState}
          derived={recompute(samples[0].sample, state as CoreState)}
          metadata={metadata}
          metadataColumns={[{ name: "condition" }, { name: "donor" }, { name: "day" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
}

const countNote = () => [...host.querySelectorAll(".gl-prop-import-tests .gl-hint")].map((note) => note.textContent ?? "").find((text) => text.includes("imported comparisons are drawn")) ?? "";
const notDrawn = () => [...host.querySelectorAll('[aria-label="Imported comparisons not drawn"] li')].map((item) => item.textContent);
// The titles of the panels that draw a bracket ("CD4 · day: day1").
const bracketPanels = () =>
  [...host.querySelectorAll(".gl-prop-panels svg.gl-prop-panel")].filter((panel) => panel.querySelector(".gl-prop-bracket")).map((panel) => panel.querySelector("text")?.textContent);
// The data table's imported rows (Population, Day, Group 1, Group 2, ..., Adjusted p), from the chart's "Export the data (CSV)".
async function tableImportedRows(): Promise<string[][]> {
  act(() => {
    host.querySelector(".gl-prop-chart")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
  });
  act(() => [...document.querySelectorAll<HTMLButtonElement>('.gl-context-menu [role="menuitem"]')].find((b) => b.textContent === "Export the data (CSV)")!.click());
  expect(exported).toHaveLength(1);
  const lines = (await exported[0].text()).split(/\r?\n/).map((line) => line.split(","));
  return lines.filter((cells) => cells.includes("Imported")).map((cells) => [cells[0], cells[1], cells[2], cells[3], cells[9]]);
}

describe("Where an imported comparison is drawn in a chart faceted by day", () => {
  it("change from control, day2 without control: drawn on day1 by the chart, the note and the table", async () => {
    mount(DAY2_NO_CONTROL, { "prop.baselineGroup": "control" });
    expect(bracketPanels()).toEqual(["CD4 · day: day1"]);
    expect(countNote()).toMatch(/^1 of the 1 imported comparisons are drawn/);
    expect(notDrawn()).toEqual([]);
    expect(await tableImportedRows()).toEqual([["CD4", "day1", "treated", "stim", "0.012"]]);
  });

  it("change from control, both days with control: changes on both days, so drawn on neither and listed", async () => {
    mount(BOTH_DAYS_CONTROL, { "prop.baselineGroup": "control" });
    expect(bracketPanels()).toEqual([]);
    expect(countNote()).toMatch(/^0 of the 1 imported comparisons are drawn/);
    expect(notDrawn()).toEqual(["CD4, treated against stim: not drawn, because more than one facet holds both of its groups."]);
    expect(await tableImportedRows()).toEqual([]);
  });

  it("no change from a baseline, day2 without control: shares of treated and stim on both days, so drawn on neither and listed", async () => {
    mount(DAY2_NO_CONTROL, {});
    expect(bracketPanels()).toEqual([]);
    expect(countNote()).toMatch(/^0 of the 1 imported comparisons are drawn/);
    expect(notDrawn()).toEqual(["CD4, treated against stim: not drawn, because more than one facet holds both of its groups."]);
    expect(await tableImportedRows()).toEqual([]);
  });
});

describe("placedImportedTests", () => {
  const row = (unit: string, group: string, facet: string, cd4: number): SampleComposition => ({ unit, group, facet, catCounts: [cd4, 10 - cd4] });
  // Donor A on day1 in control, treated and stim; donor B on day2 in treated and stim only.
  const model = { catLevels: ["CD4", "ungated"], hasFacet: true, perSample: [row("A", "control", "day1", 4), row("A", "treated", "day1", 6), row("A", "stim", "day1", 7), row("B", "treated", "day2", 5), row("B", "stim", "day2", 8)] };
  const imported = { tests: { file: "tests.csv", rows: [{ category: "CD4", group1: "treated", group2: "stim", p: 0.012 }] } };
  const facets = ["day1", "day2"];

  it("places the row on the one facet with changes for both groups", () => {
    const placed = placedImportedTests(model, facets, ["treated", "stim"], "parent", { imported, change: { group: "control", kind: "difference" } });
    expect(placed.severalFacets).toEqual([]);
    // day1's CD4 panel: treated changed by 0.6 - 0.4, stim by 0.7 - 0.4, one unit each.
    expect(placed.tests.get("p0-0")!.pairs.map((pair) => [pair.groupA, pair.groupB, pair.pAdjusted, pair.nA, pair.nB])).toEqual([["treated", "stim", 0.012, 1, 1]]);
    expect(placed.tests.get("p1-0")!.pairs).toEqual([]);
  });

  it("without a change, both facets hold shares of both groups: drawn in neither, listed", () => {
    const placed = placedImportedTests(model, facets, ["control", "treated", "stim"], "parent", { imported, change: null });
    expect(placed.severalFacets).toEqual([0]);
    expect([...placed.tests.values()].flatMap((panel) => panel.pairs)).toEqual([]);
  });
});
