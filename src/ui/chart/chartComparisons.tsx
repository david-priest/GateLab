// chartComparisons.tsx — the rank tests a Plotting chart draws between the groups of a panel: the
// overall test written above the plot, and with pairwise comparisons on, every pair of groups as a
// bracket with its Holm-adjusted p (as R's pairwise.wilcox.test). Where the chart joins each unit
// across groups, a pair is tested by the Wilcoxon signed-rank test on the units in both groups.
// The tests are the engine's (layoutChart, rankTests); this module chooses them, stacks the
// brackets and draws them, and says in words what is tested. Set to, every p of a chart's panels is
// adjusted together by Benjamini–Hochberg, as differential abundance tests adjust over clusters;
// with tests read from a file, those are drawn as given in place of the chart's own.

import { formatP, kruskalWallis, wilcoxonRankSum } from "../../engine/layoutChart";
import { SAMPLE_ID_FIELD } from "../../engine/metadata";
import { holmAdjust, pairwiseWilcoxon, wilcoxonSignedRank } from "../../engine/rankTests";
import { PROPORTIONS_NO_FACTOR, PROPORTIONS_SAMPLE_FACTOR, type ImportedTests, type ProportionsSettings } from "../../engine/proportionsSettings";
import type { ChartPanelLayout } from "./chartLayout";
import { isCompositionChart } from "./compositionChart";

/** The settings the comparisons follow; `paired` is whether the chart joins each unit across groups. */
export interface ComparisonOptions {
  comparisons: ProportionsSettings["comparisons"];
  comparisonsShow: ProportionsSettings["comparisonsShow"];
  paired: boolean;
  /** "chart": every p of the chart's panels adjusted together by Benjamini–Hochberg; absent or "panel", each panel's own. */
  pAdjust?: ProportionsSettings["pAdjust"];
  /** Tests read from a file, drawn as given in place of the chart's own. */
  imported?: ImportedTestsUse;
  /** Groups that take no part in the tests: a line chart's reference groups. */
  untested?: readonly string[];
  /** Each unit's change from its own value in a baseline group: each group's changes are then tested against 0. */
  change?: ChartChange;
}

/** A chart's values as each replicate unit's change from its own value in `group`. */
export interface ChartChange {
  group: string;
  kind: "difference" | "log2ratio";
}

/** A group's changes from the baseline tested against 0 (the signed-rank test of the unit's two values). */
export interface GroupChangeTest {
  /** The group's slot along x. */
  slot: number;
  group: string;
  baseline: string;
  statistic: number | null;
  p: number | null;
  /** Holm-adjusted over the panel's groups, or Benjamini–Hochberg over the chart's. */
  pAdjusted: number | null;
  adjustment?: "chart";
  /** The units with a value in both. */
  n: number;
}

/** Imported tests and, for each category in the chart's order, the names a row may give it besides its label. */
export interface ImportedTestsUse {
  tests: ImportedTests;
  categoryKeys?: readonly (readonly string[])[];
}

/** The options a chart's settings give its tests. */
export function comparisonOptionsOf(
  settings: Pick<ProportionsSettings, "comparisons" | "comparisonsShow" | "pAdjust" | "importedTests" | "plotType" | "referenceGroups"> & Partial<Pick<ProportionsSettings, "valueKind" | "baselineGroup" | "changeKind" | "unitSel">>,
  paired: boolean,
  categoryKeys?: readonly (readonly string[])[],
): ComparisonOptions {
  return {
    comparisons: settings.comparisons,
    comparisonsShow: settings.comparisonsShow,
    paired,
    ...(settings.pAdjust === "chart" ? { pAdjust: "chart" as const } : {}),
    ...(settings.importedTests ? { imported: { tests: settings.importedTests, ...(categoryKeys ? { categoryKeys } : {}) } } : {}),
    ...(settings.plotType === "lines" && settings.referenceGroups?.length ? { untested: settings.referenceGroups } : {}),
    ...(chartChangeOf(settings) ? { change: chartChangeOf(settings)! } : {}),
  };
}

