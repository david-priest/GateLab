// Imported comparisons in a faceted proportion chart (review finding U12): a row is drawn in a
// facet only where both of its groups have observations, a row held by more than one facet is
// drawn in none of them, the data table follows the brackets, and the count of rows drawn is of
// distinct imported rows, with "significant" only those shown, so never more than were imported.
// Synthetic donors D1 to D3 in control and treated, a CD4 category, facets day1 and day2.

import { describe, expect, it } from "vitest";
import type { SampleComposition } from "../engine/proportions";
import { proportionPanelTests, proportionTestPanels } from "./ProportionsChart";
import { importedChartTests, importedRowsDrawn, shownComparisons } from "./chart/chartComparisons";
import { importedTestsOf, readTestsTable, type ReadTestsTable } from "./chart/importedTests";
import { comparisonsDataTable } from "./plottingData";

const testsOf = (csv: string) => importedTestsOf(readTestsTable(csv, "tests.csv") as ReadTestsTable);
const tests = testsOf("category,group1,group2,p.adj\nCD4,control,treated,0.012\n");

const row = (unit: string, group: string, facet: string, cd4: number): SampleComposition => ({ unit, group, facet, catCounts: [cd4, 10 - cd4] });
const options = { comparisons: "pairwise" as const, comparisonsShow: "all" as const, paired: false, imported: { tests } };
const facets = ["day1", "day2"];
const groups = ["control", "treated"];
// day1: control D1 and treated D2. day2: control D3 only, no treated observation.
const dayTwoUntreated = { catLevels: ["CD4", "ungated"], hasFacet: true, perSample: [row("D1", "control", "day1", 4), row("D2", "treated", "day1", 6), row("D3", "control", "day2", 5)] };
// Both days hold control and treated.
const bothDaysComplete = { catLevels: ["CD4", "ungated"], hasFacet: true, perSample: [row("D1", "control", "day1", 4), row("D2", "treated", "day1", 6), row("D1", "control", "day2", 5), row("D2", "treated", "day2", 7)] };

describe("Imported comparisons in faceted charts", () => {
  it("draws the imported comparison only in the facet holding both groups", () => {
    expect(tests.rows).toHaveLength(1);
    const panels = proportionPanelTests(dayTwoUntreated, facets, groups, "parent", options);
    const day1 = shownComparisons(panels.get("p0-0")!.pairs, "all");
    const day2 = shownComparisons(panels.get("p1-0")!.pairs, "all");
    expect(day1.map((pair) => [pair.groupA, pair.groupB, pair.pAdjusted, pair.nA, pair.nB])).toEqual([["control", "treated", 0.012, 1, 1]]);
    // Treated has no observation on day2: no bracket, no p in the data table.
    expect(day2).toEqual([]);
    expect(importedRowsDrawn(panels.values(), "all")).toBe(1);
    const table = comparisonsDataTable(facets.flatMap((facet, fi) => dayTwoUntreated.catLevels.map((population, ci) => ({ population, facet, tests: panels.get(`p${fi}-${ci}`) }))), true, "Day");
    expect(table.rows.map((r) => [r[0], r[1], r[2], r[3], r[9]])).toEqual([["CD4", "day1", "control", "treated", "0.012"]]);
  });

  it("never reports more imported comparisons drawn than were imported", () => {
    const panels = proportionPanelTests(bothDaysComplete, facets, groups, "parent", options);
    expect(importedRowsDrawn(panels.values(), "all")).toBeLessThanOrEqual(tests.rows.length);
  });

  it("draws a row held by both facets in neither, and names it as left out for that reason", () => {
    const panels = proportionPanelTests(bothDaysComplete, facets, groups, "parent", options);
    expect([...panels.values()].flatMap((panel) => panel.pairs)).toEqual([]);
    expect(importedRowsDrawn(panels.values(), "all")).toBe(0);
    const placed = importedChartTests(proportionTestPanels(bothDaysComplete, facets, groups, "parent", options), tests);
    expect(placed.severalFacets.map((index) => tests.rows[index])).toEqual([{ category: "CD4", group1: "control", group2: "treated", p: 0.012 }]);
    // The chart without that row's ambiguity: one facet holds both groups, nothing is left out.
    expect(importedChartTests(proportionTestPanels(dayTwoUntreated, facets, groups, "parent", options), tests).severalFacets).toEqual([]);
  });

  it("counts a row once however many brackets it draws, and with significant only, the rows shown", () => {
    // One facet holds both groups; CD4 and ungated are named, and CD4 twice (the second row is not drawn).
    const many = testsOf("category,group1,group2,p.adj\nCD4,control,treated,0.012\nungated,control,treated,0.3\nCD4,treated,control,0.04\n");
    const panels = proportionPanelTests(dayTwoUntreated, facets, groups, "parent", { ...options, imported: { tests: many } });
    expect(importedRowsDrawn(panels.values(), "all")).toBe(2);
    expect(importedRowsDrawn(panels.values(), "significant")).toBe(1);
  });
});
