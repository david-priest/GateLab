// PlottingTab.tsx — population/category composition across samples, ported from GateLabR's
// Proportions tab (app.R:1130-1155, 4287-4441). Unlike GateLabR (which only read SCE colData and
// so could not use gated populations), GateLab lets a POPULATION partition be the Category: each
// event is labelled by the deepest selected population (events in none → "ungated"). Group / Unit /
// Facet come from per-sample metadata (or the sample name). Rendered as a custom SVG stacked bar
// (composition per Group) or boxplot (per-unit fraction per Category, dodged by Group).

import { useEffect, useMemo, useRef, useState } from "react";
import { finishExportSvg, pdfVectorPage, pngBlob } from "../plots/exportSvg";
import { usePersistedTabState } from "./tabState";
import { currentHierarchyId, type CoreState, type Derived } from "../store";
import { templateOf } from "../engine/groups";
import type { Sample } from "../engine/sample";
import { populationTreeOrder } from "../engine/populations";
import type { DivisionProfileLike } from "../engine/factors";
import { OVERLAY_PALETTES, populationColorOf, type PaletteName } from "../engine/palettes";
import { plottingColumnBy, plottingFacetLevels, plottingFactorLevels, plottingGroupLevels } from "./plottingColours";
import { columnLevelsAfterReorder, LevelOrderControl } from "./LevelOrderControl";
import type { MetadataColumn } from "../engine/metadata";
import { SAMPLE_ID_FIELD } from "../engine/metadata";
import { useI18n } from "./i18n";
import { TabIntro, TabIntroToggle, useTabIntro } from "./TabIntro";
import { PlottingHeatmap } from "./PlottingHeatmap";
import { heatmapDataTable } from "./plottingHeatmapModel";
import type { HeatmapMatrix } from "../engine/figureHeatmap";
import { NumberField } from "./NumberField";
import { ChartResizeHandle, type ChartSize } from "./chart/ChartResizeHandle";
import { FigureTypography, useFigureStyle } from "./figureStyle";
import { figureHierarchies } from "../engine/figure";
import {
  buildProportionsModel,
  defaultProportionsSettings,
  proportionsCategoryColors,
  type ProportionsModel,
  type ProportionsSettings,
} from "../engine/proportionsModel";
import { BASE_PROPORTIONS_SETTINGS, consistentPlotType, DEFAULT_RIDGELINE_STYLE, normalizePanelWidth, normalizeRidgelineStyle, PLOT_TYPES_BY_VALUE, PROPORTIONS_NO_FACTOR, PROPORTIONS_SAMPLE_FACTOR, RIDGELINE_RANGES, type ImportedTests, type RidgelineStyle } from "../engine/proportionsSettings";
import { buildCellValuesModel } from "../engine/cellValuesModel";
import { CellValuesChart, cellChartAxis, cellPlotType, splitsViolins, type CellChannelPart } from "./CellValuesChart";
import { sharesValueAxis, valueAxisOptions } from "./chart/valueAxis";
import { comparisonDescription, comparisonPaired, importedRowsDrawn, pairsAdjustedOver, type ChartChange } from "./chart/chartComparisons";
import { isCompositionChart } from "./chart/compositionChart";
import { columnValueOrder } from "../engine/levelOrder";
import { perUnitProps } from "../engine/proportions";
import { importedTestsOf, readTestsTable, type ReadTestsTable } from "./chart/importedTests";
import { pickFilesWithChooser, pickFileSource, supportsFileSystemAccess } from "../engine/fsAccess";
import { StatisticChart, statisticChartFrame } from "./StatisticChart";
import { cellsDataTable, channelsDataTable, plottingDataTableCsv, proportionsDataTable, statisticDataTable } from "./plottingData";
import { PlottingDataTableView } from "./PlottingDataTableView";
import { FoldSummary } from "./FoldSummary";
import { ChannelChecklist } from "./ChannelChecklist";
import { FileChecklist } from "./FileChecklist";
import { PopulationChecklist } from "./PopulationChecklist";
import { plottingPages, plottingPanelBlocks, type PlottingPanelBlock } from "./plottingPanels";
import { panelDimensionText } from "./panelArrangement";
import type { LayoutProportionsPanel } from "../engine/layout";
import { movedAlong, PanelLayoutControl, panelLayoutSummary } from "./PanelLayoutControl";
import { useEveryPageMenu } from "./layoutHandoff/useEveryPageMenu";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";
import type { MenuEntry } from "./MenuButton";
import { chartShelfAllowed, chartShelves, placeChartDimension, type ChartDimension, type ChartShelf } from "./plottingShelves";
import { changeFromBaseline, composeProportionsChartSvg, divisionWithinName, log2RatioLeftOut, placedImportedTests, proportionPanelTests, ProportionsChart, proportionsFactorTitle, proportionsValueTitle } from "./ProportionsChart";

// The chart moved to ProportionsChart.tsx and its label format to chart/chartFormat.ts; their
// names stay exported from here, where other files and tests import them.
export {
  composeProportionsChartSvg,
  divisionWithinName,
  fittedValueAxis,
  ProportionsChart,
  proportionPanelLayout,
  proportionsFactorTitle,
  proportionsValueTitle,
  type ProportionPanelLayout,
} from "./ProportionsChart";
export { compactChartLabel } from "./chart/chartFormat";

interface SampleRef {
  id: string;
  name: string;
  sample: Sample;
  hierarchyId?: string;
}
interface Props {
  samples: SampleRef[];
  activeSampleId: string | null;
  state: CoreState;
  derived: Derived;
  metadata: Record<string, Record<string, string>>;
  metadataColumns: MetadataColumn[];
  divisionProfiles: Record<string, DivisionProfileLike>;
  /** Aggregate Sample revision snapshot; every sample contributes to the model. */
  dataRevisionKey: string;
  onConfigChange?: () => void;
  /** Put the chart as it is now on the Layout tab, as one block that keeps these settings; with pages, `panel` names the page shown. */
  onAddToLayout?: (settings: ProportionsSettings, panel?: LayoutProportionsPanel) => void;
  /** The files checked in the file list, which "Use checked files" takes. */
  checkedSampleIds?: readonly string[];
  /** Edit gates: to the Gating tab, where the populations' gates are drawn and changed. */
  onOpenGating?: () => void;
  /** Put the chart on the Layout tab as a block per panel, in the arrangement drawn here, and its legend. */
  onAddPanelsToLayout?: (settings: ProportionsSettings, blocks: PlottingPanelBlock[]) => void;
  /** Every page of the chart on the Layout tab, a new sheet per page named by its label, each holding a block of that page. */
  onAddPagesToLayout?: (settings: ProportionsSettings, pages: readonly { label: string; page: string }[]) => void;
  /** Every page's panels on the Layout tab, a new sheet per page, each holding a block per panel of that page and the legend. */
  onAddPanelPagesToLayout?: (settings: ProportionsSettings, pages: readonly { label: string; blocks: PlottingPanelBlock[] }[]) => void;
  /**
   * A channel's range on the Gating tab, for a per-cell chart's value axis: asked for the one
   * channel drawn, and only while the chart is framed on it.
   */
  gatingRange?: (channel: string) => [number, number] | undefined;
  /** The Illustration figure's panel size, so a chart's panels can be made the same size; unset when there is no figure. */
  illustrationPanelSize?: number;
  /** Set a metadata column's order of its values for the whole workspace, or clear it (undefined) for the file list's order. */
  onColumnLevels?: (column: string, levels: string[] | undefined) => void;
}

/** The channel a per-cell chart opens on: forward scatter, the usual measure of cell size, else the first. */
export function defaultCellChannel(channels: readonly { key: string }[]): string {
  return (channels.find((c) => /^FSC-?A$/i.test(c.key)) ?? channels.find((c) => /^FSC/i.test(c.key)) ?? channels[0])?.key ?? "";
}

/**
 * The channels a per-cell chart can draw: every given file's, in the first file's order, each by
 * key with its label on the file it is first found in.
 */
export function cellChannelOptions(files: readonly { sample: Sample }[]): { key: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const entry of files) {
    entry.sample.channels.forEach((channel, index) => {
      if (!seen.has(channel.key)) seen.set(channel.key, entry.sample.channelLabel(index));
    });
  }
  return [...seen].map(([key, label]) => ({ key, label }));
}

/**
 * The channel a per-cell chart draws: the one chosen when a drawn file has it, else the default.
 * The tab and the Layout tab's "+ Plotting chart" both resolve it here, so they draw the same one.
 */
export function resolveCellChannel(chosen: string, files: readonly { sample: Sample }[]): string {
  const options = cellChannelOptions(files);
  return options.some((option) => option.key === chosen) ? chosen : defaultCellChannel(options);
}

/**
 * The files as last given, while each is the same file: App hands the tab a new array on every
 * render, and the chart's models are keyed on it, so without this they would be rebuilt for a
 * style change or any unrelated App update.
 */
function useStableFiles(files: SampleRef[]): SampleRef[] {
  const held = useRef(files);
  const prev = held.current;
  if (
    prev !== files &&
    (prev.length !== files.length ||
      files.some((file, i) => file.id !== prev[i].id || file.name !== prev[i].name || file.sample !== prev[i].sample || file.hierarchyId !== prev[i].hierarchyId))
  )
    held.current = files;
  return held.current;
}

/** The proportion model while the tab draws cells: nothing is counted for a chart not shown. */
const EMPTY_PROPORTIONS_MODEL: ProportionsModel = { catLevels: [], perSample: [], hasFacet: false, excluded: [] };
/** The files a chart of a tree that is not the current one counts: none. */
const NO_FILES: SampleRef[] = [];

/** Which populations are not drawn in which files (a model's `partial`): "D3.fcs (FSC_high); …". */
function partialList(partial: readonly { file: string; populations: string[] }[]): string {
  return partial.map((entry) => `${entry.file} (${entry.populations.join(", ")})`).join("; ");
}

const SAMPLE_OPT = PROPORTIONS_SAMPLE_FACTOR;
const NONE_OPT = PROPORTIONS_NO_FACTOR;
/** Each plot type's name in the Plot picker. */
const PLOT_TYPE_LABELS: Record<ProportionsSettings["plotType"], string> = {
  stacked: "Stacked bar",
  box: "Boxplot",
  violin: "Violin",
  bar: "Bar",
  dots: "Points",
  splitViolin: "Split violin",
  ridgeline: "Ridgelines",
  heatmap: "Summary heatmap",
  lines: "Lines",
  donut: "Donut",
};
// The proportion charts with one value per replicate unit, which can draw a change from a baseline group.
const PER_UNIT_PLOT_TYPES: readonly ProportionsSettings["plotType"][] = ["box", "bar", "dots", "lines"];
/** A panel's height beyond its plot: the title above and the axis labels below. */
const PANEL_MARGIN_HEIGHT = 68;
/** The imported rows held in more than one facet that the inspector names one by one; the rest are counted. */
const IMPORTED_SEVERAL_FACETS_LISTED = 10;

/**
 * A value-axis limit: a number, or blank for automatic. Committed on Enter or leaving the field,
 * as NumberField commits; Escape restores the committed value.
 */
function AxisLimitField({ value, onCommit, placeholder, "aria-label": ariaLabel }: { value: number | null; onCommit: (value: number | null) => void; placeholder: string; "aria-label": string }) {
  const shown = value === null ? "" : String(value);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const commit = (raw: string) => {
    const next = raw.trim() === "" ? null : Number(raw);
    if (next !== null && !Number.isFinite(next)) {
      setDraft(shown);
      return;
    }
    if (next !== value) onCommit(next);
  };
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(event.currentTarget.value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          setDraft(shown);
        }
      }}
    />
  );
}