/**
 * The change a chart's settings draw: from its baseline group, for a boxplot, bars, points or lines
 * of proportions whose replicate unit is a metadata column (a file is in one group, so nothing
 * pairs with the baseline when each file is its own unit).
 */
export function chartChangeOf(settings: Partial<Pick<ProportionsSettings, "valueKind" | "plotType" | "baselineGroup" | "changeKind" | "unitSel">>): ChartChange | null {
  if (!settings.baselineGroup || (settings.valueKind !== undefined && settings.valueKind !== "proportion") || isCompositionChart(settings.plotType)) return null;
  if (settings.unitSel === PROPORTIONS_SAMPLE_FACTOR || settings.unitSel === PROPORTIONS_NO_FACTOR) return null;
  return { group: settings.baselineGroup, kind: settings.changeKind ?? "difference" };
}

/** A test written above a panel's plot. */
export interface PanelOverallTest {
  name: "Wilcoxon rank-sum" | "Kruskal–Wallis" | "Wilcoxon signed-rank";
  statistic: number;
  p: number;
  label: string;
  /** For the signed-rank test, the units in both groups. */
  pairs?: number;
  /** Adjusted over the chart's panels by Benjamini–Hochberg, when the chart adjusts so; `label` then gives it. */
  pAdjusted?: number;
}

/** A comparison of two groups of a panel, by their slots along x. */
export interface PanelComparison {
  /** The slots compared, a < b. */
  a: number;
  b: number;
  groupA: string;
  groupB: string;
  test: "Wilcoxon rank-sum" | "Wilcoxon signed-rank" | "Imported";
  /** U of group a against group b for the rank-sum test, V of the differences a − b for the signed-rank test; null when not tested. */
  statistic: number | null;
  p: number | null;
  /** Holm-adjusted over the panel's pairs tested (with two groups, p itself), Benjamini–Hochberg-adjusted over the chart's, or as imported. */
  pAdjusted: number | null;
  /**
   * For a pair tested, the number of the panel's pairs the Holm adjustment was made over: those
   * with a p, which is fewer than k(k − 1)/2 where a pair could not be tested.
   */
  adjustedOver?: number;
  /** How `pAdjusted` was made; absent, Holm over the panel's pairs. */
  adjustment?: "chart" | "imported";
  /** For an imported comparison, the file it was read from. */
  source?: string;
  /** For an imported comparison, the index of the row it was read from among the imported rows. */
  row?: number;
  /** The values of each group compared; for the signed-rank test, both are the units in both groups. */
  nA: number;
  nB: number;
  /** For the signed-rank test, the units in both groups; null for the rank-sum test. */
  pairs: number | null;
}

export interface PanelTests {
  overall: PanelOverallTest | null;
  pairs: PanelComparison[];
  /** With a change from a baseline, each group's changes against 0. */
  perGroup?: GroupChangeTest[];
}

/** A slot along a panel's x axis: its group and each replicate unit's value there. */
export interface ComparisonSlot {
  label: string;
  values: readonly { unit: string; value: number }[];
}

/**
 * Whether a chart's test is paired: a proportion boxplot that joins each unit across its groups,
 * or a line chart, which always does, units not being files.
 */
export function comparisonPaired(settings: Pick<ProportionsSettings, "valueKind" | "plotType" | "paired" | "unitSel">): boolean {
  const joined = (settings.plotType === "box" && settings.paired) || settings.plotType === "lines";
  return settings.valueKind === "proportion" && joined && settings.unitSel !== PROPORTIONS_SAMPLE_FACTOR && settings.unitSel !== PROPORTIONS_NO_FACTOR;
}

