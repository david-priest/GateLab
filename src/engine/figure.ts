import type { CoreState, GatingDerived } from "../store";
import { populationColorOf } from "./palettes";
import { recomputeGating } from "../store";
import { canonicalGateId, storeHierarchy, type StoredHierarchy } from "./hierarchies";
import { drawnRaw, type TransformSpec } from "./models";
import { transformFromSpec, type Sample } from "./sample";
import { linearScatterTicks, logicleTicks, scatterTicks, withoutPiledTicks } from "./ticks";
import { populationTreeOrder } from "./populations";
import { populationBranchGateOrder } from "./branchGates";
import { columnValueOrder } from "./levelOrder";
import {
  buildIllustrationPayload,
  type GateOverlay,
  type IllustrationOptions,
} from "./illustration";
import { allocateCombinedSampleCaps } from "./multiSamplePlot";
import { gateGeometryKey, pooledGateAgreement, pooledGateOverlays } from "./pooledPlot";
import { computeRangeFromValues } from "./strategy";
import type { IllustrationConfig } from "./workspace";
import { exactMedian } from "./heatmap";
import { isFigureSpec } from "./figureSchema";
import type { FigureChartSettings } from "./proportionsSettings";
import { templateOf } from "./groups";
import {
  legacyIllustrationLayout,
  normalizeIllustrationLayout,
} from "./illustrationLayout";

export interface FigurePopulation {
  hierarchyId: string;
  populationId: string;
  label: string;
}
/**
 * What a chart plot draws, as the Plotting tab's settings name it: a channel's value in each cell
 * (a violin or a box per population), a statistic of the channel in each file (a point per file,
 * with a box from three files), or the populations' shares of their common parent (a stacked bar
 * per file). The files and populations are the panel's; the channel is the plot's `x`.
 */
export interface FigureChart extends FigureChartSettings {
  valueKind: "cells" | "statistic" | "proportion";
  /** violin or box for cells; box for a statistic (points alone under three files); stacked for a proportion. */
  plotType: "violin" | "box" | "stacked";
  statistic?: "median" | "mean" | "geomean";
  /** Draw each violin's median and quartiles inside it; absent means on. */
  violinBox?: boolean;
  /** Name the populations under the panel; absent means on. */
  populationLabels?: boolean;
  /**
   * One panel for all files: the plot is drawn once for the files of the row (or column) it would
   * otherwise draw a panel per file for, its panel spanning their cells. Absent means off.
   */
  summary?: boolean;
  /** Name the files (or groups) under a summary's marks; absent means off where it spans columns under their headings, else on. */
  fileLabels?: boolean;
}
export interface FigurePlot {
  id: string;
  name: string;
  x: string;
  y: string;
  type: "biplot" | "histogram" | "heatmap" | "chart";
  /**
   * The channels of a summary heatmap plot (a column each), a histogram plot (a panel each, as a
   * plot of its own along the plots dimension) or a biplot's x axis (likewise, crossed with
   * `yChannels`), in this order; `x` is kept as the first of them for readers that know one
   * channel. Absent means `x` alone. Ignored for charts.
   */
  channels?: string[];
  /**
   * A biplot's y channels, each crossed with every x channel as a plot of its own along the plots
   * dimension; `y` is kept as the first of them. Absent means `y` alone. Ignored for the other types.
   */
  yChannels?: string[];
  /** What a plot of type "chart" draws; ignored for the other types. */
  chart?: FigureChart;
  population?: FigurePopulation;
  /**
   * Populations drawn overlaid in each of this plot's panels, each in its own colour, as the four
   * quadrants of a quadrant gate in one histogram. Set, the plot takes neither `population` nor the
   * figure's populations, and other plots are unaffected.
   */
  populations?: FigurePopulation[];
  /**
   * Draw the figure's populations together in each of this plot's panels, as a plot with its own
   * `populations` draws those, following the figure's selection as it changes. Absent means off.
   */
  together?: boolean;
}
export type FigureDimension =
  | "samples"
  | "populations"
  | "plots"
  /**
   * The x (or y) channels of the plots that take several on that axis (a biplot's `channels` or
   * `yChannels`, a histogram's `channels`), a value each. Unplaced, a plot's channels ride along
   * the plots dimension instead, a plot per channel or pair.
   */
  | "xchannels"
  | "ychannels"
  | `metadata:${string}`
  /** A population metadata field, from the Metadata tab's population table: groups the populations. */
  | `popmeta:${string}`;
export interface FigureSpec {
  version: 1;
  name: string;
  sampleIds: string[];
  populations: FigurePopulation[];
  plots: FigurePlot[];
  rows: FigureDimension[];
  columns: FigureDimension[];
  pages: FigureDimension[];
  composition: "separate" | "overlay" | "pool";
  /** Shared by channel across the figure's files, fitted per file, or the Gating tab's own ranges. */
  scalePolicy: "shared" | "individual" | "gating";
  /**
   * The user set the axis policy. Without it, a saved "shared" is the default of the versions
   * before the Gating tab's axes could be followed, and loads as "gating".
   */
  scalePolicyChosen?: boolean;
  transforms: Record<string, TransformSpec>;
  showGates: boolean;
  /**
   * Draw on each panel only the gates of its population's branch: those drawn on it and on its
   * descendants. Absent means on; false draws every gate sharing the panel's channels.
   */
  branchGatesOnly?: boolean;
  panelSize: number;
  overlayPopulations?: boolean;
  /** The figure's data selection is independent of the gating sidebar. */
  samplePopulations?: Record<string, FigurePopulation[]>;
  /** Explicitly reviewed sample-local correspondence, keyed by the selected source reference. */
  populationOverrides?: Record<string, Record<string, string>>;
  /**
   * Where the figure draws each gate's label, as an offset from the gate in display units,
   * keyed by the gate's id in the tree the figure was made on (a copy's gate maps to it). The
   * Gating tab keeps its own placement: panels are smaller, so labels are placed again here.
   */
  /**
   * Label placements a figure kept for itself before placements were the gate's own, kept in
   * the trees: the Illustration tab moves them into the store on load and clears this.
   */
  labelOffsets?: Record<string, [number, number]>;
}
export interface FigureSample {
  id: string;
  name: string;
  fileName?: string;
  sample: Sample;
  hierarchyId: string;
  metadata?: Record<string, string>;
}
export interface FigureSource extends FigureSample {
  tree: StoredHierarchy;
  gating: GatingDerived;
}
export interface FigureValue {
  dimension: FigureDimension;
  id: string;
  label: string;
}
export interface FigurePanel {
  key: string;
  samples: string[];
  population: FigurePopulation;
  populations?: FigurePopulation[];
  plot: FigurePlot;
  row: number;
  column: number;
  /** A summary panel (`chart.summary`): how many of the page's rows and columns it covers, from its own. */
  span?: { rows: number; columns: number };
  /**
   * A summary panel's cells, in the figure's order: each covered cell's heading (its files or
   * metadata values), its files, and its metadata values where a metadata column is on the shelf.
   */
  cells?: { label: string; samples: string[]; group?: string }[];
  /** A cell a summary panel covers, drawn by it: that panel's key. It draws nothing itself. */
  coveredBy?: string;
}
export interface FigurePage {
  key: string;
  label: string;
  rows: FigureValue[][];
  columns: FigureValue[][];
  panels: FigurePanel[];
}
export type PopulationResolution =
  | { status: "matched" | "tailored" | "changed"; id: string }
  | { status: "missing" | "ambiguous"; id?: never };

