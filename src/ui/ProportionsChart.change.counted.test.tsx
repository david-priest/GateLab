// @vitest-environment jsdom
// Change from a baseline group on a population counted through a drawn gate: each donor's share at
// each later visit less its own share at the first, in percentage points or as log2 of the ratio;
// the baseline and the controls (no value there) left off the x axis; each visit's changes tested
// against 0 by the signed-rank test and Holm-adjusted over the visits; a dashed line at 0; the
// value axis titled for the change; the tests in the exported table and the legend's sentence.
// Synthetic donors D1 to D4 at d0, d7 and d28, and controls C1 and C2; nothing here is a real
// experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation, type Population } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { buildProportionsModel, defaultProportionsSettings, type ProportionsSampleRef } from "../engine/proportionsModel";
import { formatP } from "../engine/layoutChart";
import { holmAdjust, wilcoxonSignedRank } from "../engine/rankTests";
import { PROPORTIONS_SAMPLE_FACTOR, type ProportionsSettings } from "../engine/proportionsSettings";
import { log2RatioLeftOut, ProportionsChart } from "./ProportionsChart";
import { chartChangeOf, comparisonDescription } from "./chart/chartComparisons";
import { proportionsDataTable } from "./plottingData";

// Gate A holds FSC below 55, in raw units.
function tree() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const gate = newGate("A", "rectangle", "FSC-A", "SSC-A", [[0, 0], [55, 1000]]);
  const a = newPopulation("A", [newGateRef(gate.gate_id)], root.population_id);
  root.children = [a.population_id];
  const populations: Record<string, Population> = { [root.population_id]: root, [a.population_id]: a };
  Object.assign(state, { gates: { [gate.gate_id]: gate }, gate_order: [gate.gate_id], populations, root_population_id: root.population_id, active_population_id: root.population_id });
  return { state: state as CoreState, a: a.population_id };
}

// Twenty events a file, `inside` of them in A (FSC 10 to 48) and the rest outside it.
function file(id: string, inside: number): ProportionsSampleRef {
  const fsc = Array.from({ length: 20 }, (_, i) => (i < inside ? 10 + 2 * i : 60 + 2 * (i - inside)));
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: fsc.length,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(fsc), Float32Array.from(fsc.map(() => 10))],
  };
  return { id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
}

const DAYS = ["control", "d0", "d7", "d28"];
// D2 falls from d0 to d7, so the changes at d7 run below 0.
const RECIPIENTS: Record<string, Record<string, number>> = {
  D1: { d0: 4, d7: 8, d28: 12 },
  D2: { d0: 6, d7: 5, d28: 10 },
  D3: { d0: 2, d7: 7, d28: 14 },
  D4: { d0: 5, d7: 11, d28: 16 },
};
const CONTROLS: Record<string, number> = { C1: 10, C2: 13 };
const FILES = [
  ...Object.entries(CONTROLS).map(([id, inside]) => file(id, inside)),
  ...Object.keys(RECIPIENTS).flatMap((donor) => ["d0", "d7", "d28"].map((day) => file(`${donor}-${day}`, RECIPIENTS[donor][day]))),
];
const METADATA: Record<string, Record<string, string>> = {
  ...Object.fromEntries(Object.keys(CONTROLS).map((id) => [id, { person: id, visit: "control" }])),
  ...Object.fromEntries(Object.keys(RECIPIENTS).flatMap((donor) => ["d0", "d7", "d28"].map((day) => [`${donor}-${day}`, { person: donor, visit: day }]))),
};