/** The units in both groups, in the first group's order, with their two values. */
function matched(a: ComparisonSlot, b: ComparisonSlot): { x: number[]; y: number[] } {
  const other = new Map<string, number>();
  for (const entry of b.values) if (!other.has(entry.unit)) other.set(entry.unit, entry.value);
  const seen = new Set<string>();
  const x: number[] = [];
  const y: number[] = [];
  for (const entry of a.values) {
    if (seen.has(entry.unit) || !other.has(entry.unit)) continue;
    seen.add(entry.unit);
    x.push(entry.value);
    y.push(other.get(entry.unit)!);
  }
  return { x, y };
}

/**
 * A panel's tests. Overall: the rank-sum test for two groups and Kruskal–Wallis for more, as
 * testGroups, or paired, the signed-rank test for two groups. Pairwise: with two groups one
 * bracket and no line; with more, the Kruskal–Wallis line and a bracket for every pair, or paired,
 * a signed-rank test for every pair, Holm-adjusted, and no line (there is no paired overall test
 * here). A slot without values takes no part.
 */
export function panelTests(slots: readonly ComparisonSlot[], options: ComparisonOptions): PanelTests {
  const filled = slots.map((slot, index) => ({ slot, index })).filter((entry) => entry.slot.values.length > 0);
  const values = filled.map((entry) => entry.slot.values.map((v) => v.value));
  const k = filled.length;
  const signedRank = (i: number, j: number) => {
    const { x, y } = matched(filled[i].slot, filled[j].slot);
    return { pairs: x.length, test: wilcoxonSignedRank(x, y) };
  };
  if (options.comparisons !== "pairwise") {
    if (k === 2 && options.paired) {
      const { pairs, test } = signedRank(0, 1);
      return { overall: test ? { name: test.name, statistic: test.statistic, p: test.p, label: test.label, pairs } : null, pairs: [] };
    }
    const overall = k === 2 ? wilcoxonRankSum(values[0], values[1]) : k > 2 ? kruskalWallis(values) : null;
    return { overall, pairs: [] };
  }
  const pairs: PanelComparison[] = [];
  if (options.paired) {
    for (let i = 0; i < k; i++)
      for (let j = i + 1; j < k; j++) {
        const { pairs: n, test } = signedRank(i, j);
        pairs.push({ a: filled[i].index, b: filled[j].index, groupA: filled[i].slot.label, groupB: filled[j].slot.label, test: "Wilcoxon signed-rank", statistic: test?.statistic ?? null, p: test?.p ?? null, pAdjusted: null, nA: n, nB: n, pairs: n });
      }
    const adjusted = holmAdjust(pairs.map((pair) => pair.p));
    pairs.forEach((pair, i) => (pair.pAdjusted = adjusted[i]));
    return { overall: null, pairs: withAdjustedOver(pairs) };
  }
  for (const pair of pairwiseWilcoxon(values)) {
    pairs.push({ a: filled[pair.a].index, b: filled[pair.b].index, groupA: filled[pair.a].slot.label, groupB: filled[pair.b].slot.label, test: "Wilcoxon rank-sum", statistic: pair.statistic, p: pair.p, pAdjusted: pair.pAdjusted, nA: values[pair.a].length, nB: values[pair.b].length, pairs: null });
  }
  return { overall: k > 2 ? kruskalWallis(values) : null, pairs: withAdjustedOver(pairs) };
}

/** The pairs with the number Holm adjusted over (holmAdjust counts the pairs with a p) set on each pair tested. */
function withAdjustedOver(pairs: PanelComparison[]): PanelComparison[] {
  const n = pairs.filter((pair) => pair.p !== null && Number.isFinite(pair.p)).length;
  for (const pair of pairs) if (pair.p !== null && Number.isFinite(pair.p)) pair.adjustedOver = n;
  return pairs;
}

/** For each panel with a pair tested, the number of pairs its Holm adjustment was made over. */
export function pairsAdjustedOver(panels: Iterable<readonly PanelComparison[]>): number[] {
  const out: number[] = [];
  for (const pairs of panels) {
    const n = pairs.find((pair) => pair.adjustedOver !== undefined)?.adjustedOver;
    if (n !== undefined) out.push(n);
  }
  return out;
}