/** Snapshot the active tree as well as parked trees; never switch the user's active hierarchy. */
export function figureHierarchies(
  state: CoreState,
): Record<string, StoredHierarchy> {
  const active = state.hierarchies.find(
    (h) => h.id === state.active_hierarchy_id,
  )!;
  return {
    ...state.stored_hierarchies,
    [active.id]: storeHierarchy(active, state),
  };
}

/** Immediate provenance edges, not labels, establish correspondence. Cycle guards also protect legacy imports. */
export function populationLineage(
  ref: FigurePopulation,
  trees: Record<string, StoredHierarchy>,
): string[] {
  const path: string[] = [];
  let hid = ref.hierarchyId,
    pid = ref.populationId;
  while (hid && pid) {
    const key = JSON.stringify([hid, pid]);
    if (path.includes(key)) break;
    path.push(key);
    const tree = trees[hid];
    const parent = tree?.source_population_ids?.[pid];
    if (!parent || !tree.source_hierarchy_id) break;
    pid = parent;
    hid = tree.source_hierarchy_id;
  }
  return path;
}

export function canonicalPopulation(
  ref: FigurePopulation,
  trees: Record<string, StoredHierarchy>,
): FigurePopulation {
  const [hierarchyId, populationId] = JSON.parse(
    populationLineage(ref, trees).at(-1)!,
  ) as [string, string];
  return {
    hierarchyId,
    populationId,
    label: trees[hierarchyId]?.populations[populationId]?.name ?? ref.label,
  };
}

/**
 * The population a Layout plot names, in the file's tree. As named when the tree has it. When it
 * does not (a workspace reopened with the file on another copy of the tree, or the plot added
 * while another file was viewed), the tree the id belongs to is found among the workspace's
 * trees and the population followed into this file's tree by provenance; failing that, a
 * population of the same name, when the tree has exactly one. `templateTreeId` names the tree
 * the id was taken from when the caller knows it.
 */
export function resolvePopulationInTree(
  populationId: string,
  tree: StoredHierarchy,
  trees: Record<string, StoredHierarchy>,
  templateTreeId?: string,
): { id: string; missing: boolean } {
  if (tree.populations[populationId]) return { id: populationId, missing: false };
  const origins = templateTreeId && trees[templateTreeId]?.populations[populationId]
    ? [templateTreeId]
    : Object.keys(trees).filter((treeId) => treeId !== tree.id && trees[treeId].populations[populationId]);
  for (const hierarchyId of origins) {
    const resolved = resolveFigurePopulation({ hierarchyId, populationId, label: "" }, tree, trees);
    if (resolved.id) return { id: resolved.id, missing: false };
  }
  const name = origins.length ? trees[origins[0]].populations[populationId]?.name : undefined;
  if (name) {
    const sameName = Object.keys(tree.populations).filter((id) => tree.populations[id].name === name);
    if (sameName.length === 1) return { id: sameName[0], missing: false };
  }
  return { id: populationId, missing: true };
}

export function resolveFigurePopulation(
  ref: FigurePopulation,
  tree: StoredHierarchy,
  trees: Record<string, StoredHierarchy>,
): PopulationResolution {
  if (ref.hierarchyId === tree.id && tree.populations[ref.populationId])
    return { status: "matched", id: ref.populationId };
  const lineage = new Set(populationLineage(ref, trees));
  const candidates = Object.keys(tree.populations).filter((id) =>
    populationLineage(
      { hierarchyId: tree.id, populationId: id, label: "" },
      trees,
    ).some((key) => lineage.has(key)),
  );
  if (!candidates.length) return { status: "missing" };
  if (candidates.length > 1) return { status: "ambiguous" };
  const id = candidates[0];
  const seen = new Set<string>();
  function drift(
    current: StoredHierarchy,
    pid: string,
  ): "matched" | "tailored" | "changed" {
    const key = JSON.stringify([current.id, pid]);
    if (seen.has(key)) return "matched";
    seen.add(key);
    const parent = trees[current.source_hierarchy_id ?? ""],
      pop = current.populations[pid];
    if (!pop) return "changed";
    if (!parent) return "matched";
    const sourceId = current.source_population_ids?.[pid] ?? "",
      sourcePop = parent.populations[sourceId];
    if (!sourcePop) return "changed";
    const references = pop.gate_refs.map((r) => ({
      ...r,
      gate_id: current.source_gate_ids?.[r.gate_id] ?? r.gate_id,
    }));
    if (
      JSON.stringify(references) !== JSON.stringify(sourcePop.gate_refs) ||
      pop.gate_logic !== sourcePop.gate_logic ||
      (pop.parent_id
        ? current.source_population_ids?.[pop.parent_id]
        : null) !== sourcePop.parent_id
    )
      return "changed";
    let tailored = false;
    for (const ref of pop.gate_refs) {
      const own = current.gates[ref.gate_id],
        original = parent.gates[current.source_gate_ids?.[ref.gate_id] ?? ""];
      if (
        !own ||
        !original ||
        own.gate_type !== original.gate_type ||
        own.x_channel !== original.x_channel ||
        own.y_channel !== original.y_channel
      )
        return "changed";
      tailored ||= gateGeometryKey(own) !== gateGeometryKey(original);
    }
    // Parent gates determine this population's membership too, including across copy generations.
    const inherited = [
      pop.parent_id ? drift(current, pop.parent_id) : "matched",
      drift(parent, sourceId),
    ];
    if (inherited.includes("changed")) return "changed";
    return tailored || inherited.includes("tailored") ? "tailored" : "matched";
  }
  return { status: drift(tree, id), id };
}

export function figurePopulationOptions(
  trees: Record<string, StoredHierarchy>,
): FigurePopulation[] {
  const seen = new Set<string>();
  return Object.values(trees).flatMap((tree) =>
    populationTreeOrder(
      tree.populations,
      tree.root_population_id ?? "",
    ).flatMap(({ popId }) => {
      const ref = canonicalPopulation(
        {
          hierarchyId: tree.id,
          populationId: popId,
          label: tree.populations[popId].name,
        },
        trees,
      );
      const key = JSON.stringify([ref.hierarchyId, ref.populationId]);
      if (seen.has(key)) return [];
      seen.add(key);
      return [ref];
    }),
  );
}

