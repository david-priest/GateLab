// The chart options added together (p values adjusted over the chart, imported tests, lines and
// donuts, reference groups, a summary mark, a baseline group, point shapes, group blocks, bar
// counts and a category source), saved with a Plotting chart and with its Layout block, against a
// gate drawn and counted: each is kept on a reload, an older save without them loads with none, a
// value they do not take is refused, and the gate's shares in the chart's model are what they were
// without them. Synthetic files, donors D1 to D3 at d0, d7 and d28; nothing here is a real
// experiment.

import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "./hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation, type Population } from "./models";
import { Sample } from "./sample";
import type { FcsFile } from "./fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import {
  BASE_PROPORTIONS_SETTINGS,
  CHART_OPTION_KEYS,
  consistentPlotType,
  normalizeCategorySource,
  normalizeImportedTests,
  normalizeProportionsSettings,
  PLOT_TYPES_BY_VALUE,
  type ProportionsSettings,
} from "./proportionsSettings";
import { buildProportionsModel, defaultProportionsSettings, type ProportionsSampleRef } from "./proportionsModel";
import { computeBoxes, perUnitProps } from "./proportions";
import { createLayoutSheet, normalizeLayoutWorkspace, type LayoutProportionsRecipe } from "./layout";

// Gate A holds FSC below 55, in raw units.
function tree() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const gate = newGate("A", "rectangle", "FSC-A", "SSC-A", [[0, 0], [55, 1000]]);
  const a = newPopulation("A", [newGateRef(gate.gate_id)], root.population_id);
  root.children = [a.population_id];
  const populations: Record<string, Population> = { [root.population_id]: root, [a.population_id]: a };
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations,
    root_population_id: root.population_id,
    active_population_id: root.population_id,
  });
  return { state: state as CoreState, a: a.population_id };
}