/**
 * Benjamini–Hochberg adjusted p values, as R's p.adjust(p, "BH"): over the p values given, nulls
 * and values that are not numbers left out and returned as null.
 */
export function bhAdjust(p: readonly (number | null)[]): (number | null)[] {
  const out: (number | null)[] = p.map(() => null);
  const tested = p.flatMap((value, index) => (value !== null && Number.isFinite(value) ? [{ value, index }] : []));
  const n = tested.length;
  let smallest = 1;
  [...tested].sort((a, b) => b.value - a.value).forEach(({ value, index }, k) => {
    smallest = Math.min(smallest, (n / (n - k)) * value);
    out[index] = smallest;
  });
  return out;
}

/**
 * A chart's tests with every p adjusted together over its panels by Benjamini–Hochberg: the
 * overall tests over the panels, and the pairs over every panel's pairs.
 */
export function adjustedOverChart(tests: ReadonlyMap<string, PanelTests>): Map<string, PanelTests> {
  const entries = [...tests];
  const perGroup = entries.flatMap(([, panel]) => panel.perGroup ?? []);
  const perGroupAdjusted = bhAdjust(perGroup.map((test) => test.p));
  const adjustedGroup = new Map(perGroup.map((test, i) => [test, perGroupAdjusted[i]]));
  const overall = bhAdjust(entries.map(([, panel]) => panel.overall?.p ?? null));
  const pairs = entries.flatMap(([, panel]) => panel.pairs);
  const pairsAdjusted = bhAdjust(pairs.map((pair) => pair.p));
  const adjustedPair = new Map(pairs.map((pair, i) => [pair, pairsAdjusted[i]]));
  return new Map(entries.map(([key, panel], i) => {
    const q = overall[i];
    return [key, {
      overall: panel.overall && q !== null ? { ...panel.overall, pAdjusted: q, label: `${panel.overall.name}, adjusted ${formatP(q)}` } : panel.overall,
      pairs: panel.pairs.map((pair) => ({ ...pair, pAdjusted: adjustedPair.get(pair) ?? null, adjustment: "chart" as const })),
      ...(panel.perGroup ? { perGroup: panel.perGroup.map((test) => ({ ...test, pAdjusted: adjustedGroup.get(test) ?? null, adjustment: "chart" as const })) } : {}),
    }];
  }));
}

/**
 * A panel's tests of each group's changes from the baseline against 0: the Wilcoxon signed-rank
 * test of each unit's change (its two values' difference, or their log ratio), Holm-adjusted over
 * the panel's groups. A group with fewer than two units changed is not tested.
 */
export function changePanelTests(slots: readonly ComparisonSlot[], baseline: string): PanelTests {
  const perGroup: GroupChangeTest[] = [];
  slots.forEach((slot, index) => {
    if (!slot.values.length) return;
    const values = slot.values.map((entry) => entry.value);
    const test = wilcoxonSignedRank(values, values.map(() => 0));
    perGroup.push({ slot: index, group: slot.label, baseline, statistic: test?.statistic ?? null, p: test?.p ?? null, pAdjusted: null, n: values.length });
  });
  const adjusted = holmAdjust(perGroup.map((test) => test.p));
  perGroup.forEach((test, i) => (test.pAdjusted = adjusted[i]));
  return { overall: null, pairs: [], perGroup };
}

/** A per-group change test's tooltip: the test, the group against its baseline, V, p, adjusted p, and n. */
export function changeTestTooltip(test: GroupChangeTest, on: string): string {
  const how = test.adjustment === "chart" ? "Benjamini–Hochberg-adjusted over the chart's groups" : "Holm-adjusted over the panel's groups";
  const p = test.p === null ? "not tested (fewer than two units changed)" : `V = ${test.statistic}, ${formatP(test.p)}, ${how} ${formatP(test.pAdjusted ?? test.p)}`;
  return `Wilcoxon signed-rank, ${test.group} against ${test.baseline}: ${p}, ${test.n} ${test.n === 1 ? "pair" : "pairs"}, on ${on}`;
}