export function migrateFigure(
  config: IllustrationConfig | null,
  samples: readonly FigureSample[],
  trees: Record<string, StoredHierarchy>,
  activeHierarchyId: string,
  x: string,
  y: string,
  /** What a figure made from nothing starts as; a saved figure or a legacy selection keeps its own. */
  defaults?: { composition?: FigureSpec["composition"]; name?: string },
): FigureSpec {
  if (config?.figure) {
    if (!isFigureSpec(config.figure))
      throw new Error("The saved figure settings are malformed.");
    const saved = structuredClone(config.figure);
    if (saved.scalePolicy === "shared" && !saved.scalePolicyChosen) saved.scalePolicy = "gating";
    return saved;
  }
  const tree = trees[activeHierarchyId];
  const refFor = (id: string): FigurePopulation => {
    const owner = Object.values(trees).find((h) => h.populations[id]);
    // Unresolvable legacy selections remain explicit errors, never silently become All Events.
    return owner
      ? canonicalPopulation(
          {
            hierarchyId: owner.id,
            populationId: id,
            label: owner.populations[id].name,
          },
          trees,
        )
      : {
          hierarchyId: activeHierarchyId,
          populationId: id,
          label: "Unavailable saved population",
        };
  };
  const populationIds = config
    ? config.popIds
    : [tree.active_population_id ?? tree.root_population_id ?? ""];
  const figure: FigureSpec = {
    version: 1,
    name: defaults?.name ?? "File / sample comparison",
    sampleIds: samples.map((s) => s.id),
    populations: populationIds.filter(Boolean).map(refFor),
    plots: (config?.xChannels ?? [x]).map((ch, i) => ({
      id: `plot-${i}`,
      name: samples[0]?.sample.labelForKey(ch) ?? ch,
      x: ch,
      y: config?.yChannel || y,
      type:
        config?.plotType === "heatmap"
          ? "heatmap"
          : config?.plotType === "histogram" || config?.yChannel === ""
            ? "histogram"
            : "biplot",
    })),
    rows: ["populations", "plots"],
    columns: ["samples"],
    pages: [],
    composition: config ? (config.combineSamples ? "pool" : "separate") : (defaults?.composition ?? "separate"),
    // A new figure shows each channel on the range the Gating tab shows it, where the Gating
    // tab has one; a channel it has not fitted spans the files' data as "shared" does.
    scalePolicy: "gating",
    transforms: {},
    showGates: true,
    panelSize: Math.max(240, config?.plotSize ?? 280),
    ...(config?.selectionMode === "matrix"
      ? {
          samplePopulations: Object.fromEntries(
            Object.entries(config.selectedPopulationsBySample ?? {}).map(
              ([id, ids]) => [id, ids.map(refFor)],
            ),
          ),
        }
      : {}),
  };
  if (config) {
    const old = normalizeIllustrationLayout(
      config.dimensionLayout,
      legacyIllustrationLayout(
        !!config.combineSamples,
        config.overlayPops || config.histLayout === "ridgeline",
      ),
    );
    const convert = (dims: typeof old.rows): FigureDimension[] =>
      dims.map((d) =>
        d === "files" ? "samples" : d === "channels" ? "plots" : d,
      );
    figure.rows = [...convert(old.rows), ...convert(old.overlay)];
    figure.columns = convert(old.columns);
    figure.composition = old.overlay.includes("files") ? "pool" : "separate";
    figure.overlayPopulations = old.overlay.includes("populations");
  }
  return captureFigureTransforms(figure, samples);
}

/**
 * The channels a summary heatmap plot draws, a column each: its `channels`, or `x` alone. A
 * figure that fails the schema makes its whole workspace unreadable, so `channels` is not checked
 * there: anything in it that is not a channel name is passed over here instead.
 */
export function heatmapChannels(plot: Pick<FigurePlot, "x" | "channels">): string[] {
  return plotChannelList(plot);
}

/** A histogram plot's channels, a panel each: its `channels`, or `x` alone; read as a heatmap's are. */
export function histogramChannels(plot: Pick<FigurePlot, "x" | "channels">): string[] {
  return plotChannelList(plot);
}

/**
 * A biplot's channel pairs, a plot each: every x channel (`channels`, or `x` alone) crossed with
 * every y channel (`yChannels`, or `y` alone), x running fastest within each y. A pair of a
 * channel with itself is left out unless it is the only pair.
 */
export function biplotChannelPairs(plot: Pick<FigurePlot, "x" | "y" | "channels" | "yChannels">): { x: string; y: string }[] {
  const xs = biplotAxisChannels(plot, "x");
  const ys = biplotAxisChannels(plot, "y");
  const pairs = ys.flatMap((y) => xs.map((x) => ({ x, y })));
  const distinct = pairs.filter((pair) => pair.x !== pair.y);
  return distinct.length ? distinct : pairs.slice(0, 1);
}

/** The channel dimensions, by axis. */
export const CHANNEL_DIMENSIONS = { x: "xchannels", y: "ychannels" } as const satisfies Record<"x" | "y", FigureDimension>;

/** A plot's channels on one axis when it takes several there, else null: a biplot on either axis, a histogram on x. */
export function severalAxisChannels(plot: FigurePlot, axis: "x" | "y"): string[] | null {
  const list = plot.type === "biplot" ? biplotAxisChannels(plot, axis) : plot.type === "histogram" && axis === "x" ? histogramChannels(plot) : [];
  return list.length > 1 ? list : null;
}

/** A biplot's channels on one axis: `channels` (x) or `yChannels` (y), else `x` or `y` alone. */
export function biplotAxisChannels(plot: Pick<FigurePlot, "x" | "y" | "channels" | "yChannels">, axis: "x" | "y"): string[] {
  return axis === "x" ? plotChannelList(plot) : channelList(plot.yChannels, plot.y);
}

/** The id along the plots dimension of one channel of a histogram plot with several, or of one pair of a biplot's. */
const PLOT_CHANNEL_SEPARATOR = "\u0000";

function plotChannelList(plot: Pick<FigurePlot, "x" | "channels">): string[] {
  return channelList(plot.channels, plot.x);
}

function channelList(channels: unknown, single: string): string[] {
  const listed = Array.isArray(channels) ? channels.filter((key): key is string => typeof key === "string" && key !== "") : [];
  return listed.length ? [...new Set(listed)] : single ? [single] : [];
}

export function captureFigureTransforms(
  figure: FigureSpec,
  samples: readonly FigureSample[],
): FigureSpec {
  const transforms = { ...figure.transforms };
  for (const key of new Set(
    figure.plots.flatMap((p) => (p.type === "heatmap" ? heatmapChannels(p) : p.type === "histogram" ? histogramChannels(p) : p.type === "biplot" ? biplotChannelPairs(p).flatMap((pair) => [pair.x, pair.y]) : [p.x])),
  )) {
    const sample = samples.find(
      (s) => s.sample.index(key) !== undefined,
    )?.sample;
    if (sample && !transforms[key]) transforms[key] = sample.transformSpec(key);
  }
  return { ...figure, transforms };
}

export function prepareFigureSource(
  source: FigureSample,
  tree: StoredHierarchy,
  state: CoreState,
): FigureSource {
  return {
    ...source,
    tree,
    gating: recomputeGating(source.sample, {
      ...state,
      ...tree,
      active_hierarchy_id: tree.id,
    }),
  };
}