// Ten events a file, `inside` of them in A (FSC 10 to 28) and the rest outside it (FSC 60 to 78).
function file(id: string, inside: number): ProportionsSampleRef {
  const fsc = Array.from({ length: 10 }, (_, i) => (i < inside ? 10 + 2 * i : 60 + 2 * (i - inside)));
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

const INSIDE: Record<string, Record<string, number>> = {
  D1: { d0: 2, d7: 5, d28: 9 },
  D2: { d0: 3, d7: 6, d28: 8 },
  D3: { d0: 1, d7: 4, d28: 7 },
};
const DAYS = ["d0", "d7", "d28"];
const FILES = Object.keys(INSIDE).flatMap((donor) => DAYS.map((day) => file(`${donor}-${day}`, INSIDE[donor][day])));
const METADATA = Object.fromEntries(Object.keys(INSIDE).flatMap((donor) => DAYS.map((day) => [`${donor}-${day}`, { donor, day, phase: day === "d0" ? "before" : "after" }])));

const OPTIONS = {
  pAdjust: "chart",
  importedTests: { file: "tests.csv", rows: [{ category: "A", group1: "d0", group2: "d28", p: 0.004 }] },
  referenceGroups: ["d0"],
  summaryMark: "median",
  baselineGroup: "d0",
  changeKind: "log2ratio",
  shapeSel: "donor",
  groupBlockSel: "phase",
  barCounts: true,
  countFloor: 500,
  categorySource: { kind: "source", id: "run-1", level: "12", grouping: "named", order: "rows" },
} satisfies Partial<ProportionsSettings>;

function fixture() {
  const fx = tree();
  const settings: ProportionsSettings = {
    ...defaultProportionsSettings(FILES, fx.state, []),
    selectedPops: [fx.a],
    groupSel: "day",
    unitSel: "donor",
    valueKind: "proportion",
    plotType: "lines",
    test: true,
  };
  return { ...fx, settings };
}

describe("Chart options, saved with a Plotting chart and its Layout block", () => {
  it("are absent by default and for an older save, kept when saved, and refused when invalid", () => {
    for (const key of CHART_OPTION_KEYS) expect(key in BASE_PROPORTIONS_SETTINGS).toBe(false);
    const older = fixture().settings;
    const loaded = normalizeProportionsSettings(JSON.parse(JSON.stringify(older)));
    for (const key of CHART_OPTION_KEYS) expect(key in loaded).toBe(false);
    const kept = normalizeProportionsSettings(JSON.parse(JSON.stringify({ ...older, ...OPTIONS })));
    for (const key of CHART_OPTION_KEYS) expect(kept[key]).toEqual(OPTIONS[key]);
    const refused = normalizeProportionsSettings({
      ...older,
      pAdjust: "global",
      importedTests: { file: "tests.csv", rows: [{ category: "A", group1: "d0", group2: "d28", p: 1.5 }, { category: "A", group1: "d0", p: 0.1 }] },
      referenceGroups: ["d0", 7],
      summaryMark: "mode",
      baselineGroup: 0,
      changeKind: "ratio",
      shapeSel: ["donor"],
      groupBlockSel: null,
      barCounts: "yes",
      countFloor: -3,
      categorySource: { kind: "source", id: "", level: "12", grouping: "", order: "" },
    });
    for (const key of CHART_OPTION_KEYS) expect(key in refused).toBe(false);
    // A default value saved is the option's absence; it replaces a default that held the option.
    const cleared = normalizeProportionsSettings({ pAdjust: "panel", summaryMark: "mean", baselineGroup: "", changeKind: "difference", barCounts: false, countFloor: 0 }, kept);
    for (const key of ["pAdjust", "baselineGroup", "changeKind", "barCounts", "countFloor"] as const) expect(key in cleared).toBe(false);
    expect(cleared.summaryMark).toBe("mean");
    expect(cleared.importedTests).toEqual(OPTIONS.importedTests);
  });

  it("draws lines and donuts as proportion charts only", () => {
    expect(PLOT_TYPES_BY_VALUE.proportion).toEqual(["stacked", "box", "bar", "dots", "lines", "donut"]);
    const base = fixture().settings;
    expect(consistentPlotType({ ...base, plotType: "lines" }).plotType).toBe("lines");
    expect(consistentPlotType({ ...base, plotType: "donut" }).plotType).toBe("donut");
    expect(consistentPlotType({ ...base, valueKind: "statistic", plotType: "lines" }).plotType).toBe("box");
    expect(normalizeProportionsSettings({ ...base, valueKind: "cells", plotType: "donut" }).plotType).toBe("violin");
  });

  it("keeps imported rows that name a category, two groups and an adjusted p, and a source with a kind and an id", () => {
    expect(normalizeImportedTests({ file: "da.tsv", rows: [{ category: "A", group1: "d0", group2: "d7", p: 0 }, { category: "A", group1: "d0", group2: "d28", p: Number.NaN }] }))
      .toEqual({ file: "da.tsv", rows: [{ category: "A", group1: "d0", group2: "d7", p: 0 }] });
    expect(normalizeImportedTests({ file: "da.tsv", rows: [] })).toBeNull();
    expect(normalizeImportedTests({ rows: [{ category: "A", group1: "d0", group2: "d7", p: 0.2 }] })).toBeNull();
    expect(normalizeCategorySource({ kind: "source", id: "run-1", level: "", grouping: "", order: "" })).toEqual({ kind: "source", id: "run-1", level: "", grouping: "", order: "" });
    expect(normalizeCategorySource({ kind: "", id: "run-1", level: "", grouping: "", order: "" })).toBeNull();
  });

  it("keeps a block's options over a save and reload, and the gate's counted shares are the chart's with or without them", () => {
    const fx = fixture();
    const withOptions = { ...fx.settings, ...OPTIONS } as ProportionsSettings;
    const sheet = createLayoutSheet("S");
    sheet.items = [
      { id: "on", x: 57, y: 57, width: 300, height: 300, z: 0, recipe: { kind: "proportions", settings: withOptions } },
      { id: "older", x: 57, y: 400, width: 300, height: 300, z: 1, recipe: { kind: "proportions", settings: fx.settings } },
    ];
    const saved = normalizeLayoutWorkspace(JSON.parse(JSON.stringify({ version: 2, activeSheetId: sheet.id, sheets: [sheet] })));
    const [on, old] = saved.sheets[0].items.map((item) => (item.recipe as LayoutProportionsRecipe).settings);
    for (const key of CHART_OPTION_KEYS) expect(on[key]).toEqual(OPTIONS[key]);
    const withoutOptions = { ...on } as Record<string, unknown>;
    for (const key of CHART_OPTION_KEYS) delete withoutOptions[key];
    expect(old).toEqual(withoutOptions);

    // The gate counted in each file is the share each donor holds on each day, with or without the options.
    const counted = FILES.map((entry) => recompute(entry.sample, fx.state).populations[fx.a].event_count);
    expect(counted).toEqual([2, 5, 9, 3, 6, 8, 1, 4, 7]);
    const shares = (settings: ProportionsSettings) => {
      const model = buildProportionsModel(settings, FILES, fx.state, METADATA, {});
      const boxes = computeBoxes(perUnitProps(model.perSample, model.catLevels.length, settings.proportionValue), model.catLevels.length, false).filter((box) => box.cat === 0);
      return DAYS.map((day) => {
        const box = boxes.find((candidate) => candidate.group === day)!;
        return box.units.map((unit, i) => `${unit} ${Math.round(box.values[i] * 100)}`).sort();
      });
    };
    expect(shares(on)).toEqual([["D1 20", "D2 30", "D3 10"], ["D1 50", "D2 60", "D3 40"], ["D1 90", "D2 80", "D3 70"]]);
    expect(shares(old)).toEqual(shares(on));
  });
});