/** A name as a row and a chart compare it: trimmed, without regard to case. */
function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** A panel of a chart as imported comparisons are placed in it: its key, its facet's index, its slots and the names its category goes by. */
export interface ImportedTestsPanel {
  key: string;
  facet: number;
  slots: readonly ComparisonSlot[];
  /** The category's label and any other name a row may give it. */
  keys: readonly string[];
}

/** A chart's imported comparisons by panel key, and the rows drawn in no panel because more than one facet holds both of their groups. */
export interface ImportedChartTests {
  tests: Map<string, PanelTests>;
  /** Indices of the imported rows left out because two or more facets hold observations of both groups. */
  severalFacets: number[];
}

/**
 * A chart's imported comparisons, each drawn with the p it was imported with. A row is drawn in a
 * panel whose category it names (its label or one of `keys`) and where both of its groups have
 * observations. A row has no facet, so it is drawn only where exactly one facet holds both
 * groups; where more than one does, it is drawn in none of them and listed in `severalFacets`.
 */
export function importedChartTests(panels: readonly ImportedTestsPanel[], imported: ImportedTests): ImportedChartTests {
  const pairsOf = new Map<string, PanelComparison[]>(panels.map((panel) => [panel.key, []]));
  const severalFacets: number[] = [];
  imported.rows.forEach((row, index) => {
    const places: { panel: ImportedTestsPanel; a: number; b: number }[] = [];
    for (const panel of panels) {
      if (!panel.keys.some((key) => sameName(key, row.category))) continue;
      const slotOf = (group: string) => panel.slots.findIndex((slot) => slot.values.length > 0 && sameName(slot.label, group));
      const i = slotOf(row.group1);
      const j = slotOf(row.group2);
      if (i < 0 || j < 0 || i === j) continue;
      places.push({ panel, a: Math.min(i, j), b: Math.max(i, j) });
    }
    if (new Set(places.map((place) => place.panel.facet)).size > 1) {
      severalFacets.push(index);
      return;
    }
    for (const { panel, a, b } of places) {
      const pairs = pairsOf.get(panel.key)!;
      if (pairs.some((pair) => pair.a === a && pair.b === b)) continue;
      const { slots } = panel;
      pairs.push({ a, b, groupA: slots[a].label, groupB: slots[b].label, test: "Imported", statistic: null, p: null, pAdjusted: row.p, adjustment: "imported", source: imported.file, row: index, nA: slots[a].values.length, nB: slots[b].values.length, pairs: null });
    }
  });
  return { tests: new Map(panels.map((panel) => [panel.key, { overall: null, pairs: pairsOf.get(panel.key)! }])), severalFacets };
}

/**
 * The imported rows a chart draws, of all it was given: the distinct rows with at least one bracket
 * shown, with "significant", only those with an adjusted p below 0.05.
 */
export function importedRowsDrawn(tests: Iterable<PanelTests>, show: ComparisonOptions["comparisonsShow"]): number {
  const rows = new Set<number>();
  for (const panel of tests) for (const pair of shownComparisons(panel.pairs, show)) if (pair.adjustment === "imported" && pair.row !== undefined) rows.add(pair.row);
  return rows.size;
}

/** The brackets a panel draws: each pair tested, or with "significant", those with an adjusted p below 0.05. */
export function shownComparisons(pairs: readonly PanelComparison[], show: ComparisonOptions["comparisonsShow"]): PanelComparison[] {
  return pairs.filter((pair) => pair.pAdjusted !== null && (show === "all" || pair.pAdjusted < 0.05));
}

/**
 * Each bracket's row above the plot, 0 the lowest: the shortest spans first, each bracket above
 * every bracket within its span and in the lowest row where it overlaps none (sharing a group
 * counts), so no two brackets in a row overlap.
 */