/** A read-only projection: fixed figure transforms never mutate a Sample or the global Scales tab. */
export function figureDisplaySample(
  sample: Sample,
  specs: Record<string, TransformSpec>,
): Sample {
  const projected = Object.create(sample) as Sample;
  const columns = new Map<number, Float32Array>();
  const transforms = new Map(
    Object.entries(specs).map(([key, spec]) => [key, transformFromSpec(spec)]),
  );
  projected.displayColumn = (idx) => {
    if (columns.has(idx)) return columns.get(idx)!;
    const t = transforms.get(sample.channels[idx].key);
    const column = t
      ? Float32Array.from(sample.rawColumnData(idx), (value) =>
          t.forward(value),
        )
      : sample.displayColumn(idx);
    columns.set(idx, column);
    return column;
  };
  projected.rawToDisplay = (key, value) =>
    transforms.get(key)?.forward(value) ?? sample.rawToDisplay(key, value);
  projected.displayToRaw = (key, value) =>
    transforms.get(key)?.inverse(value) ?? sample.displayToRaw(key, value);
  projected.gateToDisplay = (gate, key, value) =>
    projected.rawToDisplay(key, drawnRaw(sample.gateToRaw(gate, key, value)));
  projected.displayToGate = (gate, key, value) =>
    sample.rawToGate(gate, key, projected.displayToRaw(key, value));
  projected.channelTicks = (idx, range) => {
    const key = sample.channels[idx].key,
      spec = specs[key],
      t = transforms.get(key);
    if (!spec || !t) return sample.channelTicks(idx, range);
    if (spec.kind === "identity") return linearScatterTicks(range);
    if (spec.kind === "logicle" || spec.kind === "hyperlog")
      return logicleTicks(
        (v) => t.forward(v),
        (v) => t.inverse(v),
        range,
        spec.T,
      );
    // A fixed biex axis is labelled as the live one is (Sample.channelTicks): logicle decades
    // bounded by its maxValue. Its table, like FlowJo's log and flog, pins values beyond its ends,
    // so ticks piled on an end are dropped (withoutPiledTicks).
    if (spec.kind === "biex")
      return withoutPiledTicks(logicleTicks(
        (v) => t.forward(v),
        (v) => t.inverse(v),
        range,
        spec.maxValue,
      ));
    return withoutPiledTicks(scatterTicks(
      (v) => t.forward(v),
      (v) => t.inverse(v),
      range,
      spec.kind === "asinh" ? spec.cofactor : 1,
    ));
  };
  // Gating always uses the original assay and the gate's recorded coordinate space.
  projected.gateAssayData = () => sample.gateAssayData();
  return projected;
}

function combinations(
  dimensions: FigureDimension[],
  values: Map<FigureDimension, FigureValue[]>,
): FigureValue[][] {
  return dimensions.reduce<FigureValue[][]>(
    (rows, dimension) =>
      rows.flatMap((row) =>
        (values.get(dimension) ?? []).map((value) => [...row, value]),
      ),
    [[]],
  );
}