export function PlottingTab({
  samples: givenFiles,
  state: activeState,
  metadata,
  metadataColumns,
  divisionProfiles,
  dataRevisionKey,
  onConfigChange,
  onAddToLayout,
  checkedSampleIds,
  onOpenGating,
  onAddPanelsToLayout,
  onAddPagesToLayout,
  onAddPanelPagesToLayout,
  gatingRange,
  illustrationPanelSize,
  onColumnLevels,
}: Props) {
  const files = useStableFiles(givenFiles);
  const { t } = useI18n();
  const intro = useTabIntro("plotting");
  // Kept across the remount that showing another chart or undoing makes.
  const [section, setSection] = usePersistedTabState("plotting.section", "data");
  // The settings before the user touches anything, shared with the Layout tab, so a chart taken
  // from there before this tab has been opened is the chart this tab would show.
  const [defaults] = useState(() => defaultProportionsSettings(files, activeState, metadataColumns));
  const [selectedFiles, setSelectedFiles] = usePersistedTabState<string[]>("prop.files", () => defaults.files);
  // A file added to the workspace while the tab is in use is drawn too, as it would be had it been
  // there when the tab opened; a file the user unticked stays unticked.
  const knownFiles = useRef(new Set(files.map((file) => file.id)));
  useEffect(() => {
    const added = files.map((file) => file.id).filter((id) => !knownFiles.current.has(id));
    if (!added.length) return;
    added.forEach((id) => knownFiles.current.add(id));
    setSelectedFiles((ids) => [...ids, ...added.filter((id) => !ids.includes(id))]);
  }, [files, setSelectedFiles]);
  // Every file is gated with the current tree: the files' copies follow it by provenance, so there is no tree to pick.
  const [hierarchyId] = usePersistedTabState("prop.hierarchy", defaults.hierarchy);
  const trees = figureHierarchies(activeState);
  const tree = trees[hierarchyId] ?? trees[activeState.active_hierarchy_id];
  const state = { ...activeState, ...tree };
  // A chart made on a tree that is not the current one draws nothing and says which tree it is
  // from; one whose tree was deleted says so, rather than falling back to the current tree's
  // populations.
  const chartTreeElsewhere = (() => {
    if (!hierarchyId) return null;
    const ref = activeState.hierarchies.find((h) => h.id === hierarchyId);
    if (!ref) return { name: null };
    const family = templateOf(hierarchyId, activeState.hierarchies) ?? ref;
    return family.id === currentHierarchyId(activeState) ? null : { name: family.name };
  })();
  const samples = files.filter((file) => selectedFiles.includes(file.id));
  const [chartHeight, setChartHeight] = usePersistedTabState("prop.height", defaults.height);
  const [showGrid, setShowGrid] = usePersistedTabState("prop.grid", defaults.grid);
  const [showPoints, setShowPoints] = usePersistedTabState("prop.points", defaults.points);
  const [pairedLines, setPairedLines] = usePersistedTabState("prop.paired", defaults.paired);
  const [showLegend, setShowLegend] = usePersistedTabState("prop.legend", defaults.legend);
  const [pointRadius, setPointRadius] = usePersistedTabState("prop.pointRadius", defaults.pointRadius);
  const [showN, setShowN] = usePersistedTabState("prop.showN", defaults.showN);
  const [colourByPopulation, setColourByPopulation] = usePersistedTabState("prop.colourByPopulation", false);
  const [populationsTogether, setPopulationsTogether] = usePersistedTabState("prop.populationsTogether", false);
  // A ridgeline chart's style: held whole, saved only where it differs from the defaults.
  const [ridgelineHeld, setRidgelineHeld] = usePersistedTabState<RidgelineStyle>("prop.ridgeline", () => defaults.ridgeline ?? DEFAULT_RIDGELINE_STYLE);
  const ridgeline = normalizeRidgelineStyle(ridgelineHeld) ?? DEFAULT_RIDGELINE_STYLE;
  const setRidgeline = (change: Partial<RidgelineStyle>) => setRidgelineHeld((held) => normalizeRidgelineStyle({ ...held, ...change }) ?? DEFAULT_RIDGELINE_STYLE);
  const rootId = state.root_population_id ?? "";
  const divisionSamples = useMemo(
    () => samples.filter((entry) => divisionProfiles[entry.id]),
    [samples, divisionProfiles, dataRevisionKey],
  );
  const hasDivision = divisionSamples.length > 0;

  const [categoryKind, setCategoryKind] = usePersistedTabState<
    "population" | "division"
  >("prop.categoryKind", defaults.categoryKind);
  const [plotTypeHeld, setPlotType] = usePersistedTabState<ProportionsSettings["plotType"]>("prop.plotType", defaults.plotType);
  const [valueKind, setValueKind] = usePersistedTabState<ProportionsSettings["valueKind"]>("prop.valueKind", defaults.valueKind);
  // The type the value kind can draw, as the settings reader takes it (consistentPlotType), so a
  // restored or hand-made mismatch is drawn as the Layout tab would take it.
  const plotType = consistentPlotType({ ...BASE_PROPORTIONS_SETTINGS, valueKind, plotType: plotTypeHeld }).plotType;
  // A stacked bar or a donut: each group's composition, with no replicate units' values to test or mark.
  const composition = isCompositionChart(plotType);
  // The channels a per-cell chart can draw: every ticked file's, in the first file's order.
  const channelSource = samples.length ? samples : files;
  const channelOptions = useMemo(
    () => cellChannelOptions(channelSource),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [channelSource.map((entry) => entry.id).join("\0"), files, dataRevisionKey],
  );
  const [channelSel, setChannel] = usePersistedTabState<string>("prop.channel", defaults.channel);
  const channel = resolveCellChannel(channelSel, channelSource);
  // The channels drawn besides the first, each with its own panels and value axis: those chosen
  // that a drawn file has, in the order chosen.
  const [channelsSel, setChannels] = usePersistedTabState<string[]>("prop.channels", defaults.channels);
  const extraChannels = useMemo(
    () => channelsSel.filter((key, i) => key !== channel && channelsSel.indexOf(key) === i && channelOptions.some((option) => option.key === key)),
    [channelsSel, channel, channelOptions],
  );
  const channelLabel = (key: string) => channelOptions.find((option) => option.key === key)?.label ?? key;
  const chooseChannel = (key: string) => {
    setChannel(key);
    setChannels([key, ...extraChannels.filter((extra) => extra !== key)]);
  };
  // The list keeps the first channel first, so a chart read from it draws the same one.
  const toggleChannels = (keys: string[], on: boolean) => {
    setChannel(channel);
    setChannels([channel, ...(on ? [...extraChannels, ...keys.filter((key) => !extraChannels.includes(key))] : extraChannels.filter((extra) => !keys.includes(extra)))]);
  };
  const [xAxis, setXAxis] = usePersistedTabState<"populations" | "groups">("prop.xAxis", defaults.xAxis);
  const [cellRange, setCellRange] = usePersistedTabState<"gating" | "fit">("prop.cellRange", defaults.cellRange);
  const [violinBox, setViolinBox] = usePersistedTabState("prop.violinBox", defaults.violinBox);
  const [statistic, setStatistic] = usePersistedTabState<ProportionsSettings["statistic"]>("prop.statistic", defaults.statistic);
  // A summary heatmap's own scale, colours, order and cell size, kept with the chart.
  const [heatmapScale, setHeatmapScale] = usePersistedTabState<ProportionsSettings["heatmapScale"]>("prop.heatmapScale", defaults.heatmapScale ?? BASE_PROPORTIONS_SETTINGS.heatmapScale);
  const [heatmapPalette, setHeatmapPalette] = usePersistedTabState<ProportionsSettings["heatmapPalette"]>("prop.heatmapPalette", defaults.heatmapPalette ?? BASE_PROPORTIONS_SETTINGS.heatmapPalette);
  const [heatmapClusterRows, setHeatmapClusterRows] = usePersistedTabState("prop.heatmapClusterRows", defaults.heatmapClusterRows ?? false);
  const [heatmapClusterColumns, setHeatmapClusterColumns] = usePersistedTabState("prop.heatmapClusterColumns", defaults.heatmapClusterColumns ?? false);
  const [heatmapShowValues, setHeatmapShowValues] = usePersistedTabState("prop.heatmapShowValues", defaults.heatmapShowValues ?? true);
  const [heatmapCellSize, setHeatmapCellSize] = usePersistedTabState("prop.heatmapCellSize", defaults.heatmapCellSize ?? BASE_PROPORTIONS_SETTINGS.heatmapCellSize);
  const [errorBar, setErrorBar] = usePersistedTabState<ProportionsSettings["errorBar"]>("prop.errorBar", defaults.errorBar);
  // A line chart's reference groups, and the summary a points or line chart draws at each group.
  const [referenceGroups, setReferenceGroups] = usePersistedTabState<string[]>("prop.referenceGroups", () => defaults.referenceGroups ?? []);
  const [summaryMark, setSummaryMark] = usePersistedTabState<ProportionsSettings["summaryMark"]>("prop.summaryMark", defaults.summaryMark);
  const [baselineGroup, setBaselineGroup] = usePersistedTabState<string | undefined>("prop.baselineGroup", defaults.baselineGroup);
  const [changeKind, setChangeKind] = usePersistedTabState<ProportionsSettings["changeKind"]>("prop.changeKind", defaults.changeKind);
  const [shapeSel, setShapeSel] = usePersistedTabState<string | undefined>("prop.shapeSel", defaults.shapeSel);
  const [groupBlockSel, setGroupBlockSel] = usePersistedTabState<string | undefined>("prop.groupBlockSel", defaults.groupBlockSel);
  const [barCounts, setBarCounts] = usePersistedTabState<boolean | undefined>("prop.barCounts", defaults.barCounts);
  const [countFloor, setCountFloor] = usePersistedTabState<number | undefined>("prop.countFloor", defaults.countFloor);
  const [rankTest, setRankTest] = usePersistedTabState("prop.test", defaults.test);
  const [comparisons, setComparisons] = usePersistedTabState<ProportionsSettings["comparisons"]>("prop.comparisons", defaults.comparisons);
  const [comparisonsShow, setComparisonsShow] = usePersistedTabState<ProportionsSettings["comparisonsShow"]>("prop.comparisonsShow", defaults.comparisonsShow);
  // Each panel's own p values or every p of the chart adjusted together, and tests read from a file.
  const [pAdjust, setPAdjust] = usePersistedTabState<NonNullable<ProportionsSettings["pAdjust"]>>("prop.pAdjust", defaults.pAdjust ?? "panel");
  const [importedTests, setImportedTests] = usePersistedTabState<ImportedTests | null>("prop.importedTests", defaults.importedTests ?? null);
  // A table read that names no groups waits here for its two to be chosen; the import's message.
  const [pendingTests, setPendingTests] = useState<ReadTestsTable | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [replicateMarks, setReplicateMarks] = usePersistedTabState<ProportionsSettings["replicateMarks"]>("prop.replicateMarks", defaults.replicateMarks);
  const [proportionValue, setProportionValue] = usePersistedTabState<ProportionsSettings["proportionValue"]>("prop.proportionValue", defaults.proportionValue);
  const [valueMin, setValueMin] = usePersistedTabState<number | null>("prop.valueMin", defaults.valueMin ?? null);
  const [valueMax, setValueMax] = usePersistedTabState<number | null>("prop.valueMax", defaults.valueMax ?? null);
  const [valueFromZero, setValueFromZero] = usePersistedTabState("prop.valueFromZero", defaults.valueFromZero);
  const [shareValueAxis, setShareValueAxis] = usePersistedTabState<boolean | null>("prop.shareValueAxis", defaults.shareValueAxis);
  const cells = valueKind === "cells";
  const stat = valueKind === "statistic";
  // A chart of a channel's values, per cell or per sample, rather than of proportions.
  const channelChart = cells || stat;
  // The chart reads populations of a tree that is not current (chartTreeElsewhere): nothing is counted.
  const treeOff = !!chartTreeElsewhere;
  // A summary heatmap: a row per population in each replicate unit, a column per channel.
  const heatmap = valueKind === "heatmap";
  const chooseValueKind = (kind: ProportionsSettings["valueKind"]) => {
    setValueKind(kind);
    if (!PLOT_TYPES_BY_VALUE[kind].includes(plotTypeHeld)) setPlotType(PLOT_TYPES_BY_VALUE[kind][0]);
    if (kind !== "proportion" && categoryKind === "division") setCategoryKind("population");
    // A statistic compares groups: they run along x, a panel per population, as the proportion boxplot draws them.
    if (kind === "statistic") setXAxis("groups");
  };
  // A composition is the children of ONE parent, stacked to 100% with the rest of that parent:
  // never a mix of levels, which double-counted nested populations and could not tell the same
  // quadrant under two parents apart.
  const [parentSel, setParentSel] = usePersistedTabState<string>("prop.parent", defaults.parent);
  const parentId = state.populations[parentSel] ? parentSel : rootId;
  // While the parent is being changed, the tree is the whole tree and a click picks the parent.
  const [choosingParent, setChoosingParent] = useState(false);
  // The whole tree, root first, for the arm picker: clicking a population makes it the parent
  // the proportions are shown within.
  const treeRows = useMemo(() => populationTreeOrder(state.populations, rootId), [state.populations, rootId]);
  const childIds = useMemo(() => state.populations[parentId]?.children.filter((id) => state.populations[id]) ?? [], [state.populations, parentId]);
  // Everything beneath the parent, at every depth, in tree order with its connectors relative
  // to the parent. A population that recurs under several arms is told apart by where it sits.
  const armRows = useMemo(() => {
    const out: { popId: string; depth: number; isLastPath: boolean[] }[] = [];
    const walk = (id: string, depth: number, isLastPath: boolean[]) => {
      const kids = state.populations[id]?.children.filter((c) => state.populations[c]) ?? [];
      kids.forEach((c, i) => {
        const path = [...isLastPath, i === kids.length - 1];
        out.push({ popId: c, depth, isLastPath: path });
        walk(c, depth + 1, path);
      });
    };
    walk(parentId, 0, []);
    return out;
  }, [state.populations, parentId]);
  const armIds = useMemo(() => new Set(armRows.map((r) => r.popId)), [armRows]);
  const [selectedPopsRaw, setSelectedPops] = usePersistedTabState<string[]>("prop.selectedPops", () => defaults.selectedPops);
  // Only populations beneath the parent count; a selection saved against another arm, or a
  // whole tree, reads as "the parent's children". Each event goes to the deepest selected
  // population holding it, so nested selections nest rather than double-count.
  const selectedPops = useMemo(() => {
    const within = selectedPopsRaw.filter((id) => armIds.has(id));
    return within.length || selectedPopsRaw.length === 0 ? within : childIds;
  }, [selectedPopsRaw, armIds, childIds]);
  const [includeUngated, setIncludeUngated] = usePersistedTabState("prop.includeUngated", defaults.includeUngated);
  const [groupSel, setGroupSel] = usePersistedTabState<string>("prop.groupSel", defaults.groupSel);
  const [unitSel, setUnitSel] = usePersistedTabState<string>("prop.unitSel", defaults.unitSel);
  const [facetSel, setFacetSel] = usePersistedTabState<string>("prop.facetSel", defaults.facetSel);
  const [palette, setPalette] = usePersistedTabState<PaletteName>("prop.palette", defaults.palette);
  const [averagePerUnit, setAveragePerUnit] = usePersistedTabState("prop.averagePerUnit", defaults.averagePerUnit);
  // Chart font sizes (px) — axis ticks / axis title / legend.
  const [ownFontTick, setFontTick] = usePersistedTabState("prop.fontTick", defaults.fontTick);
  const [ownFontAxis, setFontAxis] = usePersistedTabState("prop.fontAxis", defaults.fontAxis);
  const [ownFontLegend, setFontLegend] = usePersistedTabState("prop.fontLegend", defaults.fontLegend);
  // A chart that uses the workspace's figure style draws its text at the style's sizes; its own
  // are kept for when it stops. A chart of a workspace saved before the style holds false here
  // (tabState.ts), so only a new chart starts with it on.
  const [followFigureStyle, setFollowFigureStyle] = usePersistedTabState("prop.followFigureStyle", true);
  const { style: figureStyle } = useFigureStyle();
  const fontTick = followFigureStyle ? figureStyle.fontTick : ownFontTick;
  const fontAxis = followFigureStyle ? figureStyle.fontAxis : ownFontAxis;
  const fontLegend = followFigureStyle ? figureStyle.fontLegend : ownFontLegend;
  const [panelColumns, setPanelColumns] = usePersistedTabState<ProportionsSettings["panelColumns"]>("prop.panelColumns", defaults.panelColumns);
  const [panelRows, setPanelRows] = usePersistedTabState<ProportionsSettings["panelRows"]>("prop.panelRows", defaults.panelRows);
  const [pageBy, setPageBy] = usePersistedTabState<ProportionsSettings["pageBy"]>("prop.pageBy", defaults.pageBy);
  // The page shown, as Illustration's pager holds it: not saved, the first page on opening.
  const [pageIndex, setPageIndex] = useState(0);
  const [panelsPerRow, setPanelsPerRow] = usePersistedTabState("prop.panelsPerRow", defaults.panelsPerRow);
  const [panelWidth, setPanelWidth] = usePersistedTabState("prop.panelWidth", defaults.panelWidth);
  // While the chart's corner is dragged: the size it is drawn at, kept in the settings on release.
  const [dragSize, setDragSize] = useState<ChartSize | null>(null);
  const drawnPanelWidth = dragSize?.panelWidth ?? panelWidth;
  const drawnHeight = dragSize?.height ?? chartHeight;
  const chartFrameRef = useRef<HTMLDivElement>(null);
  // A change marks the workspace unsaved; opening the tab, or a workspace opening under it, does not.
  const configMounted = useRef(false);
  useEffect(() => {
    if (!configMounted.current) {
      configMounted.current = true;
      return;
    }
    onConfigChange?.();
  }, [
    selectedFiles,
    hierarchyId,
    parentSel,
    categoryKind,
    plotType,
    selectedPops,
    includeUngated,
    groupSel,
    unitSel,
    facetSel,
    palette,
    averagePerUnit,
    fontTick,
    fontAxis,
    fontLegend,
    followFigureStyle,
    colourByPopulation,
    populationsTogether,
    ridgelineHeld,
    chartHeight,
    showGrid,
    showPoints,
    pairedLines,
    showLegend,
    pointRadius,
    plotTypeHeld,
    valueKind,
    channelSel,
    channelsSel,
    xAxis,
    cellRange,
    violinBox,
    panelColumns,
    panelRows,
    pageBy,
    panelsPerRow,
    panelWidth,
    statistic,
    errorBar,
    rankTest,
    comparisons,
    comparisonsShow,
    proportionValue,
    showN,
    valueMin,
    valueMax,
    valueFromZero,
    shareValueAxis,
    replicateMarks,
    heatmapScale,
    heatmapPalette,
    heatmapClusterRows,
    heatmapClusterColumns,
    heatmapShowValues,
    heatmapCellSize,
    referenceGroups,
    summaryMark,
    baselineGroup,
    changeKind,
    shapeSel,
    groupBlockSel,
    barCounts,
    countFloor,
    pAdjust,
    importedTests,
  ]);

  useEffect(() => {
    if (categoryKind === "division" && !hasDivision)
      setCategoryKind("population");
  }, [categoryKind, hasDivision, setCategoryKind]);

  // The model's inputs, apart from how it is drawn, so a font or plot type change never recounts events.
  const modelSettings = useMemo<ProportionsSettings>(
    () => ({
      ...BASE_PROPORTIONS_SETTINGS,
      files: selectedFiles,
      hierarchy: hierarchyId,
      categoryKind,
      parent: parentSel,
      selectedPops: selectedPopsRaw,
      includeUngated,
      groupSel,
      unitSel,
      facetSel,
    }),
    [selectedFiles, hierarchyId, categoryKind, parentSel, selectedPopsRaw, includeUngated, groupSel, unitSel, facetSel],
  );
  // A chart of a tree that is not current counts no file.
  const countedFiles = treeOff ? NO_FILES : files;
  const model = useMemo(
    () => (channelChart || heatmap ? EMPTY_PROPORTIONS_MODEL : buildProportionsModel(modelSettings, countedFiles, activeState, metadata, divisionProfiles)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [channelChart, heatmap, modelSettings, countedFiles, divisionProfiles, activeState.gate_version, activeState.stored_hierarchies, metadata, dataRevisionKey],
  );
  // The cells of a per-cell or statistic chart: counted again only when its data inputs change,
  // never for a style change. A statistic takes each replicate unit's cells on linear values, as
  // the Statistics tab's "Raw" does.
  const cellModel = useMemo(
    () =>
      channelChart
        ? buildCellValuesModel({ ...modelSettings, valueKind, channel }, countedFiles, activeState, metadata, stat ? { poolBy: "unit", values: "raw" } : {})
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [channelChart, stat, modelSettings, channel, countedFiles, activeState.gate_version, activeState.stored_hierarchies, metadata, dataRevisionKey],
  );
  // A per-cell chart's replicate marks: each unit's cells on linear values, pooled by unit as the
  // statistic chart pools them, so each mark is the value that chart draws for the unit.
  const replicateOn = cells && replicateMarks !== "none";
  const unitModel = useMemo(
    () => (replicateOn ? buildCellValuesModel({ ...modelSettings, valueKind, channel }, countedFiles, activeState, metadata, { poolBy: "unit", values: "raw" }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [replicateOn, modelSettings, channel, countedFiles, activeState.gate_version, activeState.stored_hierarchies, metadata, dataRevisionKey],
  );
  const gatingFrame = useMemo(
    () => (cells && cellRange === "gating" ? gatingRange?.(channel) : undefined),
    [cells, cellRange, gatingRange, channel],
  );
  const xAxisFrame = useMemo(
    () => (cellModel && cells ? cellChartAxis(cellModel, cellRange, gatingFrame, { min: valueMin, max: valueMax }) : null),
    [cellModel, cells, cellRange, gatingFrame, valueMin, valueMax],
  );
  // Every channel besides the first: its cells (pooled by unit for a statistic), its replicate
  // marks' units and its own value axis, the typed limits taken in its own units.
  const extraModels = useMemo(
    () =>
      channelChart
        ? extraChannels.map((key) => ({
            key,
            model: buildCellValuesModel({ ...modelSettings, valueKind, channel: key }, countedFiles, activeState, metadata, stat ? { poolBy: "unit", values: "raw" } : {}),
            unitModel: replicateOn ? buildCellValuesModel({ ...modelSettings, valueKind, channel: key }, countedFiles, activeState, metadata, { poolBy: "unit", values: "raw" }) : null,
          }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [channelChart, stat, replicateOn, modelSettings, extraChannels, countedFiles, activeState.gate_version, activeState.stored_hierarchies, metadata, dataRevisionKey],
  );
  // Every population side by side at each group in one panel: the groups along x, a per-cell or statistic chart.
  const together = populationsTogether && xAxis === "groups" && valueKind !== "proportion";
  // A split violin pairs the two groups of a panel per population; the plot-type hints say why not.
  const canSplit = !!cellModel && cells && !together && splitsViolins(new Set(cellModel.violins.map((violin) => violin.group)).size, xAxis);
  const plotTypeHint = (type: ProportionsSettings["plotType"]) =>
    type === "splitViolin"
      ? canSplit
        ? t("Each population's violin split between the two groups: the first group's cells on the left half, the second's on the right")
        : t("A split violin needs exactly two groups, along x; with any other number each group's violin is drawn whole")
      : type === "ridgeline"
        ? t("The Illustration tab draws ridgelines of single files with gates, under its histogram layout")
        : undefined;
  // The value axis's limits, start and sharing, as every chart kind takes them.
  const axisSettings = { valueMin, valueMax, valueFromZero, shareValueAxis };
  const axisOptions = valueAxisOptions({ valueKind, plotType, xAxis, populationsTogether: together, ...axisSettings });

  // Where the dimensions sit: one along x, and the panels wrapped or a column or row per value of
  // the chart's panel dimensions, as the Arrange dimensions shelves place them.
  const drawnChannels = channelChart ? [channel, ...extraModels.map((part) => part.key)] : heatmap ? [channel, ...extraChannels] : [channel];
  const shelfSettings = { valueKind, plotType, xAxis, populationsTogether: together, panelColumns, panelRows, pageBy, channel, channels: drawnChannels };
  const hasFacet = facetSel !== NONE_OPT;
  const shelves = chartShelves(shelfSettings, hasFacet);
  const arrangement = { panelColumns, panelRows, pageBy, panelsPerRow, panelWidth };
  // What a move did besides what was asked: said under the control, so nothing moves unseen.
  const [arrangeNote, setArrangeNote] = useState<string | null>(null);
  const placeDimension = (dimension: ChartDimension, shelf: ChartShelf) => {
    const patch = placeChartDimension(shelfSettings, hasFacet, dimension, shelf);
    const moved = movedAlong(shelves, chartShelves({ ...shelfSettings, ...patch }, hasFacet), dimension);
    const placeName = (place: string) => (place === "x" ? t("inside each panel") : place === "columns" ? t("the columns") : place === "rows" ? t("the rows") : place === "pages" ? t("pages") : t("the wrapped panels"));
    setArrangeNote(moved.length ? moved.map(({ dimension: other, place }) => t("{name} moved to {place}.", { name: dimensionLabel(other), place: placeName(place) })).join(" ") : null);
    if (patch.xAxis !== undefined) setXAxis(patch.xAxis);
    if (patch.panelColumns !== undefined) setPanelColumns(patch.panelColumns);
    if (patch.panelRows !== undefined) setPanelRows(patch.panelRows);
    if (patch.pageBy !== undefined) setPageBy(patch.pageBy);
  };
  const factorName = (factor: string) => (factor === SAMPLE_OPT ? t("Files") : proportionsFactorTitle(factor) ?? factor);
  const dimensionLabel = (dimension: ChartDimension) =>
    dimension === "channels" ? t("Channels") : dimension === "populations" ? t("Populations") : dimension === "groups" ? factorName(groupSel) : factorName(facetSel);
  // A dimension's values in the singular, for the sentence under the control.
  const factorNoun = (factor: string) => (factor === SAMPLE_OPT ? t("file") : proportionsFactorTitle(factor) ?? factor);
  const dimensionNoun = (dimension: ChartDimension) =>
    dimension === "channels" ? t("channel") : dimension === "populations" ? t("population") : dimension === "groups" ? factorNoun(groupSel) : factorNoun(facetSel);
  const markNoun = plotType === "ridgeline" ? t("a ridge") : plotType === "violin" ? t("a violin") : plotType === "splitViolin" ? t("half a violin") : plotType === "bar" ? t("a bar") : plotType === "dots" ? t("a point") : t("a box");
  // Inside each panel: the populations or the groups, a choice where the chart lets either run along x.
  const insideChoices: ChartDimension[] = together ? [] : (["populations", "groups"] as const).filter((dimension) => chartShelfAllowed(shelfSettings, dimension, "x"));
  const matchIllustration = () => {
    if (!illustrationPanelSize) return;
    // Illustration's panel size is a plot's whole side, its margins included.
    setPanelWidth(normalizePanelWidth(illustrationPanelSize));
    setChartHeight(Math.max(140, Math.min(800, Math.round(illustrationPanelSize - PANEL_MARGIN_HEIGHT))));
  };

  const factorOptions = (
    <>
      <option value={SAMPLE_OPT}>{t("File (filename)")}</option>
      {!metadataColumns.some((column) => column.name === SAMPLE_ID_FIELD) && (
        <option value={SAMPLE_ID_FIELD}>Sample ID</option>
      )}
      {metadataColumns.map((c) => (
        <option key={c.name} value={c.name}>
          {c.name}
        </option>
      ))}
    </>
  );

  const nCat = cellModel ? cellModel.catLevels.length : model.catLevels.length;
  const drawable = cellModel ? cellModel.violins.some((violin) => violin.values.length > 0) : model.perSample.length > 0;
  const catColors = cellModel
    ? proportionsCategoryColors(cellModel, { palette, includeUngated: false }, state.populations)
    : proportionsCategoryColors(model, { palette, includeUngated }, state.populations);
  // Where colour stands for populations the chart takes each population's own colour, and the
  // palette has nothing to colour.
  const coloursPopulations = cellModel ? xAxis === "populations" || together : composition && categoryKind === "population";
  // Each group's colour is its place among the groups of every ticked file, as on a Layout block.
  // Groups, facets and units are drawn in each metadata column's own order of its values (the
  // workspace's, set here, in the Metadata tab or by an import), else in the file list's order, as
  // Illustration and the file list order them.
  const columnLevels = useMemo(
    () => Object.fromEntries(metadataColumns.filter((column) => column.levels?.length).map((column) => [column.name, column.levels!])),
    [metadataColumns],
  );
  const groupLevels = useMemo(() => plottingGroupLevels(modelSettings, files, metadata, columnLevels), [modelSettings, files, metadata, columnLevels]);
  // A column's value for each unit, drawn as its points' shape, and for each group, marking blocks of groups along x.
  const shownColumn = (column: string | undefined) => (column && metadataColumns.some((entry) => entry.name === column) ? column : undefined);
  const unitShapes = useMemo(() => {
    const column = shownColumn(shapeSel);
    if (!column) return undefined;
    const { byKey, levels } = plottingColumnBy(modelSettings, "unit", column, files, metadata, columnLevels);
    return { title: column, levels, byUnit: byKey };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shapeSel, metadataColumns, modelSettings, files, metadata, columnLevels]);
  const groupBlocks = useMemo(() => {
    const column = shownColumn(groupBlockSel);
    return column ? plottingColumnBy(modelSettings, "group", column, files, metadata, columnLevels).byKey : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBlockSel, metadataColumns, modelSettings, files, metadata, columnLevels]);
  const facetLevels = useMemo(() => plottingFacetLevels(modelSettings, files, metadata, columnLevels), [modelSettings, files, metadata, columnLevels]);
  const unitLevels = useMemo(() => plottingFactorLevels(modelSettings, unitSel, files, metadata, columnLevels, true), [modelSettings, unitSel, files, metadata, columnLevels]);
  const levels = { groups: groupLevels, facets: facetLevels, units: unitLevels };
  const replicates = useMemo(
    () => (unitModel && replicateMarks !== "none" ? { unitModel, statistic: replicateMarks, unitSel, unitLevels, test: rankTest && !together, comparisons: { comparisons, comparisonsShow } } : undefined),
    [unitModel, replicateMarks, unitSel, unitLevels, rankTest, together, comparisons, comparisonsShow],
  );
  // With several channels, each channel as the charts take it: its cells, its own value axis and replicate marks.
  const channelParts = useMemo((): CellChannelPart[] | undefined => {
    if (!cellModel || !extraModels.length) return undefined;
    const axisOf = (key: string, model: typeof cellModel) =>
      cells ? cellChartAxis(model, cellRange, cellRange === "gating" ? gatingRange?.(key) : undefined, { min: valueMin, max: valueMax }) : null;
    const first = { key: channel, label: cellModel.channelLabel || channelLabel(channel), model: cellModel, axis: xAxisFrame ?? axisOf(channel, cellModel), replicates };
    const rest = extraModels.map((part) => ({
      key: part.key,
      label: part.model.channelLabel || channelLabel(part.key),
      model: part.model,
      axis: axisOf(part.key, part.model),
      replicates: replicates && part.unitModel ? { ...replicates, unitModel: part.unitModel } : undefined,
    }));
    // A per-cell channel without an axis (no cells) is left out; a statistic frames its own.
    return [first, ...rest].flatMap((part) => (part.axis || stat ? [{ ...part, axis: part.axis ?? { range: [0, 1], major: [], minor: [] } }] : []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellModel, extraModels, cells, stat, cellRange, gatingRange, valueMin, valueMax, channel, xAxisFrame, replicates, channelOptions]);
  // With a dimension on Pages, a page per value, one shown at a time with the pager.
  const pages = useMemo(
    () => heatmap ? [] : plottingPages({ ...BASE_PROPORTIONS_SETTINGS, valueKind, plotType, xAxis, populationsTogether: together, pageBy, channel, channels: channelParts?.map((part) => part.key) ?? [channel] }, channelChart ? null : model, cellModel, { groups: groupLevels, facets: facetLevels }),
    [heatmap, valueKind, plotType, xAxis, together, pageBy, channel, channelParts, channelChart, model, cellModel, groupLevels, facetLevels],
  );
  const currentPage = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const page = pages.length ? pages[currentPage] : undefined;
  const pageText = page === undefined || !shelves.pages[0]
    ? ""
    : panelDimensionText({ facet: page, group: page, population: page, channel: page }, shelves.pages[0], { group: proportionsFactorTitle(groupSel), facet: proportionsFactorTitle(facetSel), channels: Object.fromEntries((channelParts ?? []).map((part) => [part.key, part.label])) });
  /** The Order control for a Group or Facet picker's value: a workspace column's, or a line saying files follow the file list. */
  const orderControl = (label: string, factor: string, shown: readonly string[]) => {
    const column = metadataColumns.find((entry) => entry.name === factor);
    if (!column) return <span className="gl-prop-order-hint">{t("Files are drawn in the file list's order.")}</span>;
    if (!onColumnLevels) return null;
    return (
      <LevelOrderControl
        label={label}
        levels={shown}
        customised={!!column.levels?.length}
        hint={t("This order applies wherever the column is used.")}
        onReorder={(order) => onColumnLevels(column.name, columnLevelsAfterReorder(order, column.levels))}
        onReset={() => onColumnLevels(column.name, undefined)}
      />
    );
  };
  const toggle = <T,>(arr: T[], v: T) =>
    arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
  // As Illustration's export does, the page shown is written.
  const exportChart = (kind: "svg" | "png" | "pdf") =>
    void downloadChart("gl-prop-svg", heatmap ? "heatmap" : pages.length ? `proportions_page-${currentPage + 1}` : "proportions", kind);
  // The table the chart is drawn from. A per-cell chart's summaries are taken again on the cells'
  // linear values, as the Statistics tab takes them on Raw; the drawn model holds display values,
  // on which the whiskers are found. The same rows are shown under the chart; the function is
  // made again only when its inputs change, so the open table is not rebuilt for a redraw.
  const [heatmapMatrix, setHeatmapMatrix] = useState<HeatmapMatrix | null>(null);
  const chartDataTable = useMemo(() => () => {
    // A heatmap's table: a row per heatmap row in drawing order, each channel's statistic on its
    // display scale, then the row's events.
    if (heatmap) return heatmapDataTable(heatmapMatrix);
    const titles = { group: proportionsFactorTitle(groupSel), unit: proportionsFactorTitle(unitSel), facet: proportionsFactorTitle(facetSel) };
    const channelLabel = cellModel?.channelLabel ?? channel;
    const levels = { groups: groupLevels, facets: facetLevels, units: unitLevels };
    // With several channels, each channel's rows in turn, led by a Channel column.
    const parts = channelParts ?? [];
    if (stat && cellModel) {
      // With the populations together no test is drawn, so the table holds none.
      const statSettings = { statistic, errorBar, test: rankTest && !together, comparisons, comparisonsShow, xAxis, unitSel, plotType, panelWidth, height: chartHeight, fontTick, fontAxis };
      if (parts.length > 1) return channelsDataTable(parts.map((part) => ({ channel: part.label, table: statisticDataTable(part.model, statSettings, titles, "", levels) })));
      return statisticDataTable(cellModel, statSettings, titles, channelLabel, levels);
    } else if (cells && cellModel) {
      const rawOf = (key: string) => buildCellValuesModel({ ...modelSettings, valueKind, channel: key }, files, activeState, metadata, { values: "raw" });
      if (parts.length > 1) return channelsDataTable(parts.map((part) => ({ channel: part.label, table: cellsDataTable(rawOf(part.key), part.model, titles, "", { ...levels, xAxis }, part.replicates) })));
      const rawModel = rawOf(channel);
      return cellsDataTable(rawModel, cellModel, titles, channelLabel, { ...levels, xAxis }, replicates);
    }
    const names = new Map(files.map((entry) => [entry.id, entry.name]));
    const tests = rankTest && !composition
      ? {
          comparisons,
          comparisonsShow,
          paired: comparisonPaired({ valueKind, plotType, paired: pairedLines, unitSel }),
          ...(pAdjust === "chart" ? { pAdjust } : {}),
          ...(importedTests ? { imported: { tests: importedTests } } : {}),
          // As the chart tests: a line chart's reference groups untested, and a change from its baseline (defined below, read when the table is made).
          ...(plotType === "lines" && referenceGroups.length ? { untested: referenceGroups } : {}),
          ...(changeBaseline ? { change: { group: changeBaseline, kind: changeKind ?? "difference" } } : {}),
        }
      : undefined;
    // The unit column follows the chart's change from its baseline, with the tests on or off.
    const change: ChartChange | null = changeBaseline && !composition ? { group: changeBaseline, kind: changeKind ?? "difference" } : null;
    return proportionsDataTable(model, titles, (id) => names.get(id) ?? id, unitSel === SAMPLE_OPT || unitSel === NONE_OPT, levels, composition ? "parent" : proportionValue, tests, change);
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [heatmap, heatmapMatrix, stat, cells, model, cellModel, channelParts, channel, valueKind, modelSettings, files, metadata, activeState.gate_version, activeState.stored_hierarchies, dataRevisionKey, groupSel, unitSel, facetSel, groupLevels, facetLevels, unitLevels, statistic, errorBar, rankTest, together, comparisons, comparisonsShow, pairedLines, xAxis, plotType, proportionValue, panelWidth, chartHeight, fontTick, fontAxis, replicates, pAdjust, importedTests, referenceGroups, baselineGroup, changeKind]);
  const exportData = () => {
    const csv = plottingDataTableCsv(chartDataTable());
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(URL.createObjectURL(new Blob([csv], { type: "text/csv" })), `plotting_${heatmap ? "heatmap" : stat ? "statistic" : cells ? "cells" : "proportions"}_${stamp}.csv`);
  };
  // With pages, the page shown: the block records it, and the panels are the page's.
  const addToLayout = () => onAddToLayout?.(currentSettings(), page !== undefined ? ({ page } satisfies LayoutProportionsPanel) : undefined);
  const addPanelsToLayout = () => {
    const settings = currentSettings();
    onAddPanelsToLayout?.(settings, plottingPanelBlocks(settings, channelChart ? null : model, cellModel, levels, page, channelParts));
  };
  // Every page, a sheet each: each page named as the pager names it.
  const pageLabel = (value: string) => (shelves.pages[0] ? panelDimensionText({ facet: value, group: value, population: value, channel: value }, shelves.pages[0], { group: proportionsFactorTitle(groupSel), facet: proportionsFactorTitle(facetSel), channels: Object.fromEntries((channelParts ?? []).map((part) => [part.key, part.label])) }) : value);
  const addPagesToLayout = () => onAddPagesToLayout?.(currentSettings(), pages.map((value) => ({ label: pageLabel(value), page: value })));
  const addPanelPagesToLayout = () => {
    const settings = currentSettings();
    onAddPanelPagesToLayout?.(settings, pages.map((value) => ({ label: pageLabel(value), blocks: plottingPanelBlocks(settings, channelChart ? null : model, cellModel, levels, value, channelParts) })));
  };
  const pagesMenu = useEveryPageMenu();
  // A right-click on the chart: the Layout hand-offs and the exports, and the panel under the
  // pointer on its own. The panels are drawn in the order plottingPanelBlocks lists them, so the
  // panel's place among the chart's panels is its block.
  const [chartMenu, setChartMenu] = useState<ContextMenuState | null>(null);
  const addable = samples.length > 0 && nCat > 0 && drawable;
  const openChartMenu = (event: React.MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (!target.closest(".gl-prop-chart")) return;
    event.preventDefault();
    const clicked = target.closest("svg.gl-prop-panel");
    const drawn = [...event.currentTarget.querySelectorAll(".gl-prop-panels svg.gl-prop-panel")];
    const settings = currentSettings();
    const blocks = addable ? plottingPanelBlocks(settings, channelChart ? null : model, cellModel, levels, page, channelParts) : [];
    const block = clicked && blocks.length > 1 && blocks.length === drawn.length ? blocks[drawn.indexOf(clicked)] : undefined;
    const named = block?.panel as { channel?: string; facet?: string; group?: string; population?: string } | undefined;
    const panelName = named
      ? [named.channel && (channelParts?.find((part) => part.key === named.channel)?.label ?? named.channel), named.facet, named.group, named.population].filter(Boolean).join(" · ")
      : "";
    const layoutItems: MenuEntry[] = onAddToLayout
      ? [
          { label: t("Add the chart to Layout"), title: t("One block on the Layout tab, drawn there as it is here; its files and populations stay its own"), disabled: !addable, onClick: addToLayout },
          ...(pages.length > 1 && onAddPagesToLayout ? [{ label: t("Add every page to Layout"), title: t("A sheet per page, each with the chart's block"), disabled: !addable, onClick: addPagesToLayout } satisfies MenuEntry] : []),
          ...(block ? [{ label: t("Add this panel to Layout"), title: t("This panel alone, {panel}, as one block on the Layout tab", { panel: panelName }), onClick: () => onAddToLayout(settings, block.panel) } satisfies MenuEntry] : []),
          ...(onAddPanelsToLayout ? [{ label: t("Add panels to Layout"), title: t("A block per panel on the Layout tab, in the arrangement drawn here, and the legend as a block of its own"), disabled: !addable, onClick: addPanelsToLayout } satisfies MenuEntry] : []),
          "separator",
        ]
      : [];
    setChartMenu({
      x: event.clientX,
      y: event.clientY,
      label: t("Chart"),
      items: [
        ...layoutItems,
        { label: t("Export PNG"), onClick: () => exportChart("png") },
        { label: t("Export SVG"), onClick: () => exportChart("svg") },
        { label: t("Export PDF"), onClick: () => exportChart("pdf") },
        { label: t("Export the data (CSV)"), disabled: !drawable, onClick: exportData },
      ],
    });
  };
  // Under the test control: whether to compare every pair, which brackets to draw, and one line
  // saying what is tested and on what (comparisonDescription, which a Layout legend also gives).
  const comparisonGroups = cellModel ? new Set(cellModel.violins.map((violin) => violin.group)).size : new Set(model.perSample.map((row) => row.group)).size;
  // Imported tests and the adjustment over the chart are a proportion chart's.
  const proportionChart = !channelChart && !heatmap;
  const chartGroups = useMemo(() => columnValueOrder(model.perSample.map((row) => row.group), groupLevels), [model, groupLevels]);
  // A change from a baseline group, drawn by a boxplot, bars, points or lines while that group is in the chart.
  // Only a unit that is a metadata column (a donor) can have a value in two groups: a file is in one group, so with the file as the unit nothing pairs with the baseline.
  const unitRepeats = unitSel !== SAMPLE_OPT && unitSel !== NONE_OPT;
  const changeBaseline = proportionChart && PER_UNIT_PLOT_TYPES.includes(plotType) && unitRepeats && baselineGroup && chartGroups.includes(baselineGroup) ? baselineGroup : undefined;
  // The units a log2 ratio leaves out, having 0 in the baseline or in their own group: named under the control.
  const log2LeftOut = useMemo(
    () => (changeBaseline && changeKind === "log2ratio" ? log2RatioLeftOut(model.perSample, model.catLevels, proportionValue, changeBaseline) : []),
    [changeBaseline, changeKind, model, proportionValue],
  );
  // With every pair compared, the number of pairs each panel's Holm adjustment is over: a pair that
  // cannot be tested (a group with fewer than two values) is not counted. Unset where the tab does
  // not work it out (a per-cell chart's replicate marks, several channels): every pair of the groups.
  const holmFamilies = useMemo(() => {
    if (!rankTest || comparisons !== "pairwise" || together || changeBaseline) return undefined;
    if (stat && cellModel && (channelParts?.length ?? 0) <= 1) {
      const { panels } = statisticChartFrame(
        cellModel,
        { statistic, errorBar, test: true, comparisons, comparisonsShow, xAxis, unitSel, plotType: plotType === "bar" ? "bar" : plotType === "dots" ? "dots" : "box", panelWidth, height: chartHeight, fontTick, fontAxis },
        undefined,
        undefined,
        { groups: groupLevels, facets: facetLevels, units: unitLevels },
      );
      return pairsAdjustedOver(panels.map((panel) => panel.comparisons));
    }
    if (!channelChart && !heatmap && !composition) {
      const facets = model.hasFacet ? columnValueOrder(model.perSample.map((row) => row.facet ?? ""), facetLevels) : [null];
      const groups = columnValueOrder(model.perSample.map((row) => row.group), groupLevels);
      const tests = proportionPanelTests(model, facets, groups, proportionValue, { comparisons, comparisonsShow, paired: comparisonPaired({ valueKind, plotType, paired: pairedLines, unitSel }), ...(plotType === "lines" && referenceGroups.length ? { untested: referenceGroups } : {}) });
      return pairsAdjustedOver([...tests.values()].map((panel) => panel.pairs));
    }
    return undefined;
  }, [rankTest, comparisons, comparisonsShow, together, stat, cellModel, channelParts, statistic, errorBar, xAxis, unitSel, plotType, panelWidth, chartHeight, fontTick, fontAxis, groupLevels, facetLevels, unitLevels, channelChart, heatmap, model, proportionValue, valueKind, pairedLines, referenceGroups, changeBaseline]);
  const testDescription = comparisonDescription({ valueKind, plotType, test: rankTest, xAxis, populationsTogether: together, comparisons, paired: pairedLines, unitSel, statistic, proportionValue, replicateMarks, pAdjust, importedTests, referenceGroups, baselineGroup: changeBaseline, changeKind }, comparisonGroups - (changeBaseline ? 1 : 0), holmFamilies);
  const importedDrawn = useMemo(() => {
    if (!importedTests || !proportionChart) return { drawn: 0, severalFacets: [] as number[] };
    const facets = model.hasFacet ? columnValueOrder(model.perSample.map((row) => row.facet ?? ""), facetLevels) : [null];
    // The groups along x as the chart draws them: with a change, not the baseline nor a group with no change from it.
    const changed = changeBaseline
      ? new Set(changeFromBaseline(perUnitProps(model.perSample, model.catLevels.length), { group: changeBaseline, kind: changeKind ?? "difference" }).map((unit) => unit.group))
      : null;
    const groups = changed ? chartGroups.filter((group) => changed.has(group)) : chartGroups;
    // A line chart's reference groups take no part in its tests, as in the chart. The rows are placed
    // on the values the chart draws (with a change, the units' changes), as the chart and the table place them.
    const untested = plotType === "lines" && referenceGroups.length ? { untested: referenceGroups } : {};
    const change: ChartChange | null = changeBaseline ? { group: changeBaseline, kind: changeKind ?? "difference" } : null;
    const placed = placedImportedTests(model, facets, groups, proportionValue, { imported: { tests: importedTests }, change, ...untested });
    return { drawn: importedRowsDrawn(placed.tests.values(), comparisonsShow), severalFacets: placed.severalFacets };
  }, [importedTests, proportionChart, model, facetLevels, chartGroups, proportionValue, comparisonsShow, changeBaseline, changeKind, plotType, referenceGroups]);
  const takeTestsTable = (read: ReadTestsTable, groups?: [string, string]) => {
    setImportedTests(importedTestsOf(read, groups));
    setRankTest(true);
    setPendingTests(null);
    setImportMessage(
      t("{file}: {rows} rows read, the category from {category} and the p from {p}{raw}{skipped}.", {
        file: read.file,
        rows: read.rows.length,
        category: read.categoryColumn,
        p: read.pColumn,
        raw: read.adjusted ? "" : t(", drawn as given (the table has no adjusted p)"),
        skipped: read.skipped ? t("; {n} rows left out (no category or groups, or a p outside 0 to 1)", { n: read.skipped }) : "",
      }),
    );
  };
  const importTests = async () => {
    setImportMessage(null);
    setPendingTests(null);
    try {
      const accept = [".csv", ".tsv", ".txt"];
      const file = supportsFileSystemAccess()
        ? (await pickFileSource({ "text/csv": [".csv"], "text/tab-separated-values": [".tsv"], "text/plain": [".txt"] }, t("Table of tests")))?.file ?? null
        : (await pickFilesWithChooser(accept, false))?.[0]?.file ?? null;
      if (!file) return;
      const read = readTestsTable(await file.text(), file.name);
      if ("error" in read) setImportMessage(read.error);
      else if (!read.hasGroups) setPendingTests(read);
      else takeTestsTable(read);
    } catch (e) {
      setImportMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const [pendingA, setPendingA] = useState("");
  const [pendingB, setPendingB] = useState("");
  const importBox = (enabled: boolean) => (
    <div className="gl-prop-import-tests">
      <div className="gl-prop-import-tests-buttons">
        <button type="button" className="gl-mini-btn" disabled={!enabled} onClick={() => void importTests()} title={t("Read comparisons tested elsewhere (a differential abundance test in R, for example) from a .csv or .tsv: a category column (category, cluster_id or population), two groups (group1 and group2, or a comparison) and an adjusted p (p_adj, padj or FDR). They are drawn as brackets in place of the chart's own tests.")}>
          {importedTests ? t("Import other tests…") : t("Import tests…")}
        </button>
        {importedTests && (
          <button type="button" className="gl-mini-btn" onClick={() => { setImportedTests(null); setImportMessage(null); }} title={t("Draw the chart's own tests again")}>
            {t("Remove imported tests")}
          </button>
        )}
      </div>
      {pendingTests && (
        <div className="gl-prop-import-tests-groups" role="group" aria-label={t("Groups the imported tests compare")}>
          <p className="gl-hint">{t("{file} names no groups. Which two groups does it compare?", { file: pendingTests.file })}</p>
          <select aria-label={t("First group")} value={pendingA} onChange={(e) => setPendingA(e.target.value)}>
            <option value="">{t("Choose…")}</option>
            {chartGroups.map((group) => <option key={group} value={group}>{group}</option>)}
          </select>
          <select aria-label={t("Second group")} value={pendingB} onChange={(e) => setPendingB(e.target.value)}>
            <option value="">{t("Choose…")}</option>
            {chartGroups.map((group) => <option key={group} value={group}>{group}</option>)}
          </select>
          <button type="button" className="gl-mini-btn" disabled={!pendingA || !pendingB || pendingA === pendingB} onClick={() => takeTestsTable(pendingTests, [pendingA, pendingB])}>
            {t("Use these groups")}
          </button>
          <button type="button" className="gl-mini-btn" onClick={() => setPendingTests(null)}>{t("Cancel")}</button>
        </div>
      )}
      {importMessage && <p className="gl-hint" role="status">{importMessage}</p>}
      {importedTests && (
        <p className="gl-hint">
          {t("{drawn} of the {rows} imported comparisons are drawn in this chart; the others name a category or a group it does not have, two groups not both observed in any one panel, or an adjusted p of 0.05 or more where Brackets shows adjusted p < 0.05.", { drawn: importedDrawn.drawn, rows: importedTests.rows.length })}
        </p>
      )}
      {importedTests && importedDrawn.severalFacets.length > 0 && (
        <ul className="gl-hint" aria-label={t("Imported comparisons not drawn")}>
          {importedDrawn.severalFacets.slice(0, IMPORTED_SEVERAL_FACETS_LISTED).map((index) => {
            const row = importedTests.rows[index];
            return <li key={index}>{t("{category}, {group1} against {group2}: not drawn, because more than one facet holds both of its groups.", { category: row.category, group1: row.group1, group2: row.group2 })}</li>;
          })}
          {importedDrawn.severalFacets.length > IMPORTED_SEVERAL_FACETS_LISTED && (
            <li>{t("{n} more rows are not drawn for the same reason.", { n: importedDrawn.severalFacets.length - IMPORTED_SEVERAL_FACETS_LISTED })}</li>
          )}
        </ul>
      )}
    </div>
  );
  // `importable`: tests can be imported (which turns the test on) where the chart could draw them.
  const comparisonControls = (enabled: boolean, importable = enabled) => (
    <>
      <label className="gl-field-inline" title={t("Every pair of groups, each drawn as a bracket with its Holm-adjusted p, as well as the test across the groups")}>
        {t("Comparisons")}
        <select aria-label={t("Comparisons")} value={comparisons} disabled={!enabled || (proportionChart && !!importedTests)} onChange={(e) => setComparisons(e.target.value as ProportionsSettings["comparisons"])}>
          <option value="overall">{t("Overall")}</option>
          <option value="pairwise">{t("Pairwise")}</option>
        </select>
      </label>
      <label className="gl-field-inline" title={t("Draw every pair's bracket, or only those with an adjusted p below 0.05")}>
        {t("Brackets")}
        <select aria-label={t("Brackets")} value={comparisonsShow} disabled={!enabled || comparisons !== "pairwise"} onChange={(e) => setComparisonsShow(e.target.value as ProportionsSettings["comparisonsShow"])}>
          <option value="all">{t("All pairs")}</option>
          <option value="significant">{t("Adjusted p < 0.05")}</option>
        </select>
      </label>
      {proportionChart && (
        <label className="gl-field-inline" title={t("Each panel's own p values, or every p of the chart adjusted together by Benjamini–Hochberg, as differential abundance tests adjust over clusters")}>
          {t("Adjust p")}
          <select aria-label={t("Adjust p")} value={pAdjust} disabled={!enabled || !!importedTests} onChange={(e) => setPAdjust(e.target.value as NonNullable<ProportionsSettings["pAdjust"]>)}>
            <option value="panel">{t("Within each panel")}</option>
            <option value="chart">{t("Over the chart (Benjamini–Hochberg)")}</option>
          </select>
        </label>
      )}
      {proportionChart && importBox(importable)}
      {enabled && testDescription && <p className="gl-hint gl-prop-test-description">{testDescription}.</p>}
    </>
  );
  // The panels as drawn: at the size being dragged to, while the chart's corner is dragged.
  const drawnArrangement = { ...arrangement, panelWidth: drawnPanelWidth };
  const currentSettings = (): ProportionsSettings => ({
      ...modelSettings,
      valueKind,
      channel,
      channels: drawnChannels,
      xAxis,
      cellRange,
      violinBox,
      statistic,
      errorBar,
      test: rankTest,
      comparisons,
      comparisonsShow,
      ...(pAdjust === "chart" ? { pAdjust } : {}),
      ...(importedTests ? { importedTests } : {}),
      ...(referenceGroups.length ? { referenceGroups } : {}),
      ...(summaryMark ? { summaryMark } : {}),
      ...(baselineGroup ? { baselineGroup } : {}),
      ...(changeKind === "log2ratio" ? { changeKind } : {}),
      ...(shapeSel ? { shapeSel } : {}),
      ...(groupBlockSel ? { groupBlockSel } : {}),
      ...(barCounts ? { barCounts } : {}),
      ...(countFloor ? { countFloor } : {}),
      proportionValue,
      plotType,
      palette,
      averagePerUnit,
      fontTick: ownFontTick,
      fontAxis: ownFontAxis,
      fontLegend: ownFontLegend,
      followFigureStyle,
      ...(colourByPopulation ? { colourByPopulation: true } : {}),
      ...(populationsTogether ? { populationsTogether: true } : {}),
      ...(normalizeRidgelineStyle(ridgeline) ? { ridgeline } : {}),
      height: chartHeight,
      grid: showGrid,
      points: showPoints,
      paired: pairedLines,
      legend: showLegend,
      pointRadius,
      showN,
      replicateMarks,
      panelColumns,
      panelRows,
      pageBy,
      panelsPerRow,
      panelWidth,
      ...axisSettings,
      heatmapScale,
      heatmapPalette,
      heatmapClusterRows,
      heatmapClusterColumns,
      heatmapShowValues,
      heatmapCellSize,
    });

  return (
    <div
      className={`gl-tab-panel gl-tab-fill gl-plotting-workspace gl-plotting-headless section-${section}`}
    >
      <aside className="gl-plotting-inspector" aria-label="Plotting controls">
        <nav className="gl-presentation-tabs" aria-label="Plotting inspector">
          {["data", "plot", "arrange", "style", "export"].map((tab) => (
            <button
              key={tab}
              aria-pressed={section === tab}
              onClick={() => setSection(tab)}
            >
              {tab[0].toUpperCase() + tab.slice(1)}
            </button>
          ))}
          <TabIntroToggle intro={intro} />
        </nav>
        <section className="gl-plotting-files">
          <h3>{t("Files / samples")} <span>{t("{count} selected", { count: samples.length })}</span></h3>
          <FileChecklist
            files={files.map((file) => ({ id: file.id, name: file.name, metadata: metadata[file.id] }))}
            selected={selectedFiles}
            onChange={setSelectedFiles}
            checkedIds={checkedSampleIds}
            columns={[groupSel, unitSel, facetSel].filter((column, i, all) => column !== SAMPLE_OPT && column !== NONE_OPT && all.indexOf(column) === i)}
            levels={columnLevels}
            listClassName="gl-plotting-filelist"
          />
        </section>
        {categoryKind === "population" && (
          <section className="gl-plotting-populations" aria-label="Populations">
            <h3>Populations <span>{selectedPops.length} selected</span></h3>
            {onOpenGating && (
              <div className="gl-plotting-actions">
                <button type="button" className="gl-mini-btn" title={t("The populations' gates are drawn and changed on the Gating tab")} onClick={onOpenGating}>
                  {t("Edit gates")}
                </button>
              </div>
            )}
            {/* The parent the shares are of: changed by picking a population in the tree, which
                then offers that parent's descendants to tick. */}
            <div className="gl-plotting-parent">
              <span>{t("Parent")}: <strong>{state.populations[parentId]?.name ?? parentId}</strong></span>
              <button
                type="button"
                className="gl-mini-btn"
                aria-pressed={choosingParent}
                title={choosingParent ? undefined : t("Pick a population in the tree to compose within")}
                onClick={() => setChoosingParent((current) => !current)}
              >
                {choosingParent ? t("Cancel") : t("Change")}
              </button>
            </div>
            <PopulationChecklist
              compact
              heading={false}
              label="Composition parent and populations"
              rows={choosingParent
                ? treeRows.map(({ popId, depth, isLastPath }) => ({ key: popId, name: state.populations[popId]?.name ?? popId, depth, isLastPath, color: populationColorOf(state.populations[popId]) }))
                : armRows.map(({ popId, depth, isLastPath }) => ({ key: popId, name: state.populations[popId]?.name ?? popId, depth: depth + 1, isLastPath, color: populationColorOf(state.populations[popId]) }))}
              selected={choosingParent ? [] : selectedPops}
              onToggle={(popId) => setSelectedPops(() => toggle(selectedPops, popId))}
              pick={choosingParent ? {
                current: parentId,
                title: (name) => t("Compose within {name}", { name }),
                onPick: (popId) => {
                  setParentSel(popId);
                  setSelectedPops(state.populations[popId]?.children.filter((id) => state.populations[id]) ?? []);
                  setChoosingParent(false);
                },
              } : undefined}
              actions={choosingParent ? undefined : <>
                <button type="button" className="gl-mini-btn" onClick={() => setSelectedPops([...childIds])} title="The parent's direct children: a plain partition">
                  Children
                </button>
                <button type="button" className="gl-mini-btn" onClick={() => setSelectedPops(armRows.map((r) => r.popId))} title="Every population beneath the parent; deeper ones nest inside their parents">
                  All
                </button>
                <button type="button" className="gl-mini-btn" onClick={() => setSelectedPops([])}>
                  None
                </button>
              </>}
            />
            {!choosingParent && armRows.length === 0 && <p className="gl-hint">This population has nothing beneath it to compose.</p>}
          </section>
        )}
        <div className="gl-control-sections" aria-label="Plotting settings">
          <section
            className="gl-control-section gl-prop-section-plot"
            aria-labelledby="prop-plot-heading"
          >
            <span id="prop-plot-heading" className="gl-control-section-label">
              {t("Chart")}
            </span>
            <div className="gl-control-section-body">
              <label className="gl-check" title={t("Each population's share of its parent, per file or replicate unit")}>
                <input
                  type="radio"
                  name="prop-value"
                  checked={!channelChart && !heatmap}
                  onChange={() => chooseValueKind("proportion")}
                />
                {t("Proportions")}
              </label>
              <label className="gl-check" title={t("A channel's value in every cell of each population, such as cell size by forward scatter")}>
                <input
                  type="radio"
                  name="prop-value"
                  checked={cells}
                  onChange={() => chooseValueKind("cells")}
                />
                {t("Channel per cell (violins, boxes)")}
              </label>
              <label className="gl-check" title={t("A channel's median, mean or geometric mean in each replicate unit's cells of each population, such as a marker's median per donor")}>
                <input
                  type="radio"
                  name="prop-value"
                  checked={stat}
                  onChange={() => chooseValueKind("statistic")}
                />
                {t("Channel statistic per sample (points, bars)")}
              </label>
              <label className="gl-check" title={t("A row per population in each file or replicate unit, a column per channel, each cell the channel's median or mean on its display scale, as the Illustration tab's summary heatmap")}>
                <input
                  type="radio"
                  name="prop-value"
                  checked={heatmap}
                  onChange={() => chooseValueKind("heatmap")}
                />
                {t("Summary heatmap (populations × channels)")}
              </label>
              {!heatmap && <h3>{t("Plot type")}</h3>}
              {!heatmap && PLOT_TYPES_BY_VALUE[valueKind].map((type) => (
                <label key={type} className="gl-check" title={plotTypeHint(type)}>
                  <input
                    type="radio"
                    name="prop-type"
                    checked={plotType === type}
                    disabled={type === "splitViolin" && !canSplit}
                    onChange={() => setPlotType(type)}
                  />
                  {t(PLOT_TYPE_LABELS[type])}
                </label>
              ))}
              {!channelChart && !heatmap && (
                <>
                  <label className="gl-field-inline" title={composition ? t("A stacked bar is the composition of the parent") : t("What each replicate unit's value is: the population's share of its parent, of the file's root population, or its events, as the Statistics tab gives them")}>
                    {t("Value")}
                    <select aria-label={t("Value")} value={proportionValue} disabled={composition} onChange={(e) => setProportionValue(e.target.value as ProportionsSettings["proportionValue"])}>
                      <option value="parent">{t("% of parent")}</option>
                      <option value="total">{t("% of total")}</option>
                      <option value="count">{t("Count")}</option>
                    </select>
                  </label>
                  {composition && (
                    <>
                      <label className="gl-check" title={t("Each bar's events over its group's files, written above it")}>
                        <input type="checkbox" checked={!!barCounts} onChange={(e) => setBarCounts(e.target.checked || undefined)} />
                        {t("Event counts")}
                      </label>
                      {barCounts && (
                        <label className="gl-field-inline" title={t("A bar with fewer events than this has its count written in red; empty, none")}>
                          {t("Floor")}
                          <AxisLimitField value={countFloor ?? null} placeholder={t("none")} aria-label={t("Floor")} onCommit={(value) => setCountFloor(value !== null && value > 0 ? Math.round(value) : undefined)} />
                        </label>
                      )}
                    </>
                  )}
                  {PER_UNIT_PLOT_TYPES.includes(plotType) && (
                    <label className="gl-field-inline" title={unitRepeats ? t("Each replicate unit's value as its change from its own value in this group, which is then left off the x axis; each group's changes are tested against 0") : t("A change from a baseline group pairs each replicate unit with its own value there. With the file as the unit, each file is in one group and nothing pairs: choose a unit such as a donor on the Data tab.")}>
                      {t("Change from")}
                      <select aria-label={t("Change from")} value={changeBaseline ?? ""} disabled={!unitRepeats} onChange={(e) => setBaselineGroup(e.target.value || undefined)}>
                        <option value="">{t("None")}</option>
                        {chartGroups.map((group) => (
                          <option key={group} value={group}>{group}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {changeBaseline && (
                    <label className="gl-field-inline" title={t("The difference from the baseline (percentage points, or events), or log2 of the ratio to it")}>
                      {t("Change as")}
                      <select aria-label={t("Change as")} value={changeKind ?? "difference"} onChange={(e) => setChangeKind(e.target.value === "log2ratio" ? "log2ratio" : undefined)}>
                        <option value="difference">{t("Difference")}</option>
                        <option value="log2ratio">{t("log2 ratio")}</option>
                      </select>
                    </label>
                  )}
                  {log2LeftOut.length > 0 && (
                    <p className="gl-hint gl-prop-log2-left-out">{t("Left out of the log2 ratio and its test, with 0 in {baseline} or in their own group: {list}", { baseline: changeBaseline ?? "", list: log2LeftOut.join("; ") })}</p>
                  )}
                  {(plotType === "dots" || plotType === "lines") && (
                    <label className="gl-field-inline" title={t("The mark at each group: the mean with its error bar, the median as a line, or none")}>
                      {t("Summary")}
                      <select aria-label={t("Summary")} value={summaryMark ?? (plotType === "lines" ? "none" : "mean")} onChange={(e) => setSummaryMark(e.target.value as ProportionsSettings["summaryMark"])}>
                        <option value="mean">{t("Mean and error bar")}</option>
                        <option value="median">{t("Median")}</option>
                        <option value="none">{t("None")}</option>
                      </select>
                    </label>
                  )}
                  {(plotType === "bar" || ((plotType === "dots" || plotType === "lines") && (summaryMark ?? (plotType === "lines" ? "none" : "mean")) === "mean")) && (
                    <label className="gl-field-inline">
                      {t("Error bar")}
                      <select aria-label={t("Error bar")} value={errorBar} onChange={(e) => setErrorBar(e.target.value as ProportionsSettings["errorBar"])}>
                        <option value="sd">SD</option>
                        <option value="sem">SEM</option>
                      </select>
                    </label>
                  )}
                  {plotType === "lines" && (
                    <div className="gl-prop-reference-groups" role="group" aria-label={t("Reference groups")}>
                      <span className="gl-field-label" title={t("Groups drawn as grey open points beside the lines, never joined or tested: controls or donors beside a time axis")}>{t("Reference groups")}</span>
                      {chartGroups.map((group) => (
                        <label key={group} className="gl-check">
                          <input
                            type="checkbox"
                            checked={referenceGroups.includes(group)}
                            onChange={(e) => setReferenceGroups((held) => (e.target.checked ? [...held, group] : held.filter((g) => g !== group)))}
                          />
                          {group}
                        </label>
                      ))}
                      {(unitSel === SAMPLE_OPT || unitSel === NONE_OPT) && (
                        <p className="gl-hint">{t("Lines join each replicate unit across the groups. With the file as the unit, each file is in one group and nothing is joined: choose a unit such as a donor on the Data tab.")}</p>
                      )}
                    </div>
                  )}
                  <label className="gl-check" title={composition ? t("Draw a boxplot, bars or points to test between the groups") : t("Wilcoxon rank-sum for two groups, Kruskal-Wallis for more, on one value per replicate unit")}>
                    <input type="checkbox" checked={rankTest} disabled={composition} onChange={(e) => setRankTest(e.target.checked)} />
                    {t("Rank test between groups")}
                  </label>
                  {comparisonControls(rankTest && !composition, !composition)}
                </>
              )}
              {(channelChart || heatmap) && (
                <>
                  <span className="gl-ctl-sep" />
                  <label className="gl-field-inline">
                    {t("Channel")}
                    <select aria-label={t("Channel")} value={channel} onChange={(e) => chooseChannel(e.target.value)}>
                      {channelOptions.map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <details className="gl-prop-channels">
                    <FoldSummary>
                      <span title={heatmap ? t("Draw more channels, each a column of the heatmap, in the order ticked") : t("Draw more channels, each in panels of its own on its own value axis")}>
                        {extraChannels.length ? t("Channels: {count}", { count: String(extraChannels.length + 1) }) : t("More channels")}
                      </span>
                    </FoldSummary>
                    <ChannelChecklist
                      label={t("More channels")}
                      options={channelOptions.filter((option) => option.key !== channel)}
                      checked={extraChannels}
                      onToggle={toggleChannels}
                    />
                  </details>
                  {heatmap && (
                    <>
                      <label className="gl-field-inline" title={t("Of each channel's display values, the events of a row's files pooled, as the Illustration heatmap takes it")}>
                        {t("Statistic")}
                        <select aria-label={t("Statistic")} value={statistic === "mean" ? "mean" : "median"} onChange={(e) => setStatistic(e.target.value as ProportionsSettings["statistic"])}>
                          <option value="median">{t("Median")}</option>
                          <option value="mean">{t("Mean")}</option>
                        </select>
                      </label>
                      <label className="gl-field-inline">
                        {t("Scale")}
                        <select aria-label={t("Heatmap scale")} value={heatmapScale} onChange={(e) => setHeatmapScale(e.target.value as ProportionsSettings["heatmapScale"])}>
                          <option value="column_quantile">{t("Per channel, 1st to 99th percentile")}</option>
                          <option value="column_minmax">{t("Per channel, minimum to maximum")}</option>
                          <option value="column_zscore">{t("Per channel, z-score")}</option>
                          <option value="row_minmax">{t("Per row, minimum to maximum")}</option>
                          <option value="none">{t("Unscaled")}</option>
                        </select>
                      </label>
                      <label className="gl-check" title={t("Order the rows by average-linkage clustering, with a dendrogram; off, they follow the populations and files")}>
                        <input type="checkbox" checked={heatmapClusterRows} onChange={(e) => setHeatmapClusterRows(e.target.checked)} />
                        {t("Cluster rows")}
                      </label>
                      <label className="gl-check" title={t("Order the channels by average-linkage clustering, with a dendrogram; off, they follow the order ticked")}>
                        <input type="checkbox" checked={heatmapClusterColumns} onChange={(e) => setHeatmapClusterColumns(e.target.checked)} />
                        {t("Cluster channels")}
                      </label>
                      <TabIntro intro={intro}>
                        {t("Each row is a population in one file, or in the files of one replicate unit pooled, ordered by group when a Group is chosen. Each column is a channel. A cell is the median or mean of the channel's display values (as the Gating tab draws them) over the row's events, computed as the Illustration tab's summary heatmap computes it, so the two tabs agree; the scale then colours each channel or row.")}
                      </TabIntro>
                    </>
                  )}
                  {stat && (
                    <>
                      <label className="gl-field-inline">
                        {t("Statistic")}
                        <select aria-label={t("Statistic")} value={statistic} onChange={(e) => setStatistic(e.target.value as ProportionsSettings["statistic"])}>
                          <option value="median">{t("Median")}</option>
                          <option value="mean">{t("Mean")}</option>
                          <option value="geomean">{t("Geometric mean")}</option>
                        </select>
                      </label>
                      <label className="gl-field-inline" title={plotType === "box" ? t("A boxplot shows the quartiles, not an error bar") : undefined}>
                        {t("Error bar")}
                        <select aria-label={t("Error bar")} value={errorBar} disabled={plotType === "box"} onChange={(e) => setErrorBar(e.target.value as ProportionsSettings["errorBar"])}>
                          <option value="sd">SD</option>
                          <option value="sem">SEM</option>
                        </select>
                      </label>
                      <label className="gl-check" title={together ? t("The rank test compares the groups within a panel of one population; with the populations side by side in one panel there is none") : xAxis === "groups" ? t("Wilcoxon rank-sum for two groups, Kruskal-Wallis for more, on one value per replicate unit") : t("Put the groups along x to test between them")}>
                        <input type="checkbox" checked={rankTest} disabled={xAxis !== "groups" || together} onChange={(e) => setRankTest(e.target.checked)} />
                        {t("Rank test between groups")}
                      </label>
                      {comparisonControls(rankTest && xAxis === "groups" && !together)}
                      <TabIntro intro={intro}>
                        {t("Each point is one replicate unit: the statistic of the channel's linear values in the unit's cells of a population, its files pooled, as the Statistics tab computes it on Raw values. A unit with no cell of a population has no point for it. The axis is linear, so a bar's length and an error bar read as values. A box spans the units' quartiles, its whiskers reaching the furthest units within 1.5 × the interquartile range (Tukey); a bar is the mean with SD or SEM. The rank test compares the groups' unit values in each panel, never the cells.")}
                      </TabIntro>
                    </>
                  )}
                  {cells && (
                  <>
                  <label className="gl-field-inline" title={t("The channel's range on the Gating tab, so the axis matches a gating plot of the channel; or the range of the cells drawn")}>
                    {t("Value axis")}
                    <select aria-label={t("Value axis")} value={cellRange} onChange={(e) => setCellRange(e.target.value as "gating" | "fit")}>
                      <option value="gating">{t("As on the Gating tab")}</option>
                      <option value="fit">{t("Fit to the cells")}</option>
                    </select>
                  </label>
                  <label className="gl-check">
                    <input
                      type="checkbox"
                      checked={violinBox}
                      disabled={plotType !== "violin" && plotType !== "splitViolin"}
                      onChange={(e) => setViolinBox(e.target.checked)}
                    />
                    {t("Median and quartiles inside")}
                  </label>
                  <label className="gl-field-inline" title={t("Draw each replicate unit's median or mean of its own cells as a point over the pooled cells; the unit is set under Grouping")}>
                    {t("Replicates")}
                    <select aria-label={t("Replicates")} value={replicateMarks} onChange={(e) => setReplicateMarks(e.target.value as ProportionsSettings["replicateMarks"])}>
                      <option value="none">{t("(none)")}</option>
                      <option value="median">{t("Median")}</option>
                      <option value="mean">{t("Mean")}</option>
                    </select>
                  </label>
                  {replicateOn && (
                    <label className="gl-check" title={together ? t("The rank test compares the groups within a panel of one population; with the populations side by side in one panel there is none") : xAxis === "groups" ? t("Wilcoxon rank-sum for two groups, Kruskal-Wallis for more, on one value per replicate unit, never on the cells") : t("Put the groups along x to test between them")}>
                      <input type="checkbox" checked={rankTest} disabled={xAxis !== "groups" || together} onChange={(e) => setRankTest(e.target.checked)} />
                      {t("Rank test between groups")}
                    </label>
                  )}
                  {replicateOn && comparisonControls(rankTest && xAxis === "groups" && !together)}
                  <TabIntro intro={intro}>
                    {t("Each violin or box holds every cell of a population in a group, the group's files pooled, on the channel's display scale as the Gating tab draws it. A violin's width is a kernel density of the cells (Silverman's bandwidth), scaled to the same greatest width for every violin. A box spans the quartiles and its whiskers reach the furthest cells within 1.5 × the interquartile range (Tukey); cells beyond them are not drawn one by one. Hover a violin for its cells, files and median.")}
                  </TabIntro>
                  </>
                  )}
                </>
              )}
            </div>
          </section>

          <section
            className="gl-control-section gl-control-section-wide gl-prop-section-data"
            aria-labelledby="prop-data-heading"
          >
            <span id="prop-data-heading" className="gl-control-section-label">
              {t("Grouping")}
            </span>
            <div className="gl-control-section-body">
              {/* Population or Division, drawn only when Division can be chosen: a division
                  profile is applied and the chart is a proportion chart. */}
              {hasDivision && !channelChart && !heatmap && (
                <>
                  <label className="gl-check">
                    <input
                      type="radio"
                      name="prop-cat"
                      checked={categoryKind === "population"}
                      onChange={() => setCategoryKind("population")}
                    />
                    {t("Population")}
                  </label>
                  <label className="gl-check">
                    <input
                      type="radio"
                      name="prop-cat"
                      checked={categoryKind === "division"}
                      onChange={() => setCategoryKind("division")}
                    />
                    {t("Division")}
                  </label>
                </>
              )}
              <label className="gl-field-inline">
                {t("Group")}
                <select
                  value={groupSel}
                  onChange={(e) => setGroupSel(e.target.value)}
                >
                  {factorOptions}
                </select>
              </label>
              {orderControl(t("Group"), groupSel, groupLevels)}
              <label
                className="gl-field-inline"
                title={cells && !replicateOn ? t("A per-cell chart pools the cells of a group's files; choose Replicates under Plot to mark each unit") : composition && !averagePerUnit ? t("A pooled stacked bar has no replicate units; tick Average per unit or draw a boxplot") : undefined}
              >
                {t("Replicate unit")}
                <select
                  value={unitSel}
                  disabled={!heatmap && ((cells && !replicateOn) || (composition && !averagePerUnit))}
                  onChange={(e) => setUnitSel(e.target.value)}
                >
                  {factorOptions}
                </select>
              </label>
              {!heatmap && (<>
              <label className="gl-field-inline">
                {t("Facet")}
                <select
                  value={facetSel}
                  onChange={(e) => setFacetSel(e.target.value)}
                >
                  <option value={NONE_OPT}>{t("(none)")}</option>
                  {factorOptions}
                </select>
              </label>
              {facetSel !== NONE_OPT && orderControl(t("Facet"), facetSel, facetLevels)}
              {!channelChart && (
                <>
                  <label className="gl-field-inline" title={t("Each replicate unit's points in the shape of its value of this column, in every panel, with a key to the shapes")}>
                    {t("Shape by")}
                    <select aria-label={t("Shape by")} value={shownColumn(shapeSel) ?? ""} disabled={composition} onChange={(e) => setShapeSel(e.target.value || undefined)}>
                      <option value="">{t("(none)")}</option>
                      {metadataColumns.map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="gl-field-inline" title={t("A dashed line between adjacent groups whose values of this column differ: conditions along a time axis")}>
                    {t("Blocks by")}
                    <select aria-label={t("Blocks by")} value={shownColumn(groupBlockSel) ?? ""} onChange={(e) => setGroupBlockSel(e.target.value || undefined)}>
                      <option value="">{t("(none)")}</option>
                      {metadataColumns.map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <TabIntro intro={intro}>
                {t("Group sets the bars of a stacked bar and the box colours of a boxplot. Facet draws a panel per value. A replicate unit is one observation in each group it has files in: a boxplot draws one point per unit, every unit drawn; its box spans the quartiles, and each whisker reaches the furthest unit within 1.5 × the interquartile range of its quartile (Tukey).")}
              </TabIntro>
              <label
                className="gl-check"
                title={composition
                  ? t("Each bar the mean of its replicate units' compositions, each unit weighted equally; off, the bar pools the group's events")
                  : t("A boxplot always takes one value per replicate unit")}
              >
                <input
                  type="checkbox"
                  checked={averagePerUnit}
                  disabled={channelChart || !composition}
                  onChange={(e) => setAveragePerUnit(e.target.checked)}
                />
                {t("Average per unit")}
              </label>
              <label className="gl-check">
                <input
                  type="checkbox"
                  checked={includeUngated}
                  disabled={channelChart}
                  onChange={(e) => setIncludeUngated(e.target.checked)}
                />
                {parentId === rootId ? t("Include ungated") : t("Include the rest of the parent")}
              </label>
              <TabIntro intro={intro}>Composition assigns events to their deepest selected population. Excluding ungated events renormalizes percentages to the selected populations.</TabIntro>
              </>)}
              {heatmap && (
                <TabIntro intro={intro}>
                  {t("In a heatmap, Group orders the rows, and the replicate unit decides them: each file is a row, or with a unit column chosen, the files sharing its value are pooled into one row.")}
                </TabIntro>
              )}
            </div>
          </section>

          <section
            className="gl-control-section gl-control-section-wide gl-prop-section-arrange"
            aria-labelledby="prop-arrange-heading"
          >
            <span id="prop-arrange-heading" className="gl-control-section-label gl-sr-only">
              {t("Arrange")}
            </span>
            <div className="gl-control-section-body">
              {heatmap ? (
                <p className="gl-hint">{t("A heatmap is one panel: its rows are set under Data, its columns under Plot.")}</p>
              ) : (
                <PanelLayoutControl
                  shelves={shelves}
                  label={dimensionLabel}
                  insideChoices={insideChoices}
                  insideHint={plotType === "ridgeline" ? t("Drawn as ridges, top to bottom.") : together ? t("Along the x axis, the populations side by side at each.") : t("Along the x axis.")}
                  canPlace={(dimension, shelf) => chartShelfAllowed(shelfSettings, dimension, shelf)}
                  onPlace={placeDimension}
                  note={arrangeNote}
                  summary={panelLayoutSummary(shelves, dimensionNoun, markNoun, panelsPerRow, t, together)}
                  perRow={
                    <label className="gl-field-inline">
                      {t("Per row")}
                      <NumberField
                        aria-label="Panels per row"
                        value={panelsPerRow}
                        min={1}
                        max={12}
                        integer
                        disabled={shelves.columns.length > 0 || shelves.rows.length > 0}
                        onCommit={setPanelsPerRow}
                      />
                    </label>
                  }
                />
              )}
            </div>
          </section>

          <section
            className="gl-control-section gl-control-section-wide gl-prop-section-appearance"
            aria-labelledby="prop-appearance-heading"
          >
            <span
              id="prop-appearance-heading"
              className="gl-control-section-label gl-sr-only"
            >
              {t("Appearance")}
            </span>
            <div className="gl-control-section-body">
              {heatmap ? (
                <>
                  <h3>{t("Colours")}</h3>
                  <label className="gl-field-inline">
                    {t("Palette")}
                    <select aria-label={t("Heatmap palette")} value={heatmapPalette} onChange={(e) => setHeatmapPalette(e.target.value as ProportionsSettings["heatmapPalette"])}>
                      <option value="rdylbu">{t("Red–yellow–blue")}</option>
                      <option value="blue_white_yellow_red">{t("Blue–white–yellow–red")}</option>
                      <option value="viridis">Viridis</option>
                      <option value="heat">{t("Heat")}</option>
                    </select>
                  </label>
                  <h3>{t("Summary heatmap")}</h3>
                  <label className="gl-field-inline">
                    {t("Cell size")}
                    <NumberField aria-label={t("Heatmap cell size")} value={heatmapCellSize} min={12} max={120} integer onCommit={setHeatmapCellSize} />
                    px
                  </label>
                  <label className="gl-check" title={t("Write each cell's value in it, where the cell is large enough")}>
                    <input type="checkbox" checked={heatmapShowValues} onChange={(e) => setHeatmapShowValues(e.target.checked)} />
                    {t("Show values")}
                  </label>
                  <FigureTypography
                    following={followFigureStyle}
                    onFollow={setFollowFigureStyle}
                    sizes={[
                      { key: "fontTick", value: fontTick, min: 5, max: 20, onCommit: setFontTick },
                      { key: "fontAxis", value: fontAxis, min: 5, max: 24, onCommit: setFontAxis },
                    ]}
                  />
                </>
              ) : (<>
              <h3>{t("Colours")}</h3>
              <label className="gl-field-inline" title={coloursPopulations ? t("Population colours are set in the population tree") : undefined}>
                {t("Palette")}
                <select
                  value={palette}
                  disabled={coloursPopulations}
                  onChange={(e) => setPalette(e.target.value as PaletteName)}
                >
                  {OVERLAY_PALETTES.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {coloursPopulations && <span className="gl-hint">{t("Population colours are set in the population tree")}</span>}
              {xAxis === "groups" && valueKind !== "proportion" && (
                <label className="gl-check" title={t("Colour each mark by its panel's population in place of its group, as an Illustration summary panel does")}>
                  <input
                    type="checkbox"
                    checked={colourByPopulation || populationsTogether}
                    disabled={populationsTogether}
                    onChange={(event) => setColourByPopulation(event.target.checked)}
                  />
                  {t("Colour by population")}
                </label>
              )}
              <h3>{t("Size")}</h3>
              <label className="gl-field-inline">
                {t("Plot height")}
                <NumberField value={chartHeight} min={140} max={800} integer onCommit={setChartHeight} />
              </label>
              <label className="gl-field-inline" title={t("Each panel's width in pixels, its margins included; 0 fits it to its contents")}>
                {t("Panel width")}
                <NumberField
                  aria-label="Panel width"
                  value={panelWidth}
                  min={0}
                  max={800}
                  integer
                  onCommit={(value) => setPanelWidth(normalizePanelWidth(value))}
                />
              </label>
              <button
                type="button"
                className="gl-mini-btn"
                disabled={!illustrationPanelSize}
                title={illustrationPanelSize ? t("Make each panel the size of an Illustration panel, so the chart sits beside the figure's plots at the same scale") : t("Open the Illustration tab to make a figure first")}
                onClick={matchIllustration}
              >
                {t("Match Illustration panel size")}
              </button>
              <h3>{t("Display")}</h3>
              <label className="gl-check">
                <input
                  type="checkbox"
                  checked={showGrid}
                  onChange={(event) => setShowGrid(event.target.checked)}
                />
                Grid lines
              </label>
              <label className="gl-check">
                <input
                  type="checkbox"
                  checked={showLegend}
                  onChange={(event) => setShowLegend(event.target.checked)}
                />
                Show legend
              </label>
              <label className="gl-check" title={plotType === "box" ? undefined : t("A boxplot draws one point per replicate unit; a stacked bar has none")}>
                <input
                  type="checkbox"
                  checked={showPoints}
                  disabled={cells || composition || plotType === "dots"}
                  onChange={(event) => setShowPoints(event.target.checked)}
                />
                {t("Show replicate points")}
              </label>
              <label className="gl-check" title={plotType !== "box" ? t("Lines join a unit's points across a boxplot's groups") : unitSel === SAMPLE_OPT ? t("Each file is its own unit, so no unit sits in two groups; choose a Replicate unit such as donor") : t("Join each replicate unit's points across the groups, for a design with each unit in every group")}>
                <input
                  type="checkbox"
                  checked={pairedLines}
                  disabled={channelChart || plotType !== "box" || unitSel === SAMPLE_OPT}
                  onChange={(event) => setPairedLines(event.target.checked)}
                />
                {t("Join each unit across groups")}
              </label>
              <label className="gl-check" title={t("Write each mark's n under its label: a violin's or box's cells, or the replicate units a box, bar or point summary stands on")}>
                <input
                  type="checkbox"
                  checked={showN}
                  onChange={(event) => setShowN(event.target.checked)}
                />
                {t("Show n")}
              </label>
              {xAxis === "groups" && valueKind !== "proportion" && (
                <label className="gl-check" title={t("Draw every population in one panel, side by side at each group and coloured by population, as an Illustration summary panel does")}>
                  <input
                    type="checkbox"
                    checked={populationsTogether}
                    onChange={(event) => setPopulationsTogether(event.target.checked)}
                  />
                  {t("Populations side by side in one panel")}
                </label>
              )}
              <label className="gl-field-inline">
                {t("Point size")}
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.5}
                  value={pointRadius}
                  disabled={cells || composition || (plotType !== "dots" && !showPoints)}
                  onChange={(event) => setPointRadius(+event.target.value)}
                />
              </label>
              {plotType === "ridgeline" && (
                <>
                  <h3>{t("Ridges")}</h3>
                  <label className="gl-field-inline" title={t("How far each ridge overlaps the row above it, as a fraction of its height")}>
                    {t("Overlap")}
                    <input
                      type="range"
                      aria-label={t("Ridge overlap")}
                      min={RIDGELINE_RANGES.overlap[0]}
                      max={RIDGELINE_RANGES.overlap[1]}
                      step={0.05}
                      value={ridgeline.overlap}
                      onChange={(event) => setRidgeline({ overlap: +event.target.value })}
                    />
                  </label>
                  <label className="gl-check" title={ridgeline.outline === "none" ? t("A ridge with no outline keeps its fill") : undefined}>
                    <input
                      type="checkbox"
                      checked={ridgeline.fill}
                      disabled={ridgeline.outline === "none"}
                      onChange={(event) => setRidgeline({ fill: event.target.checked })}
                    />
                    {t("Fill")}
                  </label>
                  <label className="gl-field-inline">
                    {t("Fill opacity")}
                    <input
                      type="range"
                      aria-label={t("Fill opacity")}
                      min={RIDGELINE_RANGES.fillOpacity[0]}
                      max={RIDGELINE_RANGES.fillOpacity[1]}
                      step={0.05}
                      value={ridgeline.fillOpacity}
                      disabled={!ridgeline.fill}
                      onChange={(event) => setRidgeline({ fillOpacity: +event.target.value })}
                    />
                  </label>
                  <label className="gl-field-inline">
                    {t("Outline")}
                    <select aria-label={t("Outline")} value={ridgeline.outline} onChange={(event) => setRidgeline({ outline: event.target.value as RidgelineStyle["outline"] })}>
                      <option value="colour">{t("Ridge colour")}</option>
                      <option value="black">{t("Black")}</option>
                      <option value="none" disabled={!ridgeline.fill}>{t("None")}</option>
                    </select>
                  </label>
                  <label className="gl-field-inline">
                    {t("Outline width")}
                    <NumberField
                      aria-label={t("Outline width")}
                      value={ridgeline.outlineWidth}
                      min={RIDGELINE_RANGES.outlineWidth[0]}
                      max={RIDGELINE_RANGES.outlineWidth[1]}
                      step={0.25}
                      disabled={ridgeline.outline === "none"}
                      onCommit={(value) => setRidgeline({ outlineWidth: value })}
                    />
                  </label>
                  <label className="gl-field-inline" title={t("Label the ridges beside every panel, or only beside the first panel of each row of panels")}>
                    {t("Ridge labels")}
                    <select aria-label={t("Ridge labels")} value={ridgeline.labels} onChange={(event) => setRidgeline({ labels: event.target.value as RidgelineStyle["labels"] })}>
                      <option value="every">{t("On every panel")}</option>
                      <option value="first">{t("On the first panel of each row")}</option>
                    </select>
                  </label>
                </>
              )}
              <h3>{t("Value axis")}</h3>
              <label
                className="gl-field-inline"
                title={channelChart
                  ? t("In the channel's measured units, placed through its transform; blank is automatic")
                  : !channelChart && !composition && proportionValue === "count"
                    ? t("In events; blank is automatic")
                    : t("In per cent; blank is automatic")}
              >
                {t("Min")}
                <AxisLimitField aria-label="Value axis minimum" value={valueMin} placeholder={t("auto")} onCommit={setValueMin} />
              </label>
              <label className="gl-field-inline">
                {t("Max")}
                <AxisLimitField aria-label="Value axis maximum" value={valueMax} placeholder={t("auto")} onCommit={setValueMax} />
              </label>
              <label
                className="gl-check"
                title={cells
                  ? t("A per-cell axis is the channel's range on the Gating tab or fitted to the cells")
                  : composition
                    ? t("A stacked bar is a composition from 0 to 100%")
                    : plotType === "bar"
                      ? t("A bar's length is its value, so bars always start at zero")
                      : t("Start the axis at zero; off, fit it to the values with headroom")}
              >
                <input
                  type="checkbox"
                  checked={plotType === "bar" || valueFromZero}
                  disabled={cells || composition || plotType === "bar"}
                  onChange={(event) => setValueFromZero(event.target.checked)}
                />
                {t("Start at zero")}
              </label>
              <label
                className="gl-check"
                title={composition && !channelChart
                  ? t("A stacked bar's axis is 0 to 100% in every panel")
                  : cells && cellRange === "gating"
                    ? t("The Gating tab's range is the same in every panel; choose Fit to the cells to fit each panel")
                    : t("One value axis over every panel, so the panels compare; off, each panel fits its own")}
              >
                <input
                  type="checkbox"
                  checked={sharesValueAxis({ valueKind, plotType, xAxis, shareValueAxis }) || (cells && cellRange === "gating")}
                  disabled={(composition && !channelChart) || (cells && cellRange === "gating")}
                  onChange={(event) => setShareValueAxis(event.target.checked)}
                />
                {t("Same axis in every panel")}
              </label>
              <FigureTypography
                following={followFigureStyle}
                onFollow={setFollowFigureStyle}
                sizes={[
                  { key: "fontTick", value: fontTick, min: 5, max: 20, onCommit: setFontTick },
                  { key: "fontAxis", value: fontAxis, min: 5, max: 24, onCommit: setFontAxis },
                  { key: "fontLegend", value: fontLegend, min: 5, max: 20, onCommit: setFontLegend },
                ]}
              />
              </>)}
            </div>
          </section>

          <section
            className="gl-control-section gl-prop-section-export"
            aria-labelledby="prop-export-heading"
          >
            <span id="prop-export-heading" className="gl-control-section-label gl-sr-only">
              {t("Export")}
            </span>
            <div className="gl-control-section-body">
              {onAddToLayout && <h3>{t("To the Layout tab")}</h3>}
              {onAddToLayout && (
                <div className="gl-plotting-actions gl-prop-layout-actions">
                  <button
                    type="button"
                    className="gl-mini-btn"
                    disabled={heatmap ? !heatmapMatrix : samples.length === 0 || nCat === 0 || !drawable}
                    title={t("One block on the Layout tab, drawn there as it is here; its files and populations stay its own")}
                    onClick={(event) => pagesMenu.open(event, pages.length, addToLayout, onAddPagesToLayout && addPagesToLayout)}
                  >
                    {t("Add to Layout")}
                  </button>
                  {onAddPanelsToLayout && (
                    <button
                      type="button"
                      className="gl-mini-btn"
                      disabled={heatmap || samples.length === 0 || nCat === 0 || !drawable}
                      title={t("A block per panel on the Layout tab, in the arrangement drawn here, and the legend as a block of its own; under a sheet's file iteration, panels that differ only in their populations are drawn for each file")}
                      onClick={(event) => pagesMenu.open(event, pages.length, addPanelsToLayout, onAddPanelPagesToLayout && addPanelPagesToLayout)}
                    >
                      {t("Add panels to Layout")}
                    </button>
                  )}
                  {pagesMenu.menu}
                </div>
              )}
              <h3>{t("Export current page")}</h3>
              <div className="gl-plotting-actions">
              <button
                className="gl-mini-btn"
                title={t("The chart and its legend as a PNG at 300 dpi")}
                onClick={() => exportChart("png")}
              >
                PNG
              </button>
              <button
                className="gl-mini-btn"
                title={t("The chart and its legend as an SVG: shapes and text stay editable")}
                onClick={() => exportChart("svg")}
              >
                SVG
              </button>
              <button
                className="gl-mini-btn"
                title={t("The chart and its legend as a vector PDF")}
                onClick={() => exportChart("pdf")}
              >
                PDF
              </button>
              <button
                className="gl-mini-btn"
                title={t("The table the chart is drawn from, as CSV, in measured units: counts and percentages per file, each violin's cells and quartiles, or each replicate unit's statistic")}
                disabled={!drawable}
                onClick={exportData}
              >
                {t("Data (CSV)")}
              </button>
              </div>
              {pages.length > 0 && <p className="gl-hint">{t("Export writes the page shown, page {n} of {count}.", { n: currentPage + 1, count: pages.length })}</p>}
            </div>
          </section>
        </div>
      </aside>
      <div className="gl-prop-body">
        <ContextMenu menu={chartMenu} onClose={() => setChartMenu(null)} />
        <div className="gl-prop-chart-scroll" onContextMenu={openChartMenu}>
          {treeOff && chartTreeElsewhere ? (
            <p className="gl-plotting-warning gl-plotting-tree-elsewhere" role="status">
              {chartTreeElsewhere.name === null
                ? t("This chart was made on a tree that has since been deleted; its populations are gone, so nothing is drawn. A new chart uses the current tree.")
                : t("This chart was made on the tree \"{tree}\", which is not the current tree, so nothing is drawn. Making \"{tree}\" current draws it again; a new chart uses the current tree.", { tree: chartTreeElsewhere.name })}
            </p>
          ) : null}
          {cellModel?.excluded.length ? (
            <p className="gl-plotting-warning" role="status">
              {t("{count} files excluded: selected populations are missing, ambiguous, or structurally changed. {names}", { count: String(cellModel.excluded.length), names: cellModel.excluded.join(", ") })}
            </p>
          ) : null}
          {cellModel?.partial?.length ? (
            <p className="gl-plotting-warning" role="status">
              {t("Populations not drawn in some files: missing, ambiguous, or structurally changed there. {list}", { list: partialList(cellModel.partial) })}
            </p>
          ) : null}
          {cellModel?.noChannel.length ? (
            <p className="gl-plotting-warning" role="status">
              {t("{count} files have no channel {channel} and are left out: {names}", { count: String(cellModel.noChannel.length), channel, names: cellModel.noChannel.join(", ") })}
            </p>
          ) : null}
          {model.excluded?.length ? (
            <p className="gl-plotting-warning" role="status">
              {model.excluded.length} files excluded:{" "}
              {categoryKind === "division" ? "the population the division was fitted in is" : "selected populations are"}{" "}
              missing, ambiguous, or structurally changed.{" "}
              {model.excluded.join(", ")}
            </p>
          ) : null}
          {model.partial?.length ? (
            <p className="gl-plotting-warning" role="status">
              {t("Populations not drawn in some files: missing, ambiguous, or structurally changed there. {list}", { list: partialList(model.partial) })}
            </p>
          ) : null}
          {composition && model.overlapping?.length ? (
            <p className="gl-plotting-warning" role="status">
              {t("{names} share events with another selected population that is not nested in them. A stacked bar draws each event once, in the first population in tree order, so these are drawn smaller than they are; the boxplot shows each population whole.", { names: model.overlapping.join(", ") })}
            </p>
          ) : null}
          {categoryKind === "division" &&
            divisionSamples.length < samples.length && (
              <div className="gl-hint gl-panel-hint" role="status">
                {samples.length - divisionSamples.length} sample
                {samples.length - divisionSamples.length === 1 ? "" : "s"}{" "}
                without a compatible division profile{" "}
                {samples.length - divisionSamples.length === 1 ? "is" : "are"}{" "}
                excluded.
              </div>
            )}
          <div className="gl-prop-chart-frame" ref={chartFrameRef}>
          {heatmap ? (
            treeOff ? null : samples.length === 0 ? (
              <div className="gl-tab-empty">
                {files.length === 0 ? t("Open files or a workspace to plot.") : t("No file is ticked. Tick the files to draw under Data.")}
              </div>
            ) : (
              <PlottingHeatmap
                settings={currentSettings()}
                samples={files}
                state={activeState}
                metadata={metadata}
                columnLevels={columnLevels}
                dataRevisionKey={dataRevisionKey}
                fonts={{ fontTick, fontAxis }}
                onMatrix={setHeatmapMatrix}
              />
            )
          ) : samples.length === 0 || nCat === 0 || !drawable || (cells && !xAxisFrame) ? (
            <div className="gl-tab-empty">
              {files.length === 0
                ? t("Open files or a workspace to plot.")
                : samples.length === 0
                  ? t("No file is ticked. Tick the files to draw under Data.")
                  : channelChart && !channel
                    ? t("Choose a channel to draw under Plot.")
                    : nCat === 0
                      ? t("No population is ticked. Tick the populations to draw in the Populations pane under Data.")
                      : cellModel && (cellModel.excluded.length || cellModel.noChannel.length)
                        ? t("None of the ticked files can be drawn; the note above says why.")
                        : cellModel
                          ? t("The ticked populations hold no cells in the ticked files.")
                          : t("None of the ticked files can be drawn; the note above says why.")}
            </div>
          ) : stat && cellModel ? (
            <StatisticChart
              model={cellModel}
              statistic={statistic}
              plotType={plotType === "bar" ? "bar" : plotType === "dots" ? "dots" : "box"}
              errorBar={errorBar}
              test={rankTest}
              comparisons={{ comparisons, comparisonsShow }}
              showN={showN}
              xAxis={xAxis}
              unitSel={unitSel}
              catColors={catColors}
              palette={palette}
              colourByPopulation={colourByPopulation}
              populationsTogether={populationsTogether}
              groupLevels={groupLevels}
              facetLevels={facetLevels}
              unitLevels={unitLevels}
              groupTitle={proportionsFactorTitle(groupSel)}
              facetTitle={proportionsFactorTitle(facetSel)}
              fonts={{ tick: fontTick, axis: fontAxis, legend: fontLegend }}
              appearance={{ height: drawnHeight, showGrid, showLegend, showPoints, pointRadius }}
              arrangement={drawnArrangement}
              page={page}
              axisSettings={axisSettings}
              channels={channelParts}
            />
          ) : cellModel && xAxisFrame ? (
            <CellValuesChart
              model={cellModel}
              plotType={cellPlotType(plotType)}
              xAxis={xAxis}
              violinBox={violinBox}
              showN={showN}
              axis={xAxisFrame}
              replicates={replicates}
              catColors={catColors}
              palette={palette}
              colourByPopulation={colourByPopulation}
              populationsTogether={populationsTogether}
              groupLevels={groupLevels}
              facetLevels={facetLevels}
              groupTitle={proportionsFactorTitle(groupSel)}
              facetTitle={proportionsFactorTitle(facetSel)}
              fonts={{ tick: fontTick, axis: fontAxis, legend: fontLegend }}
              appearance={{ height: drawnHeight, showGrid, showLegend }}
              arrangement={drawnArrangement}
              page={page}
              axisOptions={{ ...axisOptions, shared: axisOptions.shared || cellRange === "gating" }}
              channels={channelParts}
              ridgeline={ridgeline}
            />
          ) : (
            <ProportionsChart
              plotType={plotType === "bar" ? "bar" : plotType === "dots" ? "dots" : plotType === "lines" ? "lines" : plotType === "stacked" ? "stacked" : plotType === "donut" ? "donut" : "box"}
              proportionValue={proportionValue}
              errorBar={errorBar}
              test={rankTest}
              comparisons={{ comparisons, comparisonsShow }}
              showN={showN}
              unitSel={unitSel}
              model={model}
              catColors={catColors}
              palette={palette}
              groupLevels={groupLevels}
              facetLevels={facetLevels}
              averagePerUnit={averagePerUnit}
              populations={state.populations}
              valueTitle={proportionsValueTitle(categoryKind, categoryKind === "division" ? divisionWithinName(model.divisionWithin) : parentId === rootId ? null : (state.populations[parentId]?.name ?? null), includeUngated, composition ? "parent" : proportionValue)}
              groupTitle={proportionsFactorTitle(groupSel)}
              facetTitle={proportionsFactorTitle(facetSel)}
              fonts={{ tick: fontTick, axis: fontAxis, legend: fontLegend }}
              appearance={{
                height: drawnHeight,
                showGrid,
                showPoints,
                paired: pairedLines,
                showLegend,
                pointRadius,
              }}
              arrangement={drawnArrangement}
              page={page}
              axisOptions={axisOptions}
              pAdjust={pAdjust === "chart" ? pAdjust : undefined}
              importedTests={importedTests}
              referenceGroups={referenceGroups}
              summaryMark={summaryMark}
              baselineGroup={changeBaseline}
              changeKind={changeKind}
              unitShapes={unitShapes}
              groupBlocks={groupBlocks}
              barCounts={composition && !!barCounts}
              countFloor={countFloor}
              unitLevels={unitLevels}
              unitLabel={unitSel === SAMPLE_OPT || unitSel === NONE_OPT ? (id) => files.find((entry) => entry.id === id)?.name ?? id : undefined}
              unitTitle={proportionsFactorTitle(unitSel)}
            />
          )}
          {!(samples.length === 0 || nCat === 0 || !drawable || (cells && !xAxisFrame)) && (
            <ChartResizeHandle
              frame={() => chartFrameRef.current}
              panelWidth={panelWidth}
              height={chartHeight}
              onPreview={setDragSize}
              onCommit={(size) => {
                setPanelWidth(normalizePanelWidth(size.panelWidth));
                setChartHeight(size.height);
              }}
              onFit={() => setPanelWidth(0)}
            />
          )}
          </div>
          {pages.length > 0 && drawable && nCat > 0 && (
            <div className="gl-prop-pager" role="group" aria-label={t("Pages")}>
              <button className="gl-mini-btn" type="button" disabled={currentPage === 0} aria-label={t("Previous page")} onClick={() => setPageIndex(currentPage - 1)}>
                {t("Previous")}
              </button>
              <span>
                {t("Page {n} of {count}", { n: currentPage + 1, count: pages.length })}
                {pageText ? ` · ${pageText}` : ""}
              </span>
              <button className="gl-mini-btn" type="button" disabled={currentPage >= pages.length - 1} aria-label={t("Next page")} onClick={() => setPageIndex(currentPage + 1)}>
                {t("Next")}
              </button>
            </div>
          )}
        </div>
        {(heatmap ? !!heatmapMatrix : drawable && nCat > 0) && <PlottingDataTableView build={chartDataTable} onDownloadCsv={exportData} />}
      </div>
    </div>
  );
}

// Serialize the complete chart for download: SVG direct, PDF as vector art, PNG at 300 dpi via canvas.
async function downloadChart(containerId: string, name: string, kind: "svg" | "png" | "pdf") {
  const composed = composeProportionsChartSvg(containerId);
  if (!composed) return;
  const { root, width, height } = composed;
  finishExportSvg(root, { widthPx: width, heightPx: height });
  if (kind === "pdf") {
    // CSS pixels are 1/96 inch; PDF points are 1/72 inch.
    const w = width * 72 / 96, h = height * 72 / 96;
    const { jsPDF } = await import("jspdf");
    const pdf = new jsPDF({ orientation: w >= h ? "landscape" : "portrait", unit: "pt", format: [w, h], compress: true });
    if (await pdfVectorPage(pdf, root, { width: w, height: h })) pdf.save(`${name}.pdf`);
    return;
  }
  const xml = new XMLSerializer().serializeToString(root);
  const blob = new Blob([`<?xml version="1.0"?>\n${xml}`], {
    type: "image/svg+xml",
  });
  if (kind === "svg") {
    triggerDownload(URL.createObjectURL(blob), `${name}.svg`);
    return;
  }
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.onload = () => {
    const scale = 300 / 96;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    URL.revokeObjectURL(url);
    void pngBlob(canvas, 300).then((b) => triggerDownload(URL.createObjectURL(b), `${name}.png`), () => undefined);
  };
  img.onerror = () => URL.revokeObjectURL(url);
  img.src = url;
}
function triggerDownload(href: string, filename: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