export function bracketLevels(pairs: readonly Pick<PanelComparison, "a" | "b">[]): number[] {
  const order = pairs.map((pair, index) => ({ pair, index })).sort((x, y) => x.pair.b - x.pair.a - (y.pair.b - y.pair.a) || x.pair.a - y.pair.a);
  const levels = new Array<number>(pairs.length).fill(0);
  const placed: { a: number; b: number; level: number }[] = [];
  for (const { pair, index } of order) {
    // Above every bracket within its span, then the lowest row where it overlaps none.
    let level = 0;
    for (const other of placed) if (pair.a <= other.a && other.b <= pair.b) level = Math.max(level, other.level + 1);
    while (placed.some((other) => other.level === level && other.a <= pair.b && pair.a <= other.b)) level++;
    levels[index] = level;
    placed.push({ a: pair.a, b: pair.b, level });
  }
  return levels;
}

/** The rows a panel's brackets take. */
export function bracketRows(pairs: readonly Pick<PanelComparison, "a" | "b">[]): number {
  return pairs.length ? Math.max(...bracketLevels(pairs)) + 1 : 0;
}

/**
 * The room a chart's panels need above their plots: a line for the overall test where the chart
 * draws one (pairwise, only where a panel writes one), and the rows of brackets of the most
 * stacked panel.
 */
export function comparisonSpace(tests: Iterable<PanelTests>, options: Pick<ComparisonOptions, "comparisons" | "comparisonsShow" | "imported">): { testLine: boolean; brackets: number } {
  let any = false;
  let brackets = 0;
  for (const panel of tests) {
    if (panel.overall || panel.perGroup?.some((test) => test.p !== null)) any = true;
    brackets = Math.max(brackets, bracketRows(shownComparisons(panel.pairs, options.comparisonsShow)));
  }
  // Imported tests are pairs; no panel writes an overall line.
  return { testLine: (options.comparisons === "overall" && !options.imported) || any, brackets };
}

/** The height of a row of brackets: the label at the tick font over the line and its end ticks. */
export function bracketRowHeight(tickFont: number): number {
  return tickFont + 6;
}

/** The layout with `rows` rows of brackets above the plot: the top margin and the panel grown by them. */
export function withBracketRows<L extends ChartPanelLayout>(layout: L, tickFont: number, rows: number): L {
  if (rows <= 0) return layout;
  const extra = rows * bracketRowHeight(tickFont);
  return { ...layout, height: layout.height + extra, margin: { ...layout.margin, top: layout.margin.top + extra } };
}

/** A bracket's tooltip: the test, the groups, the statistic, p and adjusted p, and n. */
export function comparisonTooltip(pair: PanelComparison, on: string): string {
  if (pair.adjustment === "imported") return `${pair.groupA} against ${pair.groupB}, adjusted ${formatP(pair.pAdjusted ?? NaN)}, as read from ${pair.source ?? "the file imported"}`;
  const n = pair.pairs !== null ? `${pair.pairs} ${pair.pairs === 1 ? "pair" : "pairs"}` : `n = ${pair.nA} and ${pair.nB}`;
  const statistic = pair.statistic === null ? "" : `, ${pair.test === "Wilcoxon signed-rank" ? "V" : "U"} = ${pair.statistic}`;
  const over = pair.adjustedOver === undefined ? "" : ` over ${pair.adjustedOver} ${pair.adjustedOver === 1 ? "pair" : "pairs"}`;
  const how = pair.adjustment === "chart" ? "Benjamini–Hochberg-adjusted over the chart's pairs" : `Holm-adjusted${over}`;
  const p = pair.p === null ? "" : `, ${formatP(pair.p)}, ${how} ${formatP(pair.pAdjusted ?? pair.p)}`;
  return `${pair.test}, ${pair.groupA} against ${pair.groupB}${statistic}${p}, ${n}, on ${on}`;
}