export function layoutFigure(
  figure: FigureSpec,
  samples: readonly FigureSample[],
  trees?: Record<string, StoredHierarchy>,
  /** Per-population metadata, by population id, for `popmeta:` groupings; without it every population is "Unassigned". */
  populationMetadata?: Readonly<Record<string, Readonly<Record<string, string>>>>,
  /** The metadata columns' own orders of their levels, by column; a column without one is in file order. */
  columnLevels?: Readonly<Record<string, readonly string[]>>,
): FigurePage[] {
  if (
    !figure.sampleIds.length ||
    !figure.populations.length ||
    !figure.plots.length
  )
    return [];
  const selected: {
    id: string;
    name: string;
    metadata?: Record<string, string>;
  }[] = figure.sampleIds.map(
    (id) =>
      samples.find((s) => s.id === id) ?? {
        id,
        name: "Missing file",
        metadata: {},
      },
  );
  const placed = new Set<FigureDimension>([...figure.rows, ...figure.columns, ...figure.pages]);
  const values = new Map<FigureDimension, FigureValue[]>([
    [
      "samples",
      selected.map((s) => ({ dimension: "samples", id: s.id, label: s.name })),
    ],
    [
      "populations",
      figure.populations.map((p, i) => ({
        dimension: "populations",
        id: String(i),
        label: p.label,
      })),
    ],
    [
      "plots",
      // A plot's channels ride along this dimension while their axis's channel dimension is not
      // placed: a histogram of several channels is a plot per channel, named by the plot and the
      // channel, and a biplot of several x or y channels a plot per pair, named by the plot and the
      // channels that vary. Every other plot is one value.
      figure.plots.flatMap((p) => {
        const along = (axis: "x" | "y") => (placed.has(CHANNEL_DIMENSIONS[axis]) ? null : severalAxisChannels(p, axis));
        const xs = along("x"), ys = along("y");
        if (!xs && !ys) return [{ dimension: "plots" as const, id: p.id, label: p.name }];
        const pairs = (ys ?? [undefined]).flatMap((y) => (xs ?? [undefined]).map((x) => ({ x, y })));
        // A channel against itself is left out here only when both axes are known along this
        // dimension; with one axis placed, the panel leaves it out instead.
        const fixed = (axis: "x" | "y") => (severalAxisChannels(p, axis) ? undefined : p[axis]);
        const distinct = p.type !== "biplot" ? pairs : pairs.filter((pair) => {
          const x = pair.x ?? fixed("x"), y = pair.y ?? fixed("y");
          return x === undefined || y === undefined || x !== y;
        });
        return (distinct.length ? distinct : pairs.slice(0, 1)).map((pair) => ({
          dimension: "plots" as const,
          // A histogram's id names its channel alone, as before y channels could vary.
          id: [p.id, pair.x ?? "", ...(p.type === "biplot" ? [pair.y ?? ""] : [])].join(PLOT_CHANNEL_SEPARATOR),
          label: `${p.name} · ${[pair.x, pair.y].filter((c): c is string => c !== undefined).join(" × ")}`,
        }));
      }),
    ],
    ...(["x", "y"] as const).map((axis): [FigureDimension, FigureValue[]] => [
      CHANNEL_DIMENSIONS[axis],
      [...new Set(figure.plots.flatMap((p) => severalAxisChannels(p, axis) ?? []))].map((channel) => ({ dimension: CHANNEL_DIMENSIONS[axis], id: channel, label: channel })),
    ]),
  ]);
  const populationValue = (ref: FigurePopulation, field: string) =>
    populationMetadata?.[ref.populationId]?.[field] ?? "Unassigned";
  for (const dimension of [...figure.rows, ...figure.columns, ...figure.pages])
    if (dimension.startsWith("metadata:")) {
      const name = dimension.slice(9);
      values.set(
        dimension,
        columnValueOrder(selected.map((s) => s.metadata?.[name] ?? "Unassigned"), columnLevels?.[name])
          .map((value) => ({ dimension, id: value, label: value })),
      );
    } else if (dimension.startsWith("popmeta:")) {
      const name = dimension.slice(8);
      values.set(
        dimension,
        [...new Set(figure.populations.map((ref) => populationValue(ref, name)))]
          .map((value) => ({ dimension, id: value, label: value })),
      );
    }
  // A channel dimension no plot takes several channels for has no values, and is passed over.
  const active = (dims: FigureDimension[]) => dims.filter((d) => (d !== "xchannels" && d !== "ychannels") || !!values.get(d)?.length);
  const visible = (dims: FigureDimension[]) =>
    active(dims).filter(
      (d) =>
        (d !== "samples" || figure.composition === "separate") &&
        (d !== "populations" || !figure.overlayPopulations),
    );
  const combinationsCount = [
    ...active(figure.pages),
    ...visible(figure.rows),
    ...visible(figure.columns),
  ].reduce((n, d) => n * (values.get(d)?.length ?? 0), 1);
  if (combinationsCount > 50000)
    throw new Error(
      "This arrangement exceeds 50,000 combinations. Select fewer files / samples, populations or metadata groupings.",
    );
  return combinations(active(figure.pages), values)
    .map((page) => {
      const rows = combinations(visible(figure.rows), values),
        columns = combinations(visible(figure.columns), values);
      const panels = rows.flatMap((row, ri) =>
        columns.map((column, ci) => {
          const dimensions = [...page, ...row, ...column];
          const value = (name: string) =>
            dimensions.find((d) => d.dimension === name)?.id;
          // A plot's channel on each axis comes from that axis's channel dimension where it is
          // placed, else from the plots value's id, where a histogram's channel or a biplot's pair
          // rides; the panel draws the plot at them.
          const [plotId, alongX, alongY] = (value("plots") ?? "").split(PLOT_CHANNEL_SEPARATOR);
          const listed =
            figure.plots.find((p) => p.id === plotId) ??
            figure.plots[0];
          const at = { x: alongX || listed.x, y: alongY || listed.y };
          let absent = false;
          for (const axis of ["x", "y"] as const) {
            const channel = value(CHANNEL_DIMENSIONS[axis]);
            if (channel === undefined) continue;
            const several = severalAxisChannels(listed, axis);
            // A plot with one channel on this axis is drawn once along its dimension, at its first value.
            if (!several) absent ||= channel !== values.get(CHANNEL_DIMENSIONS[axis])?.[0]?.id;
            else if (several.includes(channel)) at[axis] = channel;
            else absent = true;
          }
          // A biplot of a channel against itself is drawn only when it has no other pair.
          if (listed.type === "biplot" && at.x === at.y && biplotChannelPairs(listed).some((pair) => pair.x !== pair.y)) absent = true;
          const plot = at.x !== listed.x || at.y !== listed.y ? { ...listed, x: at.x, y: at.y } : listed;
          const own = plot.together ? figure.populations : plot.populations?.length ? plot.populations : undefined;
          const population =
            own?.[0] ??
            plot.population ??
            figure.populations[Number(value("populations") ?? 0)];
          const populations =
            own ??
            (figure.overlayPopulations &&
            !plot.population &&
            !figure.pages.includes("populations")
              ? figure.populations
              : undefined);
          // A population metadata grouping is a property of the population, as file metadata is
          // of a file: a panel whose population is not in the group is empty and trimmed away.
          const populationInGroup = dimensions.every(
            (d) =>
              !d.dimension.startsWith("popmeta:") ||
              populationValue(population, d.dimension.slice(8)) === d.id,
          );
          // A plot with its own populations draws the same panel whatever the figure's population:
          // it is drawn once along that dimension, at its first value, and empty at the others.
          // A summary panel closes the figure: it is drawn at the dimension's last value, so it
          // sits under (or right of) every population's plots, not after the first population's.
          const drawnAt = plot.type === "chart" && plot.chart?.summary ? Math.max(0, (values.get("populations")?.length ?? 1) - 1) : 0;
          const repeated = !!own && value("populations") !== undefined && Number(value("populations")) !== drawnAt;
          const sampleIds = !populationInGroup || repeated || absent ? [] : selected
            .filter(
              (s) =>
                (!value("samples") || s.id === value("samples")) &&
                (!trees ||
                  (populations ?? [population]).some((ref) =>
                    figurePopulationApplies(
                      ref,
                      samples.find((file) => file.id === s.id),
                      trees,
                      figure,
                    ),
                  )) &&
                dimensions.every(
                  (d) =>
                    !d.dimension.startsWith("metadata:") ||
                    (s.metadata?.[d.dimension.slice(9)] ?? "Unassigned") ===
                      d.id,
                ),
            )
            .map((s) => s.id);
          return {
            key: JSON.stringify(dimensions),
            samples: sampleIds,
            population,
            populations,
            plot,
            row: ri,
            column: ci,
          };
        }),
      );
      // Metadata is a property of a sample, not a second independent sample dimension.
      const usedRows = rows
        .map((_, i) => i)
        .filter((i) => panels.some((p) => p.row === i && p.samples.length));
      const usedColumns = columns
        .map((_, i) => i)
        .filter((i) => panels.some((p) => p.column === i && p.samples.length));
      const pageRows = usedRows.map((i) => rows[i]),
        pageColumns = usedColumns.map((i) => columns[i]);
      return {
        key: JSON.stringify(page),
        label: page.map((v) => v.label).join(" / ") || figure.name,
        rows: pageRows,
        columns: pageColumns,
        panels: withSummaries(
          panels
            .filter(
              (p) => usedRows.includes(p.row) && usedColumns.includes(p.column),
            )
            .map((p) => ({
              ...p,
              row: usedRows.indexOf(p.row),
              column: usedColumns.indexOf(p.column),
            })),
          pageRows,
          pageColumns,
        ),
      };
    })
    .filter((page) => page.panels.length);
}

/**
 * A summary chart plot (`chart.summary`) drawn once for the files its panels are spread over: the
 * cells that differ only in their files (or the files' metadata values) on the rows and columns are
 * drawn by the first of them, which takes every cell's files in order and spans them; the others
 * are covered by it. Cells that do not form a block of the grid, or files on pages only, are left
 * a panel each.
 */