function fixture() {
  const fx = tree();
  const settings: ProportionsSettings = {
    ...defaultProportionsSettings(FILES, fx.state, []),
    selectedPops: [fx.a],
    groupSel: "visit",
    unitSel: "person",
    plotType: "dots",
    test: true,
    summaryMark: "median",
    baselineGroup: "d0",
  };
  const model = buildProportionsModel(settings, FILES, fx.state, METADATA, {});
  const counted = Object.fromEntries(FILES.map((entry) => [entry.id, recompute(entry.sample, fx.state).populations[fx.a].event_count ?? 0]));
  return { settings, model, counted, state: fx.state };
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function draw(model: ReturnType<typeof fixture>["model"], settings: ProportionsSettings) {
  act(() =>
    root.render(
      <ProportionsChart
        plotType={settings.plotType === "lines" ? "lines" : "dots"}
        test={settings.test}
        comparisons={settings}
        unitSel={settings.unitSel}
        model={model}
        catColors={["#2f80ed"]}
        palette="paired"
        groupLevels={DAYS}
        averagePerUnit
        populations={{}}
        fonts={{ tick: 9, axis: 10, legend: 11 }}
        appearance={{ height: 200, showGrid: true, showPoints: true, paired: false, showLegend: true, pointRadius: 2 }}
        valueTitle="% of all events"
        summaryMark={settings.summaryMark}
        referenceGroups={settings.referenceGroups}
        unitTitle="person"
        baselineGroup={settings.baselineGroup}
        changeKind={settings.changeKind}
      />,
    ),
  );
}

const panel = () => host.querySelector("svg.gl-prop-panel")!;
// Each text's own words, without the tooltip a <title> inside it holds.
const texts = () => [...panel().querySelectorAll("text")].map((text) => [...text.childNodes].filter((node) => node.nodeName !== "title").map((node) => node.textContent).join(""));
const titles = (selector: string) => [...panel().querySelectorAll(selector)].map((element) => element.querySelector("title")!.textContent);

describe("Change from a baseline group on a drawn gate", () => {
  it("draws each recipient's change from d0 in percentage points, without d0 or the controls along x", () => {
    const { settings, model, counted } = fixture();
    expect(counted["D2-d7"]).toBe(5);
    draw(model, settings);
    const labels = texts();
    expect(labels).toContain("d7");
    expect(labels).toContain("d28");
    expect(labels).not.toContain("d0");
    expect(labels).not.toContain("control");
    const change = (donor: string, day: string) => ((counted[`${donor}-${day}`] - counted[`${donor}-d0`]) / 20) * 100;
    expect(change("D2", "d7")).toBeCloseTo(-5, 9);
    const points = titles("circle.gl-prop-point");
    expect(points).toHaveLength(8);
    expect(points).toContain("D2: -5.0 percentage points");
    expect(points).toContain("D1: +20.0 percentage points");
    expect(points).toContain(`D4: +${change("D4", "d28").toFixed(1)} percentage points`);
    expect(labels).toContain("Change in % of all events from d0 (percentage points)");
    // The dashed line at 0 lies between the top and the floor, D2's fall below it.
    const zero = Number(panel().querySelector("line.gl-prop-zero")!.getAttribute("y1"));
    const d2 = [...panel().querySelectorAll("circle.gl-prop-point")].find((point) => point.querySelector("title")!.textContent === "D2: -5.0 percentage points")!;
    expect(Number(d2.getAttribute("cy"))).toBeGreaterThan(zero);
    // Ticks in percentage points, without a per cent sign.
    expect(labels.some((label) => /^-\d/.test(label ?? ""))).toBe(true);
    expect(labels.some((label) => /^-?\d+%$/.test(label ?? ""))).toBe(false);
  });

  it("tests each visit's changes against 0 by the signed-rank test, Holm-adjusted over the visits", () => {
    const { settings, model, counted } = fixture();
    draw(model, settings);
    const changes = (day: string) => Object.keys(RECIPIENTS).map((donor) => (counted[`${donor}-${day}`] - counted[`${donor}-d0`]) / 20);
    const raw = ["d7", "d28"].map((day) => wilcoxonSignedRank(changes(day), changes(day).map(() => 0))!.p);
    const adjusted = holmAdjust(raw);
    const marks = [...panel().querySelectorAll(".gl-prop-change-tests text")];
    expect(marks.map((mark) => mark.querySelector("title")!.textContent!.split(":")[0])).toEqual(["Wilcoxon signed-rank, d7 against d0", "Wilcoxon signed-rank, d28 against d0"]);
    expect(marks.map((mark) => [...mark.childNodes].filter((node) => node.nodeName !== "title").map((node) => node.textContent).join(""))).toEqual(adjusted.map((p) => formatP(p!)));
    expect(marks[0].querySelector("title")!.textContent).toContain("4 pairs");
    expect(panel().querySelectorAll(".gl-prop-bracket")).toHaveLength(0);
    expect(comparisonDescription(settings, 3)).toBe(
      "Wilcoxon signed-rank test of each group's changes from d0 against 0, each person paired with its own value in d0, Holm-adjusted over the groups of each panel",
    );
  });

  it("draws log2 of each recipient's ratio to d0 on an axis of plain numbers", () => {
    const { settings, model, counted } = fixture();
    draw(model, { ...settings, changeKind: "log2ratio" });
    const ratio = Math.log2(counted["D3-d28"] / counted["D3-d0"]);
    expect(ratio).toBeCloseTo(Math.log2(7), 9);
    expect(titles("circle.gl-prop-point")).toContain(`D3: log2 ratio ${ratio.toFixed(2)}`);
    expect(texts()).toContain("log2 ratio of % of all events to d0");
    expect(texts().some((label) => /%$/.test(label ?? ""))).toBe(false);
  });

  it("joins each recipient's changes across the later visits in a line chart", () => {
    const { settings, model } = fixture();
    draw(model, { ...settings, plotType: "lines", referenceGroups: ["control"], summaryMark: "none" });
    const lines = [...panel().querySelectorAll("polyline.gl-prop-unit-line")];
    expect(lines.map((line) => line.querySelector("title")!.textContent)).toEqual(["D1", "D2", "D3", "D4"]);
    expect(lines.every((line) => line.getAttribute("points")!.split(" ").length === 2)).toBe(true);
    expect(panel().querySelectorAll("circle.gl-prop-reference")).toHaveLength(0);
  });

  it("names the units a log2 ratio leaves out for a 0 in the baseline or in their own group", () => {
    // D1 has none of A at d0 and D2 none at d7; D3 has some at both. The rest has events everywhere.
    const samples = [
      { unit: "D1", group: "d0", facet: null, catCounts: [0, 20] },
      { unit: "D1", group: "d7", facet: null, catCounts: [5, 15] },
      { unit: "D2", group: "d0", facet: null, catCounts: [4, 16] },
      { unit: "D2", group: "d7", facet: null, catCounts: [0, 20] },
      { unit: "D3", group: "d0", facet: null, catCounts: [3, 17] },
      { unit: "D3", group: "d7", facet: null, catCounts: [6, 14] },
    ];
    expect(log2RatioLeftOut(samples, ["A", "rest"], "parent", "d0")).toEqual(["A: D1 (d7)", "A: D2 (d7)"]);
    // With no 0 at either visit, none is left out.
    expect(log2RatioLeftOut(samples.filter((s) => s.unit === "D3"), ["A", "rest"], "parent", "d0")).toEqual([]);
  });

  it("says no unit has a value in the baseline, rather than drawing an empty panel, when the units do not repeat across groups", () => {
    const { settings, state } = fixture();
    // Each file its own unit: no file is in d0 and in a later visit.
    const byFile = { ...settings, unitSel: PROPORTIONS_SAMPLE_FACTOR };
    const model = buildProportionsModel(byFile, FILES, state, METADATA, {});
    draw(model, byFile);
    expect(host.querySelector("svg.gl-prop-panel")).toBeNull();
    expect(host.querySelector(".gl-prop-change-empty")!.textContent).toContain("No replicate unit has a value in d0 and in another group");
  });

  it("draws and describes no change when the replicate unit is the file", () => {
    const { settings } = fixture();
    const byFile = { ...settings, unitSel: PROPORTIONS_SAMPLE_FACTOR };
    expect(chartChangeOf(byFile)).toBeNull();
    expect(chartChangeOf(settings)).toEqual({ group: "d0", kind: "difference" });
    expect(comparisonDescription(byFile, 4)).not.toContain("changes from d0");
  });

  it("writes each visit's test against d0 in the exported table", () => {
    const { settings, model } = fixture();
    const table = proportionsDataTable(model, { group: "visit", unit: "person" }, (id) => id, false, { groups: DAYS }, "parent", {
      comparisons: "overall",
      comparisonsShow: "all",
      paired: true,
      change: { group: "d0", kind: "difference" },
    });
    // A's panel; the rest of the events is the second population.
    const rows = table.comparisons!.rows.filter((row) => row[0] === "A");
    expect(rows.map((row) => row.slice(1, 4))).toEqual([
      ["d7", "d0", "Wilcoxon signed-rank"],
      ["d28", "d0", "Wilcoxon signed-rank"],
    ]);
    expect(rows.every((row) => row[5] === 4 && row[6] === 4)).toBe(true);
    expect(settings.baselineGroup).toBe("d0");
  });
});