export interface ChartBracketsProps {
  pairs: readonly PanelComparison[];
  /** A slot's centre along x. */
  x: (slot: number) => number;
  /** The plot's top edge; the brackets stand on it. */
  plotTop: number;
  fontSize: number;
  /** What the test is on, for the tooltips: "one value per replicate unit". */
  on: string;
}

/**
 * A panel's brackets, stacked above the plot: a line from one group's centre to the other's with
 * short end ticks, at the axis line's width, and the adjusted p above it. Drawn outside the clip
 * a typed limit puts on the marks.
 */
export function ChartBrackets({ pairs, x, plotTop, fontSize, on }: ChartBracketsProps) {
  if (!pairs.length) return null;
  const levels = bracketLevels(pairs);
  const row = bracketRowHeight(fontSize);
  return (
    <g className="gl-prop-brackets">
      {pairs.map((pair, i) => {
        const lineY = plotTop - 4 - levels[i] * row;
        const x1 = x(pair.a) + 2;
        const x2 = x(pair.b) - 2;
        return (
          <g key={`${pair.a}-${pair.b}`} className="gl-prop-bracket">
            <title>{comparisonTooltip(pair, on)}</title>
            <path d={`M${x1},${lineY + 3}V${lineY}H${x2}V${lineY + 3}`} fill="none" stroke="#334155" strokeWidth={1} />
            <text x={(x1 + x2) / 2} y={lineY - 2} textAnchor="middle" fontSize={fontSize} fill="#334155">
              {formatP(pair.pAdjusted ?? pair.p ?? NaN)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** What a replicate unit is called, singular and plural, as layoutSources' unitNoun names it. */
function unitWords(unitSel: string): { one: string; many: string } {
  if (unitSel === PROPORTIONS_SAMPLE_FACTOR || unitSel === PROPORTIONS_NO_FACTOR) return { one: "file", many: "files" };
  if (unitSel === SAMPLE_ID_FIELD) return { one: "sample", many: "samples" };
  if (/^[A-Za-z][A-Za-z ]*$/.test(unitSel)) {
    const one = unitSel.trim().toLowerCase();
    return { one, many: one.endsWith("s") ? one : `${one}s` };
  }
  return { one: `unit of ${unitSel}`, many: `units of ${unitSel}` };
}

const STATISTIC_WORDS: Record<ProportionsSettings["statistic"], string> = { median: "medians", mean: "means", geomean: "geometric means" };
const PROPORTION_WORDS: Record<ProportionsSettings["proportionValue"], string> = { parent: "shares of the parent", total: "shares of the total", count: "event counts" };

/**
 * What a chart's rank test tests, and on what, as one sentence without its full stop: "Wilcoxon
 * rank-sum test on the files' medians, Holm-adjusted over 3 pairs". `groupCount` is the number of
 * groups the chart compares. `adjustedOver`, where given, is the number of pairs each panel's Holm
 * adjustment was made over (pairsAdjustedOver), which is fewer than every pair of groups where a
 * pair could not be tested; without it the count is every pair of the groups. Empty when the
 * chart draws no test.
 */
export function comparisonDescription(
  settings: Pick<ProportionsSettings, "valueKind" | "plotType" | "test" | "xAxis" | "comparisons" | "paired" | "unitSel" | "statistic" | "proportionValue" | "replicateMarks"> & Partial<Pick<ProportionsSettings, "populationsTogether" | "pAdjust" | "importedTests" | "referenceGroups" | "baselineGroup" | "changeKind">>,
  groupCount: number,
  adjustedOver?: readonly number[],
): string {
  // A line chart's reference groups are not tested.
  const references = settings.plotType === "lines" ? settings.referenceGroups?.length ?? 0 : 0;
  const own = ownComparisonDescription(settings, groupCount - references, adjustedOver);
  const ownTests = own && references && !own.startsWith("No test") ? `${own}; the reference ${references === 1 ? "group is" : "groups are"} not tested` : own;
  const change = chartChangeOf(settings);
  if (change && own && !settings.importedTests && settings.test) {
    const unit = unitWords(settings.unitSel);
    const adjusted = settings.pAdjust === "chart" ? "every p adjusted together over the chart's panels (Benjamini–Hochberg)" : "Holm-adjusted over the groups of each panel";
    return `Wilcoxon signed-rank test of each group's changes from ${change.group} against 0, each ${unit.one} paired with its own value in ${change.group}, ${adjusted}`;
  }
  if (!ownTests || ownTests.startsWith("No test")) return ownTests;
  // Imported tests and the adjustment over the chart apply to proportion charts.
  if (settings.valueKind !== "proportion") return ownTests;
  if (settings.importedTests) return `Comparisons read from ${settings.importedTests.file}, each drawn with the adjusted p given there, in place of the chart's own tests`;
  if (settings.pAdjust === "chart") return `${ownTests.replace(/, Holm-adjusted over (?:\d+ pairs?|the pairs tested in each panel \([^)]*\))/, "")}; every p adjusted together over the chart's panels (Benjamini–Hochberg)`;
  return ownTests;
}

function ownComparisonDescription(
  settings: Pick<ProportionsSettings, "valueKind" | "plotType" | "test" | "xAxis" | "comparisons" | "paired" | "unitSel" | "statistic" | "proportionValue" | "replicateMarks"> & Partial<Pick<ProportionsSettings, "populationsTogether">>,
  groupCount: number,
  adjustedOver?: readonly number[],
): string {
  // With the populations together in one panel, no test is drawn: it compares groups within a population's panel.
  const tested = settings.valueKind === "proportion"
    ? !isCompositionChart(settings.plotType)
    : settings.xAxis === "groups" && !settings.populationsTogether && (settings.valueKind === "statistic" || settings.replicateMarks !== "none");
  if (!settings.test || !tested) return "";
  const unit = unitWords(settings.unitSel);
  const what = settings.valueKind === "proportion"
    ? PROPORTION_WORDS[settings.proportionValue]
    : settings.valueKind === "statistic"
      ? STATISTIC_WORDS[settings.statistic]
      : STATISTIC_WORDS[settings.replicateMarks === "mean" ? "mean" : "median"];
  const on = `on the ${unit.many}' ${what}`;
  if (groupCount < 2) return "No test: there are fewer than two groups";
  const paired = comparisonPaired(settings);
  const pairCount = holmFamilyWords((groupCount * (groupCount - 1)) / 2, adjustedOver);
  const pairing = `, each ${unit.one} paired with itself across the groups`;
  if (settings.comparisons !== "pairwise" || groupCount === 2) {
    if (groupCount === 2) return `${paired ? "Wilcoxon signed-rank" : "Wilcoxon rank-sum"} test ${on}${paired ? pairing : ""}`;
    return `Kruskal–Wallis test ${on}${paired ? "; it does not take the pairing into account" : ""}`;
  }
  if (paired) return `Wilcoxon signed-rank test of each pair of groups ${on}${pairing}, Holm-adjusted over ${pairCount}; no overall test is made for paired groups`;
  return `Kruskal–Wallis test across the groups, and Wilcoxon rank-sum test of each pair, ${on}, Holm-adjusted over ${pairCount}`;
}

/** The pairs a chart's Holm adjustment is over, in words: "3 pairs", or per panel where the panels differ. */
function holmFamilyWords(everyPair: number, adjustedOver?: readonly number[]): string {
  const counts = adjustedOver?.length ? [...new Set(adjustedOver)].sort((a, b) => a - b) : [everyPair];
  const plural = (n: number) => `${n} ${n === 1 ? "pair" : "pairs"}`;
  if (counts.length === 1) return plural(counts[0]);
  return `the pairs tested in each panel (${counts[0]} to ${plural(counts[counts.length - 1])})`;
}