function withSummaries(panels: FigurePanel[], rows: FigureValue[][], columns: FigureValue[][]): FigurePanel[] {
  const spread = (v: FigureValue) => v.dimension === "samples" || v.dimension.startsWith("metadata:");
  const groups = new Map<string, FigurePanel[]>();
  for (const p of panels) {
    if (p.plot.type !== "chart" || !p.plot.chart?.summary) continue;
    const across = [...rows[p.row], ...columns[p.column]];
    if (!across.some(spread)) continue;
    const key = JSON.stringify([p.plot.id, across.filter((v) => !spread(v))]);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  if (!groups.size) return panels;
  const replaced = new Map<FigurePanel, FigurePanel>();
  for (const members of groups.values()) {
    const rowsIn = members.map((p) => p.row), columnsIn = members.map((p) => p.column);
    const span = {
      rows: Math.max(...rowsIn) - Math.min(...rowsIn) + 1,
      columns: Math.max(...columnsIn) - Math.min(...columnsIn) + 1,
    };
    if (members.length !== span.rows * span.columns) continue;
    const lead = members[0];
    const cells = members.map((p) => {
      const values = [...rows[p.row], ...columns[p.column]].filter(spread);
      const metadata = values.filter((v) => v.dimension.startsWith("metadata:"));
      return {
        label: values.map((v) => v.label).join(" / "),
        samples: p.samples,
        ...(metadata.length ? { group: metadata.map((v) => v.label).join(" / ") } : {}),
      };
    });
    replaced.set(lead, { ...lead, samples: [...new Set(cells.flatMap((c) => c.samples))], span, cells });
    for (const p of members.slice(1)) replaced.set(p, { ...p, samples: [], coveredBy: lead.key });
  }
  return panels.map((p) => replaced.get(p) ?? p);
}

/**
 * The block of a page's panels a Shift-click takes: every panel whose row and column lie between
 * the anchor's and the target's, the anchor and target included. A range on a grid is the
 * spreadsheet's rectangle, not the reading order's run across row ends: what is taken keeps its
 * rows and columns, as the Layout tab places it.
 */
export function panelsBetween(panels: readonly FigurePanel[], anchor: FigurePanel, target: FigurePanel): FigurePanel[] {
  const rows = [Math.min(anchor.row, target.row), Math.max(anchor.row, target.row)];
  const columns = [Math.min(anchor.column, target.column), Math.max(anchor.column, target.column)];
  return panels.filter((p) => p.row >= rows[0] && p.row <= rows[1] && p.column >= columns[0] && p.column <= columns[1]);
}

/** A population belongs to its hierarchy family, not every similarly named tree in a workspace. */
export function figurePopulationApplies(
  ref: FigurePopulation,
  file: FigureSample | undefined,
  trees: Record<string, StoredHierarchy>,
  figure: Pick<FigureSpec, "populationOverrides">,
): boolean {
  // Missing saved data or references remain actionable errors, never silently disappear.
  if (
    !file ||
    !trees[file.hierarchyId] ||
    !trees[ref.hierarchyId]?.populations[ref.populationId]
  )
    return true;
  if (
    figure.populationOverrides?.[file.id]?.[
      JSON.stringify([ref.hierarchyId, ref.populationId])
    ]
  )
    return true;
  const refs = Object.values(trees);
  if (
    templateOf(file.hierarchyId, refs)?.id ===
    templateOf(ref.hierarchyId, refs)?.id
  )
    return true;
  const lineage = new Set(populationLineage(ref, trees));
  return Object.keys(trees[file.hierarchyId].populations).some((populationId) =>
    populationLineage(
      { hierarchyId: file.hierarchyId, populationId, label: "" },
      trees,
    ).some((id) => lineage.has(id)),
  );
}

export interface FigurePanelData {
  config: Record<string, unknown> | null;
  problem?: string;
  omitted?: boolean;
  /** Said under a drawn panel: the gates a pooled panel leaves out because the pooled files' gates differ. */
  note?: string;
  mappings: { sample: string; status: PopulationResolution["status"] }[];
}

/** `n` evenly spaced quantiles of the values, from the minimum to the maximum. */
export function quantileSketch(values: number[], n: number): number[] {
  if (!values.length) return [];
  const sorted = Float64Array.from(values).sort();
  return Array.from({ length: n }, (_, i) => sorted[Math.min(sorted.length - 1, Math.round((i / (n - 1)) * (sorted.length - 1)))]);
}

/**
 * A gate's id in the tree its copies descend from: a copy's gate maps to its source's, up the
 * chain, so one label offset holds for the gate in every file's tree.
 */
export { canonicalGateId };

/** The key a figure keeps a label offset under: the gate, and for a quadrant gate the quadrant too. */
export function figureLabelKey(canonicalGate: string, quadrant?: number): string {
  return quadrant === undefined ? canonicalGate : `${canonicalGate}#q${quadrant}`;
}

/** The overlay gates with the figure's own label offsets in place of the tree's. */
export function withFigureLabelOffsets<T extends { gate_id: string; label_offset?: unknown; quadrant_label_offsets?: unknown }>(
  gates: readonly T[],
  figure: Pick<FigureSpec, "labelOffsets">,
  tree: StoredHierarchy,
  trees: Record<string, StoredHierarchy>,
): T[] {
  const offsets = figure.labelOffsets;
  if (!offsets) return [...gates];
  return gates.map((gate) => {
    const key = canonicalGateId(gate.gate_id, tree, trees);
    const own = offsets[key];
    const quadrants = [0, 1, 2, 3].map((q) => offsets[figureLabelKey(key, q)] ?? null);
    const stored = Array.isArray(gate.quadrant_label_offsets) ? (gate.quadrant_label_offsets as ([number, number] | null)[]) : null;
    const quadrant_label_offsets = quadrants.some(Boolean)
      ? quadrants.map((q, i) => q ?? stored?.[i] ?? null)
      : undefined;
    return own || quadrant_label_offsets
      ? { ...gate, ...(own ? { label_offset: own, label_placed: true } : {}), ...(quadrant_label_offsets ? { quadrant_label_offsets } : {}) }
      : gate;
  });
}

export function figureRanges(
  sources: readonly FigureSource[],
  figure: FigureSpec,
  /** The Gating tab's per-channel ranges; under the "gating" policy they replace the computed ones where set. */
  gatingRanges: Record<string, [number, number]> = {},
): Record<string, [number, number]> {
  const ranges: Record<string, [number, number]> = {};
  for (const source of sources)
    for (const key of Object.keys(figure.transforms)) {
      const idx = source.sample.index(key);
      if (idx === undefined) continue;
      const range = computeRangeFromValues(source.sample.displayColumn(idx));
      const old = ranges[key];
      ranges[key] = old
        ? [Math.min(old[0], range[0]), Math.max(old[1], range[1])]
        : range;
    }
  if (figure.scalePolicy === "gating") {
    for (const key of Object.keys(figure.transforms)) {
      const gating = gatingRanges[key];
      if (gating && gating[1] > gating[0]) ranges[key] = [gating[0], gating[1]];
    }
  }
  return ranges;
}

export function buildFigurePanel(
  panel: FigurePanel,
  figure: FigureSpec,
  sources: readonly FigureSource[],
  trees: Record<string, StoredHierarchy>,
  options: IllustrationOptions,
  sharedRanges: Record<string, [number, number]>,
  fullData = false,
): FigurePanelData {
  panel = {
    ...panel,
    samples: panel.samples.filter(
      (id) =>
        figurePopulationApplies(
          panel.population,
          sources.find((s) => s.id === id),
          trees,
          figure,
        ) ||
        panel.populations?.some((ref) =>
          figurePopulationApplies(
            ref,
            sources.find((s) => s.id === id),
            trees,
            figure,
          ),
        ),
    ),
  };
  if (!panel.samples.length)
    return { config: null, omitted: true, mappings: [] };
  // A chart panel is drawn from the masks by the chart components, not as a plot payload.
  if (panel.plot.type === "chart")
    return { config: null, mappings: [], problem: "A chart panel is not a flow plot" };
  if (panel.populations && panel.populations.length > 1) {
    if (panel.plot.type === "heatmap")
      return {
        config: null,
        mappings: [],
        problem: "Summary heatmaps need separate populations",
      };
    const parts = panel.populations.map((population) =>
      buildFigurePanel(
        { ...panel, population, populations: undefined },
        { ...figure, scalePolicy: "shared" },
        sources,
        trees,
        {
          ...options,
          maxEvents: fullData
            ? options.maxEvents
            : Math.max(
                1,
                Math.floor(options.maxEvents / panel.populations!.length),
              ),
        },
        sharedRanges,
        fullData,
      ),
    );
    // A population that cannot be drawn (one deleted since) is named under the panel and the
    // others are drawn; the panel shows the problem only when none of them can be.
    if (!parts.some((p) => p.config))
      return parts.find((p) => p.problem) ?? { config: null, omitted: true, mappings: [] };
    const notDrawn = parts.flatMap((p, i) => (p.problem ? [`${panel.populations![i].label} (${p.problem})`] : []));
    // A population left out of this file keeps its place as an empty trace marked absent, so a
    // legend number names the same population in every panel of the plot.
    const absent = panel.samples.length > 1 ? "not in these files" : "not in this file";
    const included = parts.flatMap((data, i) =>
      data.config
        ? [{ data, population: panel.populations![i], absent: false }]
        : data.omitted
          ? [{ data: { config: { x: [], y: [], n_events: 0 }, mappings: [] }, population: panel.populations![i], absent: true }]
          : [],
    );
    const colors = [
      "#2671c6",
      "#bc642c",
      "#69882b",
      "#8855a6",
      "#15938c",
      "#b74169",
    ];
    // Each population in its own colour, when each draws one trace and the
    // colours tell them apart; otherwise (a population drawn per file, or two populations of one
    // colour) the traces take the palette in turn.
    // A population's colour is its own, as every tab colours it (populationColorOf).
    const ownColours = included.map(({ population }) => {
      const pop = trees[population.hierarchyId]?.populations[population.populationId];
      if (!pop) return undefined;
      return populationColorOf(pop);
    });
    const byPopulation =
      included.every(({ data }) => !((data.config!.overlay_traces as unknown[] | undefined)?.length)) &&
      ownColours.every(Boolean) &&
      new Set(ownColours).size === ownColours.length;
    const traces = included
      .flatMap(({ data, population, absent: left }) => {
        const cfg = data.config!,
          pop = left ? `${population.label} (${absent})` : population.label;
        const labels = (cfg.legend_entries ?? []) as { name: string }[];
        return [
          {
            x: cfg.x,
            y: cfg.y,
            name: labels[0] ? `${pop} · ${labels[0].name}` : pop,
          },
          ...(
            (cfg.overlay_traces ?? []) as {
              x: number[];
              y: number[];
              name: string;
            }[]
          ).map((t) => ({ ...t, name: `${pop} · ${t.name}` })),
        ];
      })
      .map((trace, i) => ({ ...trace, color: byPopulation ? ownColours[i]! : colors[i % colors.length] }));
    // The plot draws its main trace first and the rest over it, and draws nothing when the main
    // trace is empty: the first trace with events leads, so a population empty in this file (a
    // quadrant with no cells) does not blank the others. The legend keeps the chosen order.
    const lead = Math.max(0, traces.findIndex((trace) => (trace.x as ArrayLike<number> | undefined)?.length));
    const drawn = [traces[lead], ...traces.filter((_, i) => i !== lead)];
    return {
      mappings: included.flatMap((p) => p.data.mappings),
      ...(notDrawn.length ? { note: `Not drawn: ${notDrawn.join(", ")}` } : {}),
      config: {
        ...included.find((p) => !p.absent)!.data.config,
        x: drawn[0].x,
        y: drawn[0].y,
        pop_color: drawn[0].color,
        overlay_traces: drawn.slice(1),
        legend_entries: traces.map(({ name, color }) => ({ name, color })),
        gates: [],
        n_events: included.reduce(
          (n, p) => n + Number(p.data.config!.n_events),
          0,
        ),
        population_memberships: true,
      },
    };
  }
  const mappings: FigurePanelData["mappings"] = [];
  const results: {
    config: Record<string, unknown>;
    gates: unknown[];
    source: FigureSource;
    /** The population's events in this file, for the pooled gate percentages. */
    count: number;
  }[] = [];
  const summaryChannels = panel.plot.type === "heatmap" ? heatmapChannels(panel.plot) : [];
  const summarySources: { source: FigureSource; mask: FigureSource["gating"]["masks"][string] }[] = [];
  const missingChannels = new Set<number>();
  let totalCount = 0;
  const resolve = (source: FigureSource) => {
    const override =
      figure.populationOverrides?.[source.id]?.[
        JSON.stringify([
          panel.population.hierarchyId,
          panel.population.populationId,
        ])
      ];
    return resolveFigurePopulation(
      override
        ? {
            hierarchyId: source.tree.id,
            populationId: override,
            label: panel.population.label,
          }
        : panel.population,
      source.tree,
      trees,
    );
  };
  // A pooled panel shares its point cap out in proportion to each file's population, by largest
  // remainders, as the Gating tab shares the pooled cloud's: the panel never exceeds the cap and
  // a file's share is its share of the events.
  const memberCounts = panel.samples.map((id) => {
    const source = sources.find((s) => s.id === id);
    if (!source) return 0;
    const resolved = resolve(source);
    return resolved.id ? (source.gating.stats.event_count[resolved.id] ?? 0) : 0;
  });
  const pooledCaps =
    figure.composition === "pool" && !fullData && Number.isFinite(options.maxEvents) && options.maxEvents > 0
      ? allocateCombinedSampleCaps(memberCounts, options.maxEvents)
      : null;
  for (const id of panel.samples) {
    const source = sources.find((s) => s.id === id);
    if (!source)
      return { config: null, problem: "Sample unavailable", mappings };
    const resolved = resolve(source);
    mappings.push({ sample: source.name, status: resolved.status });
    if (!resolved.id)
      return {
        config: null,
        problem: `${source.name}: ${resolved.status === "ambiguous" ? "ambiguous population mapping" : "population missing"}`,
        mappings,
      };
    if (resolved.status === "changed")
      return {
        config: null,
        problem: `${source.name}: population structure changed — choose an explicit population for this plot`,
        mappings,
      };
    if (
      figure.samplePopulations &&
      !(figure.samplePopulations[id] ?? []).some(
        (ref) =>
          resolveFigurePopulation(ref, source.tree, trees).id === resolved.id,
      )
    ) {
      mappings.pop();
      continue;
    }
    const { x, y, type } = panel.plot;
    // A heatmap channel this file lacks is left blank in the panel's column (in every file of
    // a pooled panel, so a column never summarises only some of them); the panel fails only
    // when the file has none of its channels.
    const present = type === "heatmap" ? summaryChannels.filter((key) => source.sample.index(key) !== undefined) : [];
    if (type === "heatmap") {
      summaryChannels.forEach((key, c) => {
        if (source.sample.index(key) === undefined) missingChannels.add(c);
      });
    }
    if (
      (type === "heatmap"
        ? !present.length
        : source.sample.index(x) === undefined) ||
      (type === "biplot" && source.sample.index(y) === undefined)
    )
      return {
        config: null,
        problem: `${source.name}: channel unavailable`,
        mappings,
      };
    if (panel.samples.length > 1) {
      const reference = sources.find((s) => s.id === panel.samples[0]);
      if (
        reference &&
        (source.sample.activeLayer !== reference.sample.activeLayer ||
          (type === "heatmap" ? present : [x, ...(type === "biplot" ? [y] : [])]).some((key) => {
            // A heatmap channel is compared with the first file of the panel that has it: one the
            // first file lacks is left blank for the panel below, not an identity mismatch, so the
            // panel no longer depends on which file comes first (E20).
            const holder = type === "heatmap"
              ? panel.samples.map((id) => sources.find((s) => s.id === id)).find((s) => s !== undefined && s.sample.index(key) !== undefined) ?? reference
              : reference;
            const a = source.sample.channels[source.sample.index(key)!],
              ri = holder.sample.index(key),
              b = ri === undefined ? undefined : holder.sample.channels[ri];
            return !b || a.marker !== b.marker || a.pnn !== b.pnn;
          }))
      )
        return {
          config: null,
          problem:
            "Incompatible assay or channel identities — use separate panels",
          mappings,
        };
    }
    const count = source.gating.stats.event_count[resolved.id] ?? 0;
    totalCount += count;
    if (type === "heatmap") {
      if (figure.composition === "overlay")
        return {
          config: null,
          problem: "Summary heatmaps require separate panels or pooled events",
          mappings,
        };
      summarySources.push({ source, mask: source.gating.masks[resolved.id] });
      continue;
    }
    // A pooled preview samples proportionally to the full membership, not equally per file. A
    // cap of zero would mean every event to the sampler, so a file whose share rounds to
    // nothing contributes one point.
    const cap = pooledCaps
      ? Math.max(1, pooledCaps[panel.samples.indexOf(id)] ?? 0)
      : figure.composition === "overlay" && !fullData
        ? Math.max(1, Math.floor(options.maxEvents / panel.samples.length))
        : options.maxEvents;
    const result = buildIllustrationPayload(
      source.sample,
      source.tree.gates,
      figure.branchGatesOnly === false
        ? source.tree.gate_order
        : populationBranchGateOrder(source.tree.populations, source.tree.gates, source.tree.gate_order, resolved.id),
      source.tree.populations,
      source.gating.masks,
      source.gating.stats.event_count,
      [resolved.id],
      [x],
      type === "histogram" ? null : y,
      figure.scalePolicy !== "individual" || figure.composition !== "separate"
        ? sharedRanges
        : {},
      {
        ...options,
        gateOrderIsScope: figure.branchGatesOnly !== false,
        maxEvents: cap,
        includeEmpty: true,
        pointBudget: fullData ? Infinity : 1_000_000,
      },
      source.gating.gateMasks,
    );
    const key = `${resolved.id}|${x}`;
    const config = (result.plots as Record<string, Record<string, unknown>>)[
      key
    ];
    if (!config) {
      if (panel.samples.length > 1 && count === 0) continue;
      return { config: null, problem: "0 events in this population", mappings };
    }
    results.push({
      config,
      gates: withFigureLabelOffsets(
        ((result.gate_overlays as Record<string, unknown[]>)[key] ?? []) as { gate_id: string; label_offset?: unknown }[],
        figure,
        source.tree,
        trees,
      ),
      source,
      count,
    });
  }
  if (panel.plot.type === "heatmap") {
    const summarise = (values: number[]) =>
      values.length
        ? options.summaryStat === "mean"
          ? values.reduce((a, b) => a + b, 0) / values.length
          : exactMedian(values)
        : null;
    // One channel at a time, so a heatmap of many channels holds one channel's events at once.
    const channelSummaries: (number | null)[] = [];
    // A quantile sketch of the events, so the matrix can scale a channel by the percentiles
    // of the events pooled over its rows without holding every event.
    const channelQuantiles: number[][] = [];
    summaryChannels.forEach((key, c) => {
      if (missingChannels.has(c)) {
        channelSummaries.push(null);
        channelQuantiles.push([]);
        return;
      }
      const values: number[] = [];
      for (const { source, mask } of summarySources) {
        const column = source.sample.displayColumn(source.sample.index(key)!);
        for (let i = 0; i < column.length; i++)
          if (mask[i] && Number.isFinite(column[i]))
            values.push(column[i]);
      }
      channelSummaries.push(summarise(values));
      channelQuantiles.push(quantileSketch(values, 101));
    });
    return {
      mappings,
      config: {
        // The first channel's, as a one-channel plot carried them before `channels`.
        figure_summary: channelSummaries[0] ?? null,
        summary_quantiles: channelQuantiles[0] ?? [],
        summary_channels: summaryChannels,
        channel_summaries: channelSummaries,
        channel_quantiles: channelQuantiles,
        n_events: totalCount,
        x_label: panel.plot.name,
        x: [],
        y: [],
        summary_stat: options.summaryStat ?? "median",
      },
    };
  }
  if (!results.length) return { config: null, omitted: true, mappings };
  const first = results[0];
  const colors = [
    "#2671c6",
    "#bc642c",
    "#69882b",
    "#8855a6",
    "#15938c",
    "#b74169",
  ];
  const pooled = figure.composition === "pool";
  const x = pooled
    ? results.flatMap((r) => r.config.x as number[])
    : first.config.x;
  const y = pooled
    ? results.flatMap((r) => r.config.y as number[])
    : first.config.y;
  // A pooled panel draws the gates every pooled file holds alike, labelled with the percentage
  // pooled over the files; a gate that differs between them is left out and named.
  const agreement =
    pooled && results.length > 1 && panel.plot.type === "biplot"
      ? pooledGateAgreement(trees, results.map((r) => r.source.tree.id), panel.plot.x, panel.plot.y)
      : null;
  const pooledGates = agreement
    ? pooledGateOverlays(
        results.map((r) => ({ tree: r.source.tree, gates: r.gates as GateOverlay[], populationCount: r.count })),
        trees,
        new Set(agreement.agreed),
      )
    : [];
  return {
    mappings,
    ...(agreement?.omitted.length
      ? { note: `Gates not shown: ${agreement.omitted.map((gate) => gate.name).join(", ")} — they differ between the pooled files` }
      : {}),
    config: {
      ...first.config,
      x,
      y,
      n_events: results.reduce((n, r) => n + Number(r.config.n_events), 0),
      population_label: panel.plot.population?.label,
      title: null,
      display_mode: options.displayMode,
      plot_size: figure.panelSize,
      point_size: options.pointSize,
      point_alpha: options.pointAlpha,
      density_color_power: options.densityColorPower,
      contour_threshold: options.contourThreshold,
      kde_bandwidth: options.kdeBandwidth,
      hist_line_width: options.histLineWidth,
      hist_fill: options.histFill,
      hist_fill_alpha: options.histFillAlpha,
      hist_overlay_mode: options.histOverlayMode,
      font_sizes: options.fontSizes,
      gate_style: {
        pub_style: options.pubStyle,
        line_width: options.gateLineWidth,
        gate_edge_mode: options.gateEdgeMode,
      },
      gates: !figure.showGates ? [] : results.length === 1 ? first.gates : pooledGates,
      pop_color: results.length > 1 && !pooled ? colors[0] : "#444444",
      overlay_traces: pooled
        ? []
        : results.slice(1).map((r, i) => ({
            x: r.config.x,
            y: r.config.y,
            name: r.source.name,
            color: colors[(i + 1) % colors.length],
          })),
      legend_entries:
        pooled || results.length === 1
          ? []
          : results.map((r, i) => ({
              name: r.source.name,
              color: colors[i % colors.length],
            })),
    },
  };
}
