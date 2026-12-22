// workspace.ts — GateLab session persistence. A `.gatelab` file is either a ZIP bundle
// (workspace.json + data/<name>.fcs per sample + optional gates.gatingml.xml) or a lightweight
// reference JSON (workspace.json only; the FCS files live on disk, re-linked on open). Both
// hold MULTIPLE samples sharing one gating tree — GateLab's self-contained analog of GateLabR's
// SCE-with-metadata. Reopening re-parses the FCS (bit-identical) and reapplies the JSON state.

import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { isDerivedChannelRecord, type DerivedChannelRecord } from "./derivedChannels";
import type { GateEdgeMode } from "../ui/gateEdgeModes";
import { isRectangleBounds, validArms, validCurl, type Gate, type PopulationMap } from "./models";
import type { DisplayMode, ExternalSpillover } from "./sample";
import type { BiexParams } from "./biex";
import type { TransformSpec } from "./models";
import { readZipFileEntries } from "./workspaceArchiveStream";
import {
  PORTABLE_ASSAY_MANIFEST_PATH,
  parsePortableAssayManifest,
  portableAssayExpectedFileSizes,
  type PortableAssayArchiveEnvelope,
} from "./workspacePortableAssays";
import {
  locateStoredAssays,
  STORED_ASSAY_MANIFEST_PATH,
  type StoredAssayArchive,
} from "./workspaceStoredAssays";
import type { LayoutWorkspace } from "./layout";
import type { HierarchyRef } from "./hierarchies";
import type { IllustrationDimensionLayout } from "./illustrationLayout";
import type { FigureStyle } from "./figureStyle";
import { isFigureSpec } from "./figureSchema";
import { WORKSPACE_VERSION_2_WITH_FEATURES, assertKnownWorkspaceFeatures, stampWorkspaceV2 } from "./workspaceFeatures";
import { parseFlowJoGridAxis, parseFlowJoGridSpec } from "./flowjoGrid";
import { parseTransformSpec } from "./rectangleRecord";
import { isHexColor, ownPopulationColor } from "./palettes";

export const WORKSPACE_EXT = "gatelab";
export const WORKSPACE_FORMAT = "gatelab-workspace";
export type WorkspaceStorage = "bundle" | "reference";

export interface WorkspaceEnvelope {
  readonly raw: unknown;
  readonly fcsByPath: Record<string, Uint8Array> | null;
  readonly storage: WorkspaceStorage;
  readonly portableAssays: PortableAssayArchiveEnvelope | null;
  /**
   * A bundle's stored compensated assays (workspaceStoredAssays.ts), located but not read; absent
   * or null where the bundle has none or was not opened from a File.
   */
  readonly storedAssays?: StoredAssayArchive | null;
  /** Why a bundle's stored assays were set aside; the workspace opens without them. */
  readonly storedAssaysProblem?: string;
}

export interface GatingFontSizes {
  tick: number;
  axis: number;
  title: number;
  gate: number;
}

/**
 * An image source attached to a sample, as the workspace records it: enough to find the file
 * again beside the FCS and to refuse another file of the same name. The images themselves are
 * never copied into a workspace; a FACSDiscover S8 waveform file is hundreds of megabytes to
 * several gigabytes and stays where the instrument exported it.
 */
export interface CvwImageRecord {
  kind: "cvw";
  fileName: string;
  eventCount: number;
  recordingId?: string;
}

/** A folder of extracted TIFFs, found again by the folder's name and the files' naming. */
export interface TiffFolderImageRecord {
  kind: "tiff-folder";
  fileName: string;
  eventCount: number;
  naming: { prefix: string; digits: number; suffix: string; layout: "subfolders" | "flat" };
}

export type CellImageRecord = CvwImageRecord | TiffFolderImageRecord;

export function isCellImageRecord(value: unknown): value is CellImageRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const common = typeof record.fileName === "string" && record.fileName.length > 0 &&
    typeof record.eventCount === "number" && Number.isInteger(record.eventCount) && record.eventCount >= 0;
  if (record.kind === "cvw") return common && (record.recordingId === undefined || typeof record.recordingId === "string");
  if (record.kind === "tiff-folder") {
    const naming = record.naming as Record<string, unknown> | undefined;
    return common && !!naming && typeof naming === "object" &&
      typeof naming.prefix === "string" && typeof naming.digits === "number" && typeof naming.suffix === "string" &&
      (naming.layout === "subfolders" || naming.layout === "flat");
  }
  return false;
}

export interface WorkspaceSample {
  /** Stable identity for saved Illustration/Layout bindings. Optional in older workspaces. */
  sampleId?: string;
  fileName: string;
  dataPath: string; // unique in-zip path (e.g. "data/0_run.fcs"); also the bundle lookup key
  logicleW: Record<string, number>; // per-sample user W overrides
  scatterCofactor?: Record<string, number>; // per-sample flow-scatter arcsinh cofactors
  /** Flow-scatter channel keys shown on a linear axis instead of arcsinh. */
  scatterLinear?: string[];
  /** Flow fluorescence channel keys shown with arcsinh instead of their logicle. */
  fluorArcsinh?: string[];
  /**
   * Fluorescence channels shown on FlowJo's biexponential, each with the parameters it is shown
   * at: the axis a GatingSet from a FlowJo workspace declares for the channel. Display only; a
   * GateLab without the field shows the channel on its logicle, and no gate moves.
   */
  fluorBiex?: Record<string, BiexParams>;
  /**
   * For a channel in `fluorBiex` shown at parameters other than those its object, file or import
   * recorded, the recorded ones, so that a reset after reopening returns to them. Written only for
   * such channels; absent, the recorded axis is the one shown. Display only.
   */
  fluorBiexRecorded?: Record<string, BiexParams>;
  cytofCofactor?: number; // per-sample global CyTOF arcsinh cofactor
  compensationOn: boolean; // per-sample
  instrumentMode?: "auto" | "flow" | "cytof"; // per-sample instrument override ('auto' = detected)
  labels?: Record<string, string>; // Panel-tab channel display names, keyed by identity key
  metadata?: Record<string, string>; // per-sample metadata fields (Metadata tab)
  division?: { channelKey: string; boundaries: number[]; n: number; colName: string; coordinateBindingKey?: string; populationId?: string; hierarchyId?: string }; // Division profile; populationId/hierarchyId: where it was fitted
  /** Channels GateLab computed for the file (engine/derivedChannels.ts), by value, so reopening needs no recount. */
  derived?: DerivedChannelRecord[];
  /**
   * The hierarchy this file is gated under when `gating.perFileHierarchies` is on. Absent, or
   * naming a hierarchy that no longer exists, reads as the first hierarchy.
   */
  hierarchyId?: string;
  /** The group this file is in, when `gating.groups` lists it. Absent: no group. */
  groupId?: string;
  /**
   * What the file recorded about its acquisition ($TOT, $DATE, $BTIM, $ETIM, GUID), so a linked
   * workspace reopened later relinks the file it was saved with and not another of its name.
   * Absent in workspaces saved by GateLab 0.8.3 and earlier, which relink by name alone.
   */
  identity?: Partial<Record<"$TOT" | "$DATE" | "$BTIM" | "$ETIM" | "GUID", string>>;
  /**
   * The spillover matrix this file is compensated with when it is not the file's own: one a FlowJo
   * workspace carried and an import installed (Sample.installExternalSpillover), as it was
   * supplied. Reopening installs it again before compensation is turned on, so the gates are
   * evaluated under the matrix they were drawn under; without it a portable copy of a compensated
   * FlowJo import reopened with the file's own matrix (51,715 events in a gate became 51,860).
   * A workspace holding it names the feature (workspaceFeatures.ts), since a GateLab without it
   * would compensate with the file's matrix and say nothing.
   */
  externalSpillover?: ExternalSpillover;
  /**
   * The cell images attached to this file (a FACSDiscover S8 `.cvw` beside it), linked by name
   * and identity and never copied. Absent in workspaces saved before GateLab read images; an
   * older GateLab ignores it, since nothing else depends on it.
   */
  images?: CellImageRecord[];
}

export interface WorkspaceFile {
  format: typeof WORKSPACE_FORMAT;
  version: 2;
  /** Stable lineage ID for browser-local checkpoints; optional for older workspaces. */
  workspaceId?: string;
  savedAt: string;
  app: string;
  samples: WorkspaceSample[];
  activeSample: number; // index into samples
  gating: {
    gates: Record<string, Gate>;
    gate_order: string[];
    /** The ACTIVE hierarchy's tree, as every reader before hierarchies existed expects. */
    populations: PopulationMap;
    root_population_id: string | null;
    active_population_id: string | null;
    selected_gate_id: string | null;
    /**
     * Every hierarchy in menu order, the active one included. Absent in a workspace saved
     * before 0.7.4: the tree above is then the one and only hierarchy.
     */
    hierarchies?: HierarchyRef[];
    active_hierarchy_id?: string;
    /** The parked hierarchies' trees (every id in `hierarchies` except the active one). */
    stored_hierarchies?: WorkspaceStoredHierarchy[];
    /**
     * Each file is gated under the hierarchy its sample record names (`hierarchyId`) rather
     * than under the active one. Absent reads as false: one hierarchy for every file.
     */
    perFileHierarchies?: boolean;
    /**
     * Named sets of files, each with a working tree of its own listed in `hierarchies` (the one
     * whose `owner_group_id` is the group's id). A file's `groupId` names its group.
     */
    groups?: { id: string; name: string }[];
    /**
     * Per-file mode has created or imported independent working hierarchies. This separates an
     * older workspace that only pointed every file at Main from one whose assignments are
     * intentional, including files deliberately reassigned back to a shared hierarchy.
     */
    perFileHierarchyCopiesInitialized?: boolean;
  };
  scales: {
    /** The active range map, retained for compatibility with workspaces saved before range modes. */
    globalScales: Record<string, [number, number]>;
    /** False lets each file retain its own axis ranges; absent preserves the legacy shared mode. */
    lockBetweenFiles?: boolean;
    /** Parked per-file range maps, keyed by the stable sample id. */
    perSampleGlobalScales?: Record<string, Record<string, [number, number]>>;
  };
  display: {
    xChannel: string;
    yChannel: string;
    mode: DisplayMode;
    maxEvents: number;
    contourThreshold: number;
    contourLevels?: number;
    /** Shared pseudocolour transfer exponent. Higher values reserve warm colours for denser cores. */
    densityColorPower?: number;
    /** Main-plot mark opacity. Optional: workspaces saved before the control existed have none. */
    pointAlpha?: number;
    /** Main-plot mark radius in px. Display only — density colouring is computed on a fixed grid. */
    pointSize?: number;
    /**
     * Draw only the gates of the displayed branch. Optional: workspaces saved before the
     * control existed have none, and absent reads as true, which is the default behaviour
     * they were saved under.
     */
    branchGatesOnly?: boolean;
    /**
     * Keep gates owned by no population visible under branch scoping. Absent reads as true —
     * an unowned gate belongs to no branch, so no branch should hide it.
     */
    showUnownedGates?: boolean;
    /** Main Gating plot typography. Optional for workspaces saved before these controls existed. */
    fontSizes?: GatingFontSizes;
    /** The side panes' widths as the user left them, in px; absent keeps the defaults and the auto-fit. */
    paneWidths?: { left?: number; right?: number };
  };
  /** Illustration-tab settings + named presets (capture_illust_settings / illust_presets). */
  illustration?: IllustrationConfig;
  illustrationPresets?: IllustrationPreset[];
  /** The Strategy tab's settings as the user left them; absent in workspaces saved before 2026-10-09. */
  strategy?: StrategyConfig;
  /**
   * The SCE assay the samples were drawn from, for a workspace saved into a SingleCellExperiment
   * through GateLabR: reopened, the samples are drawn from it again, so the gates and the axis
   * ranges meet the values they were made on. Absent in a hosted workspace saved before an assay
   * could be chosen, which was drawn from the linear assay. A GateLab without this field draws
   * the linear assay, whose gate space is the same under CyTOF, so it raises no feature flag.
   */
  hostedAssayId?: string;
  /**
   * The display transform each channel was drawn on, by channel key, in a workspace saved
   * through GateLabR: the active sample's `transformSpec()` at the save (the scales are
   * workspace-wide). R writes it to `rowData(sce)$gatelab_transform`, so the object states
   * its axes as a GatingSet does, for R-side plots and for an export to a GatingSet. Read by
   * nothing in the app on reopen: the saved scales restore the axes themselves.
   */
  hostedChannelTransforms?: Record<string, TransformSpec>;
  /** Renameable freeform plot sheets. Optional for every workspace saved before Layout existed. */
  layout?: LayoutWorkspace;
  /** The Plotting chart shown when the workspace was saved, as the tab's `prop.` keys; the only chart a workspace saved before named charts holds. */
  plotting?: Record<string, unknown>;
  /** The Plotting tab's named charts. Absent in a workspace saved before them, which `workspacePlottingCharts` reads as one chart. */
  plottingCharts?: WorkspacePlottingCharts;
  /**
   * The workspace's figure style (figureStyle.ts), which a Layout sheet, a Plotting chart, the
   * Illustration figure and the Strategy tab follow when they say so. Saved only when it is not the
   * defaults; absent reads as the defaults.
   */
  figureStyle?: FigureStyle;
  /** Ordered metadata field columns (names + optional categorical level order). Shared. */
  metadataColumns?: { name: string; levels?: string[] }[];
  /** Population annotation (Metadata tab, 2nd table): keyed by population_id → { field: value }. */
  populationMetadata?: Record<string, Record<string, string>>;
  populationMetaColumns?: { name: string; levels?: string[] }[];
}

/** A hierarchy that was not active when the workspace was saved, including its own gate table. */
export interface WorkspaceStoredHierarchy extends HierarchyRef {
  /**
   * The hierarchy's own gates. Optional for workspaces written before hierarchies owned their
   * geometry: those reference the file's shared gate table, and are read that way on load.
   */
  gates?: Record<string, Gate>;
  gate_order?: string[];
  populations: PopulationMap;
  root_population_id: string | null;
  active_population_id: string | null;
}

/** Illustration-tab configuration (capture_illust_settings) — persisted per-workspace + as presets. */
/** What a gate's label says on a figure. */
export type GateLabelFormat = "name-percent" | "percent" | "number" | "name" | "none";

export interface IllustrationConfig {
  /** Independent, provenance-aware figure editor. Legacy fields remain readable by Layout. */
  figure?: import("./figure").FigureSpec;
  /** Explicit plot family. Optional so workspaces saved before heatmaps remain valid. */
  plotType?: "biplot" | "histogram" | "heatmap";
  /** Pool matching populations across checked FCS files; false keeps file-labelled rows. */
  combineSamples?: boolean;
  /** Uniform preserves legacy Cartesian selection; matrix enables sparse FCS × population cells. */
  selectionMode?: "uniform" | "matrix";
  /** Population IDs selected for each persisted sample ID when selectionMode is matrix. */
  selectedPopulationsBySample?: Record<string, string[]>;
  /** Structured figure dimensions. Optional for workspaces saved before the layout editor. */
  dimensionLayout?: IllustrationDimensionLayout;
  popIds: string[];
  xChannels: string[];
  yChannel: string;
  displayMode: string;
  plotSize: number;
  /** The inspector pane's width as the user left it, in px. */
  inspectorWidth?: number;
  nColumns: number;
  fitToColumns: boolean;
  maxEvents: number;
  allEvents: boolean;
  colorByPop: boolean;
  overlayPops: boolean;
  popColors: Record<string, string>;
  pointSize: number;
  pointAlpha: number;
  /** Shared pseudocolour transfer exponent captured with illustration presets. */
  densityColorPower?: number;
  contourThreshold: number;
  contourLevels?: number;
  kdeBandwidth: number;
  pubStyle: boolean;
  gateLineWidth: number;
  /** Gate-edge display, saved with the preset so a figure's look does not depend on
   *  whatever the gating plot happened to be set to. Optional: presets predate it. */
  gateEdgeMode?: GateEdgeMode;
  /** Name and percentage (the default), percentage, the number alone, the name, or nothing. */
  gateLabelFormat?: GateLabelFormat;
  histLineWidth: number;
  histFill: boolean;
  histFillAlpha: number;
  histOverlayMode: string;
  histLayout: string;
  ridgeOverlap: number;
  ridgeColGap: number;
  ridgeGradient: boolean;
  heatmapStat?: "median" | "mean";
  /** How the matrix is scaled; column_quantile is per channel by the 1st and 99th percentiles of the events, as plotExprHeatmap1 scales. */
  heatmapScale?: "none" | "column_minmax" | "row_minmax" | "column_zscore" | "column_quantile";
  heatmapPalette?: "heat" | "viridis" | "blue_white_yellow_red" | "rdylbu";
  /** Rows and columns ordered by average-linkage clustering, with dendrograms; off unless set on. */
  heatmapClusterRows?: boolean;
  heatmapClusterColumns?: boolean;
  /** Event counts as bars beside the rows. */
  heatmapBars?: "none" | "counts";
  heatmapCellSize?: number;
  heatmapShowValues?: boolean;
  fontTick: number;
  fontAxis: number;
  fontTitle: number;
  fontGate: number;
  /** Scale the base font sizes with panel/cell size. Optional for older workspaces. */
  scaleFontsWithPlot?: boolean;
  /**
   * Distance of each axis title from its axis line, in px at a 280 px panel; absent or null,
   * the renderer sizes it from the tick labels (loadPlots.ts, the margin patch).
   */
  axisTitleOffsetX?: number | null;
  axisTitleOffsetY?: number | null;
  /** Gate labels in bold; absent reads as off. */
  gateLabelBold?: boolean;
  /** Under publication style, a white backing behind each gate label at this opacity; absent reads as 0.6. */
  labelBackground?: number;
  /**
   * Take the text sizes and the histogram line width from the workspace's figure style
   * (figureStyle.ts) instead of the fields above. A new figure has it on; one saved before it has none.
   */
  followFigureStyle?: boolean;
}

/** The Strategy tab's controls, mirrored into the workspace so a saved strategy comes back as left. */
export interface StrategyConfig {
  mode: "single" | "multi";
  exportDpi: number;
  multiPops: string[];
  popId: string;
  fullPath: boolean;
  gateView: ("forward" | "back")[];
  displayMode: string;
  maxEvents: number;
  allEvents: boolean;
  plotSize: number;
  nColumns: number;
  fitToColumns: boolean;
  pointSize: number;
  pointAlpha: number;
  contourThreshold: number;
  /** Contour lines per panel; absent on older configs (the renderer's default, 10). */
  contourLevels?: number;
  kdeBandwidth: number;
  pubStyle: boolean;
  gateLineWidth: number;
  gateEdgeMode?: GateEdgeMode;
  /** Gate labels in bold; absent reads as off. */
  gateLabelBold?: boolean;
  /** Under publication style, a white backing behind each gate label at this opacity; absent reads as 0.6. */
  labelBackground?: number;
  /** Arrows from each gate to the panel of the population it makes, on the multi-population grid; absent on older configs (on). */
  showArrows?: boolean;
  /** The arrows' line width, px; absent reads as 1.5. */
  arrowWidth?: number;
  /** Where an arrow leaves its panel: level with the gate's label (absent), or with the gate's centroid. */
  arrowAnchor?: "label" | "gate";
  /**
   * How the multi-population grid is laid out: "tree", a column per depth and a row per traced
   * population; "flow", the tree walked depth first and wrapped into rows of nColumns panels.
   * Absent reads as "tree".
   */
  layout?: "tree" | "flow";
  fontTick: number;
  fontAxis: number;
  fontTitle: number;
  fontGate: number;
  /**
   * Take the four text sizes from the workspace's figure style (figureStyle.ts) instead of the
   * fields above. A new strategy has it on; one saved before it has none.
   */
  followFigureStyle?: boolean;
}

export interface IllustrationPreset {
  name: string;
  config: IllustrationConfig;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A named Plotting chart: its settings in the shape `plotting` has, the tab's `prop.` keys. */
export interface WorkspacePlottingChart {
  id: string;
  name: string;
  plotting: Record<string, unknown>;
}

/** The Plotting tab's charts and the one shown. */
export interface WorkspacePlottingCharts {
  activeId: string;
  charts: WorkspacePlottingChart[];
}

/** The name and id of the one chart a workspace saved before named charts is read as. */
export const FIRST_PLOTTING_CHART = { id: "chart-1", name: "Chart 1" } as const;

/**
 * The Plotting charts a workspace holds: its named charts, each with an id, a name and a settings
 * record, malformed or repeated entries dropped; else, as in a workspace saved before named charts,
 * one chart named "Chart 1" holding the workspace's `plotting` settings. The settings records are
 * passed on as saved; the Plotting tab keeps only the fields it knows when it shows a chart.
 */
export function workspacePlottingCharts(ws: Pick<WorkspaceFile, "plotting" | "plottingCharts">): WorkspacePlottingCharts {
  const saved: unknown = ws.plottingCharts;
  const charts: WorkspacePlottingChart[] = [];
  if (isRecord(saved) && Array.isArray(saved.charts)) {
    for (const chart of saved.charts) {
      if (!isRecord(chart) || typeof chart.id !== "string" || !chart.id || typeof chart.name !== "string" || !isRecord(chart.plotting)) continue;
      if (charts.some(({ id }) => id === chart.id)) continue;
      charts.push({ id: chart.id, name: chart.name, plotting: structuredClone(chart.plotting) });
    }
  }
  if (charts.length) {
    const activeId = isRecord(saved) && charts.some(({ id }) => id === saved.activeId) ? (saved.activeId as string) : charts[0].id;
    return { activeId, charts };
  }
  return {
    activeId: FIRST_PLOTTING_CHART.id,
    charts: [{ ...FIRST_PLOTTING_CHART, plotting: isRecord(ws.plotting) ? structuredClone(ws.plotting) : {} }],
  };
}

function invalidWorkspace(detail: string): never {
  throw new Error(`Invalid GateLab workspace: ${detail}`);
}

/** A matrix as it was supplied: a label, at least two $PnN names, and a square matrix of finite numbers over them. */
function isExternalSpillover(value: unknown): value is ExternalSpillover {
  if (!isRecord(value) || typeof value.label !== "string") return false;
  const { channels, matrix } = value;
  if (!Array.isArray(channels) || channels.length < 2 || !channels.every((c) => typeof c === "string" && c.length > 0)) return false;
  if (new Set(channels).size !== channels.length) return false;
  const { leftOut } = value;
  if (leftOut !== undefined && !(Array.isArray(leftOut) && leftOut.every((c) => typeof c === "string" && channels.includes(c)) &&
    new Set(leftOut).size === leftOut.length)) return false;
  return Array.isArray(matrix) && matrix.length === channels.length && matrix.every((row) =>
    Array.isArray(row) && row.length === channels.length && row.every((v) => typeof v === "number" && Number.isFinite(v)));
}

function finitePair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "number" && Number.isFinite(v));
}

function positiveNumericRecord(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.entries(value).every(
    ([key, entry]) => key.length > 0 && typeof entry === "number" && Number.isFinite(entry) && entry > 0,
  );
}

/** Each entry a transform spec: a known kind, every other field a finite number, a boolean or a small record. */
function transformRecord(value: unknown): value is Record<string, TransformSpec> {
  const kinds = new Set(["identity", "asinh", "logicle", "hyperlog", "biex", "wsplog", "flog", "flowjoChannels"]);
  return isRecord(value) && Object.entries(value).every(([key, entry]) =>
    key.length > 0 && isRecord(entry) && typeof entry.kind === "string" && kinds.has(entry.kind)
    && (entry.kind !== "hyperlog" || parseTransformSpec(entry) !== null));
}

/** Each entry a biexponential's five numbers, with an optional integer table resolution. */
function biexRecord(value: unknown): value is Record<string, BiexParams> {
  return isRecord(value) && Object.entries(value).every(([key, entry]) => {
    if (key.length === 0 || !isRecord(entry)) return false;
    const numbers = ["maxValue", "pos", "neg", "widthBasis", "channelRange"].every(
      (field) => typeof entry[field] === "number" && Number.isFinite(entry[field] as number),
    );
    const table = entry.tableChannels;
    const spline = entry.spline;
    return numbers && (table === undefined || (typeof table === "number" && Number.isInteger(table) && table > 1))
      && (spline === undefined || typeof spline === "boolean");
  });
}

const DIVISION_PROFILE_KEYS = new Set([
  "channelKey",
  "boundaries",
  "n",
  "colName",
  "coordinateBindingKey",
  "populationId",
  "hierarchyId",
]);

function validateDivisionProfile(value: unknown, sampleIndex: number): void {
  const label = `sample ${sampleIndex + 1} division profile`;
  if (!isRecord(value)) invalidWorkspace(`${label} is not an object.`);
  const extra = Object.keys(value).filter((key) => !DIVISION_PROFILE_KEYS.has(key));
  if (extra.length > 0) {
    invalidWorkspace(`${label} has unexpected fields: ${extra.join(", ")}.`);
  }
  if (typeof value.channelKey !== "string" || value.channelKey.trim().length === 0) {
    invalidWorkspace(`${label} has an invalid channelKey.`);
  }
  if (typeof value.colName !== "string" || value.colName.trim().length === 0) {
    invalidWorkspace(`${label} has an invalid colName.`);
  }
  if (!Number.isInteger(value.n) || (value.n as number) < 1 || (value.n as number) > 11) {
    invalidWorkspace(`${label} must have an integer n from 1 to 11.`);
  }
  if (!Array.isArray(value.boundaries)) {
    invalidWorkspace(`${label} boundaries must be an array.`);
  }
  const boundaries = value.boundaries as unknown[];
  if (boundaries.length !== value.n) {
    invalidWorkspace(`${label} boundary count must equal n.`);
  }
  for (let i = 0; i < boundaries.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(boundaries, i) ||
        typeof boundaries[i] !== "number" || !Number.isFinite(boundaries[i])) {
      invalidWorkspace(`${label} boundaries must be dense finite numbers.`);
    }
    if (i > 0 && (boundaries[i] as number) <= (boundaries[i - 1] as number)) {
      invalidWorkspace(`${label} boundaries must be strictly increasing.`);
    }
  }
  if (value.coordinateBindingKey !== undefined &&
      (typeof value.coordinateBindingKey !== "string" || value.coordinateBindingKey.trim().length === 0)) {
    invalidWorkspace(`${label} has an invalid coordinateBindingKey.`);
  }
  for (const key of ["populationId", "hierarchyId"] as const) {
    if (value[key] !== undefined && (typeof value[key] !== "string" || (value[key] as string).trim().length === 0)) {
      invalidWorkspace(`${label} has an invalid ${key}.`);
    }
  }
}

/**
 * Validate one population tree against the shared gate table. `label` prefixes messages for a
 * parked hierarchy ("hierarchy \"B\": ") and is empty for the active one.
 */
function validatePopulationTree(
  gates: Record<string, Gate>,
  populations: PopulationMap,
  rootId: unknown,
  activePop: unknown,
  label = "",
): void {
  try {
    if (typeof rootId !== "string" || rootId.length === 0 || !populations[rootId]) {
      invalidWorkspace("root_population_id is missing or does not identify a population.");
    }

    const popIds = Object.keys(populations);
    for (const [popId, value] of Object.entries(populations)) {
      if (!isRecord(value)) invalidWorkspace(`population "${popId}" is not an object.`);
      const pop = value as unknown as PopulationMap[string];
      if (pop.population_id !== popId) invalidWorkspace(`population map key "${popId}" does not match its population_id.`);
      if (typeof pop.name !== "string" || pop.name.trim().length === 0) invalidWorkspace(`population "${popId}" has no name.`);
      if (pop.gate_logic !== "and" && pop.gate_logic !== "or") invalidWorkspace(`population "${popId}" has invalid gate_logic.`);
      if (!Array.isArray(pop.children) || !pop.children.every((id) => typeof id === "string")) {
        invalidWorkspace(`population "${popId}" has invalid children.`);
      }
      if (new Set(pop.children).size !== pop.children.length) invalidWorkspace(`population "${popId}" lists a child more than once.`);
      if (!Array.isArray(pop.gate_refs)) invalidWorkspace(`population "${popId}" has invalid gate_refs.`);

      if (popId === rootId) {
        if (pop.parent_id !== null) invalidWorkspace("the root population must have parent_id = null.");
        if (pop.gate_refs.length) invalidWorkspace("the root population cannot contain gate references.");
      } else if (typeof pop.parent_id !== "string" || !populations[pop.parent_id]) {
        invalidWorkspace(`population "${popId}" has a missing parent.`);
      } else if (pop.parent_id === popId) {
        invalidWorkspace(`population "${popId}" cannot be its own parent.`);
      }

      for (const childId of pop.children) {
        const child = populations[childId];
        if (!child) invalidWorkspace(`population "${popId}" refers to missing child "${childId}".`);
        if (child.parent_id !== popId) invalidWorkspace(`parent/child links disagree for population "${childId}".`);
      }

      for (const ref of pop.gate_refs) {
        if (!isRecord(ref) || typeof ref.gate_id !== "string" || !gates[ref.gate_id]) {
          invalidWorkspace(`population "${popId}" has a dangling gate reference.`);
        }
        if (typeof ref.include !== "boolean") invalidWorkspace(`population "${popId}" has a gate reference without a boolean include value.`);
        const gate = gates[ref.gate_id];
        if (gate.gate_type === "quadrant") {
          if (!Number.isInteger(ref.quadrant) || ref.quadrant! < 1 || ref.quadrant! > 4) {
            invalidWorkspace(`population "${popId}" has an invalid quadrant reference.`);
          }
        } else if (ref.quadrant !== undefined && ref.quadrant !== null) {
          invalidWorkspace(`population "${popId}" assigns a quadrant to a non-quadrant gate.`);
        }
      }
    }

    for (const popId of popIds) {
      if (popId === rootId) continue;
      const parentId = populations[popId].parent_id!;
      if (!populations[parentId].children.includes(popId)) {
        invalidWorkspace(`population "${popId}" is absent from its parent's children list.`);
      }
    }

    const reached = new Set<string>();
    const visiting = new Set<string>();
    const walk = (popId: string): void => {
      if (visiting.has(popId)) invalidWorkspace(`population hierarchy contains a cycle at "${popId}".`);
      if (reached.has(popId)) return;
      visiting.add(popId);
      for (const childId of populations[popId].children) walk(childId);
      visiting.delete(popId);
      reached.add(popId);
    };
    walk(rootId);
    const unreachable = popIds.filter((id) => !reached.has(id));
    if (unreachable.length) invalidWorkspace(`population hierarchy contains unreachable nodes: ${unreachable.join(", ")}.`);

    if (activePop !== null && (typeof activePop !== "string" || !populations[activePop])) {
      invalidWorkspace("active_population_id does not identify a population.");
    }
  } catch (cause) {
    // A parked hierarchy's problems are reported under its name.
    if (label && cause instanceof Error) {
      invalidWorkspace(`${label}${cause.message.replace(/^Invalid GateLab workspace: /, "")}`);
    }
    throw cause;
  }
}

/**
 * Validate the persisted gating graph before it can be saved or applied.
 *
 * A dangling gate reference or inconsistent parent/children link changes population
 * membership rather than merely affecting presentation, so corrupt graphs are rejected
 * instead of being partially interpreted.
 */
export function validateWorkspace(ws: WorkspaceFile): true {
  if (!isRecord(ws)) invalidWorkspace("the workspace payload is not an object.");
  if (ws.format !== WORKSPACE_FORMAT || ws.version !== 2) {
    invalidWorkspace("unsupported format or version.");
  }
  if (ws.workspaceId !== undefined && (typeof ws.workspaceId !== "string" || ws.workspaceId.trim().length === 0)) {
    invalidWorkspace("workspaceId must be a non-empty string when present.");
  }
  if (!Array.isArray(ws.samples) || ws.samples.length === 0) {
    invalidWorkspace("at least one sample is required.");
  }

  const dataPaths = new Set<string>();
  const sampleIds = new Set<string>();
  ws.samples.forEach((sample, i) => {
    if (!isRecord(sample)) invalidWorkspace(`sample ${i + 1} is not an object.`);
    if (typeof sample.fileName !== "string" || sample.fileName.trim().length === 0) {
      invalidWorkspace(`sample ${i + 1} has no file name.`);
    }
    if (typeof sample.dataPath !== "string" || !sample.dataPath.startsWith("data/") ||
        sample.dataPath.split("/").some((part) => part === "" || part === "..")) {
      invalidWorkspace(`sample ${i + 1} has an unsafe or empty dataPath.`);
    }
    if (dataPaths.has(sample.dataPath)) invalidWorkspace(`duplicate sample dataPath "${sample.dataPath}".`);
    dataPaths.add(sample.dataPath);
    if (sample.sampleId !== undefined) {
      if (typeof sample.sampleId !== "string" || sample.sampleId.trim().length === 0) {
        invalidWorkspace(`sample ${i + 1} has an invalid sampleId.`);
      }
      if (sampleIds.has(sample.sampleId)) {
        invalidWorkspace(`duplicate sampleId "${sample.sampleId}".`);
      }
      sampleIds.add(sample.sampleId);
    }
    if (!isRecord(sample.logicleW) || typeof sample.compensationOn !== "boolean") {
      invalidWorkspace(`sample ${i + 1} has invalid transform or compensation settings.`);
    }
    if (sample.scatterCofactor !== undefined && !positiveNumericRecord(sample.scatterCofactor)) {
      invalidWorkspace(`sample ${i + 1} has invalid scatter cofactors.`);
    }
    if (
      sample.scatterLinear !== undefined &&
      (!Array.isArray(sample.scatterLinear) ||
        !sample.scatterLinear.every((key) => typeof key === "string"))
    ) {
      invalidWorkspace(`sample ${i + 1} has an invalid linear-scatter channel list.`);
    }
    if (
      sample.fluorArcsinh !== undefined &&
      (!Array.isArray(sample.fluorArcsinh) ||
        !sample.fluorArcsinh.every((key) => typeof key === "string"))
    ) {
      invalidWorkspace(`sample ${i + 1} has an invalid arcsinh-fluorescence channel list.`);
    }
    if (sample.fluorBiex !== undefined && !biexRecord(sample.fluorBiex)) {
      invalidWorkspace(`sample ${i + 1} has an invalid biexponential channel list.`);
    }
    if (sample.fluorBiexRecorded !== undefined && !biexRecord(sample.fluorBiexRecorded)) {
      invalidWorkspace(`sample ${i + 1} has an invalid recorded biexponential list.`);
    }
    if (sample.cytofCofactor !== undefined &&
        (typeof sample.cytofCofactor !== "number" || !Number.isFinite(sample.cytofCofactor) || sample.cytofCofactor <= 0)) {
      invalidWorkspace(`sample ${i + 1} has an invalid CyTOF cofactor.`);
    }
    if (
      sample.instrumentMode !== undefined &&
      sample.instrumentMode !== "auto" &&
      sample.instrumentMode !== "flow" &&
      sample.instrumentMode !== "cytof"
    ) {
      invalidWorkspace(`sample ${i + 1} has an invalid instrument mode.`);
    }
    if (sample.division !== undefined) validateDivisionProfile(sample.division, i);
    if (sample.derived !== undefined && (!Array.isArray(sample.derived) || !sample.derived.every(isDerivedChannelRecord))) {
      invalidWorkspace(`sample ${i + 1} has an invalid derived channel.`);
    }
    if (sample.externalSpillover !== undefined && !isExternalSpillover(sample.externalSpillover)) {
      invalidWorkspace(`sample ${i + 1} has an invalid spillover matrix.`);
    }
  });
  if (!Number.isInteger(ws.activeSample) || ws.activeSample < 0 || ws.activeSample >= ws.samples.length) {
    invalidWorkspace("activeSample is outside the sample list.");
  }
  if (ws.illustration?.figure !== undefined && !isFigureSpec(ws.illustration.figure)) invalidWorkspace("illustration figure settings are malformed.");
  if (ws.illustrationPresets !== undefined && (!Array.isArray(ws.illustrationPresets) || ws.illustrationPresets.some(p => !isRecord(p) || !isRecord(p.config) || (p.config.figure !== undefined && !isFigureSpec(p.config.figure))))) invalidWorkspace("illustration preset settings are malformed.");
  if (ws.hostedAssayId !== undefined && (typeof ws.hostedAssayId !== "string" || !ws.hostedAssayId)) invalidWorkspace("hostedAssayId must be a non-empty string.");
  if (ws.hostedChannelTransforms !== undefined && !transformRecord(ws.hostedChannelTransforms)) invalidWorkspace("hostedChannelTransforms must map channel keys to transform specs.");

  if (!isRecord(ws.scales) || !isRecord(ws.scales.globalScales)) {
    invalidWorkspace("shared scale settings are missing or invalid.");
  }
  for (const [channel, range] of Object.entries(ws.scales.globalScales)) {
    if (!channel || !finitePair(range) || range[1] <= range[0]) {
      invalidWorkspace(`shared scale for "${channel}" is invalid.`);
    }
  }
  if (
    ws.scales.lockBetweenFiles !== undefined &&
    typeof ws.scales.lockBetweenFiles !== "boolean"
  ) {
    invalidWorkspace("the scale-lock setting is invalid.");
  }
  if (ws.scales.perSampleGlobalScales !== undefined) {
    if (!isRecord(ws.scales.perSampleGlobalScales)) {
      invalidWorkspace("per-sample scale settings are invalid.");
    }
    for (const [sampleId, sampleScales] of Object.entries(ws.scales.perSampleGlobalScales)) {
      if (!sampleId || !isRecord(sampleScales)) {
        invalidWorkspace("per-sample scale settings are invalid.");
      }
      for (const [channel, range] of Object.entries(sampleScales)) {
        if (!channel || !finitePair(range) || range[1] <= range[0]) {
          invalidWorkspace(`scale for "${channel}" in sample "${sampleId}" is invalid.`);
        }
      }
    }
  }
  if (!isRecord(ws.display) || typeof ws.display.xChannel !== "string" || typeof ws.display.yChannel !== "string" ||
      !["pseudocolor", "dots", "contour"].includes(ws.display.mode) ||
      !Number.isFinite(ws.display.maxEvents) || ws.display.maxEvents < 0 ||
      !Number.isFinite(ws.display.contourThreshold)) {
    invalidWorkspace("display settings are missing or invalid.");
  }
  if (ws.display.fontSizes !== undefined && (
    !isRecord(ws.display.fontSizes) ||
    !["tick", "axis", "title", "gate"].every((key) => {
      const size = ws.display.fontSizes?.[key as keyof GatingFontSizes];
      return typeof size === "number" && Number.isFinite(size) && size >= 6 && size <= 72;
    })
  )) {
    invalidWorkspace("gating font sizes are invalid.");
  }

  if (!isRecord(ws.gating)) invalidWorkspace("gating state is missing.");
  const gates = ws.gating.gates;
  const populations = ws.gating.populations;
  if (!isRecord(gates)) invalidWorkspace("gates must be an object keyed by gate_id.");
  if (!isRecord(populations)) invalidWorkspace("populations must be an object keyed by population_id.");

  const gateIds = Object.keys(gates);
  validateWorkspaceGates(gates);

  const order = ws.gating.gate_order;
  if (!Array.isArray(order) || !order.every((id) => typeof id === "string")) {
    invalidWorkspace("gate_order must be an array of gate IDs.");
  }
  if (new Set(order).size !== order.length) invalidWorkspace("gate_order contains duplicate IDs.");
  const gateSet = new Set(gateIds);
  const orderSet = new Set(order);
  const missingFromOrder = gateIds.filter((id) => !orderSet.has(id));
  const unknownInOrder = order.filter((id) => !gateSet.has(id));
  if (missingFromOrder.length || unknownInOrder.length) {
    invalidWorkspace(
      `gate_order does not match the gate map` +
      `${missingFromOrder.length ? ` (missing: ${missingFromOrder.join(", ")})` : ""}` +
      `${unknownInOrder.length ? ` (unknown: ${unknownInOrder.join(", ")})` : ""}.`,
    );
  }

  validatePopulationTree(gates, populations, ws.gating.root_population_id, ws.gating.active_population_id);
  const groups = ws.gating.groups;
  if (groups !== undefined) {
    if (!Array.isArray(groups)) invalidWorkspace("groups must be a list.");
    for (const g of groups) {
      if (!isRecord(g) || typeof g.id !== "string" || !g.id || typeof g.name !== "string") invalidWorkspace("a group needs an id and a name.");
    }
  }
  const hierarchyRefs = ws.gating.hierarchies;
  if (hierarchyRefs !== undefined) {
    if (!Array.isArray(hierarchyRefs) || hierarchyRefs.length === 0) invalidWorkspace("hierarchies must be a non-empty list.");
    const ids = new Set<string>();
    for (const ref of hierarchyRefs) {
      if (!isRecord(ref) || typeof ref.id !== "string" || !ref.id || typeof ref.name !== "string" || !ref.name.trim()) {
        invalidWorkspace("every hierarchy needs an id and a name.");
      }
      if (ids.has(ref.id)) invalidWorkspace(`hierarchy id "${ref.id}" is listed twice.`);
      if (ref.owner_sample_id !== undefined && (typeof ref.owner_sample_id !== "string" || !ref.owner_sample_id)) {
        invalidWorkspace(`hierarchy "${ref.name}" has a malformed owner_sample_id.`);
      }
      if (ref.owner_sample_id !== undefined && !sampleIds.has(ref.owner_sample_id)) {
        invalidWorkspace(`hierarchy "${ref.name}" names a file owner that is not in the workspace.`);
      }
      if (ref.structure_locked !== undefined && typeof ref.structure_locked !== "boolean") {
        invalidWorkspace(`hierarchy "${ref.name}" has a malformed structure_locked flag.`);
      }
      // A group's tree is owned by its group; it is locked the way a file's copy is.
      if (ref.owner_group_id !== undefined && (typeof ref.owner_group_id !== "string" || !ref.owner_group_id)) {
        invalidWorkspace(`hierarchy "${ref.name}" has a malformed owner_group_id.`);
      }
      if (ref.owner_group_id !== undefined && !(ws.gating.groups ?? []).some((g) => isRecord(g) && g.id === ref.owner_group_id)) {
        invalidWorkspace(`hierarchy "${ref.name}" names a group that is not in the workspace.`);
      }
      if (ref.owner_sample_id !== undefined && ref.owner_group_id !== undefined) {
        invalidWorkspace(`hierarchy "${ref.name}" cannot belong to both a file and a group.`);
      }
      if (ref.structure_locked === true && !ref.owner_sample_id && !ref.owner_group_id) {
        // A tree locked with no owner: files saved by 0.8.0 carry a group's tree this way, the
        // group named as the tree is. The tree is given to that group; without one it is
        // unlocked, an ordinary copy, rather than the whole workspace refused.
        const group = (ws.gating.groups ?? []).find((g) =>
          isRecord(g) && typeof g.name === "string" && typeof g.id === "string" && g.name.trim().toLowerCase() === ref.name.trim().toLowerCase());
        if (group) ref.owner_group_id = group.id as string;
        else delete ref.structure_locked;
      }
      for (const [field, mapping] of [
        ["source_gate_ids", ref.source_gate_ids],
        ["source_population_ids", ref.source_population_ids],
      ] as const) {
        if (mapping !== undefined && (!isRecord(mapping) ||
            Object.entries(mapping).some(([copyId, sourceId]) => !copyId || typeof sourceId !== "string" || !sourceId))) {
          invalidWorkspace(`hierarchy "${ref.name}" has a malformed ${field}.`);
        }
      }
      if ((ref.source_gate_ids !== undefined || ref.source_population_ids !== undefined) && !ref.source_hierarchy_id) {
        invalidWorkspace(`hierarchy "${ref.name}" has source correspondence without a source hierarchy.`);
      }
      ids.add(ref.id);
    }
    for (const ref of hierarchyRefs) {
      if (ref.source_hierarchy_id !== undefined &&
          (typeof ref.source_hierarchy_id !== "string" || !ids.has(ref.source_hierarchy_id) || ref.source_hierarchy_id === ref.id)) {
        invalidWorkspace(`hierarchy "${ref.name}" has an invalid source_hierarchy_id.`);
      }
    }
    const activeId = ws.gating.active_hierarchy_id;
    if (typeof activeId !== "string" || !ids.has(activeId)) invalidWorkspace("active_hierarchy_id does not name a listed hierarchy.");
    const stored = ws.gating.stored_hierarchies ?? [];
    if (!Array.isArray(stored)) invalidWorkspace("stored_hierarchies must be a list.");
    const storedIds = new Set<string>();
    for (const h of stored) {
      if (!isRecord(h) || typeof h.id !== "string" || !ids.has(h.id) || h.id === activeId) {
        invalidWorkspace("a stored hierarchy must be a listed, non-active hierarchy.");
      }
      if (storedIds.has(h.id)) invalidWorkspace(`hierarchy "${h.id}" is stored twice.`);
      storedIds.add(h.id);
      if (!isRecord(h.populations)) invalidWorkspace(`hierarchy "${h.name}" has no population map.`);
      // Against its OWN gates where it has them; against the shared table for a workspace
      // written before hierarchies owned their geometry.
      if (h.gates !== undefined && !isRecord(h.gates)) {
        invalidWorkspace(`hierarchy "${h.name}" has a malformed gate table.`);
      }
      const hierarchyGates = (h.gates as Record<string, Gate> | undefined) ?? gates;
      for (const g of Object.values(hierarchyGates)) {
        const bounds = isRecord(g) ? (g as { bounds?: unknown }).bounds : undefined;
        if (bounds !== undefined && (g.gate_type !== "rectangle" || !isRectangleBounds(bounds))) {
          invalidWorkspace(`hierarchy "${h.name}": gate "${g.gate_id}" has an invalid bounds value.`);
        }
      }
      validatePopulationTree(hierarchyGates, h.populations as PopulationMap, h.root_population_id, h.active_population_id, `hierarchy "${h.name}": `);
    }
    for (const id of ids) {
      if (id !== activeId && !storedIds.has(id)) invalidWorkspace(`hierarchy "${id}" is listed but its tree is missing.`);
    }
  }
  const perFile = ws.gating.perFileHierarchies;
  if (perFile !== undefined && typeof perFile !== "boolean") invalidWorkspace("perFileHierarchies must be true or false.");
  const perFileCopies = ws.gating.perFileHierarchyCopiesInitialized;
  if (perFileCopies !== undefined && typeof perFileCopies !== "boolean") {
    invalidWorkspace("perFileHierarchyCopiesInitialized must be true or false.");
  }
  for (const wss of ws.samples) {
    // An unknown id is tolerated (the file falls back to the first hierarchy), a non-string is not.
    if (wss.hierarchyId !== undefined && (typeof wss.hierarchyId !== "string" || !wss.hierarchyId)) {
      invalidWorkspace(`sample "${wss.fileName}" has a malformed hierarchyId.`);
    }
    // Likewise a group id: one naming no listed group is dropped on load, a non-string is refused.
    if (wss.groupId !== undefined && (typeof wss.groupId !== "string" || !wss.groupId)) {
      invalidWorkspace(`sample "${wss.fileName}" has a malformed groupId.`);
    }
    // The acquisition keywords the file was saved with: an object of strings, nothing else.
    if (wss.identity !== undefined && (
      !wss.identity || typeof wss.identity !== "object" || Array.isArray(wss.identity) ||
      Object.entries(wss.identity).some(([k, v]) => !["$TOT", "$DATE", "$BTIM", "$ETIM", "GUID"].includes(k) || typeof v !== "string")
    )) {
      invalidWorkspace(`sample "${wss.fileName}" has a malformed identity.`);
    }
    // Attached images: a list of records naming the source file; nothing else is accepted.
    if (wss.images !== undefined && (!Array.isArray(wss.images) || !wss.images.every(isCellImageRecord))) {
      invalidWorkspace(`sample "${wss.fileName}" has a malformed images record.`);
    }
  }
  const selectedGate = ws.gating.selected_gate_id;
  if (selectedGate !== null && (typeof selectedGate !== "string" || !gates[selectedGate])) {
    invalidWorkspace("selected_gate_id does not identify a gate.");
  }
  return true;
}

/**
 * Each gate on its own: its id, name, channels and transforms, and its geometry (every vertex,
 * centre, mean and covariance finite). validateWorkspace applies it to every saved workspace, and
 * the version 3 packers (workspaceV3.ts) before they write, so that no save writes a gate the
 * reopen would refuse: JSON writes a non-finite coordinate as null.
 */
export function validateWorkspaceGates(gates: Record<string, unknown>): void {
  for (const [gateId, value] of Object.entries(gates)) {
    if (!isRecord(value)) invalidWorkspace(`gate "${gateId}" is not an object.`);
    const gate = value as unknown as Gate;
    if (gate.gate_id !== gateId) invalidWorkspace(`gate map key "${gateId}" does not match its gate_id.`);
    if (typeof gate.name !== "string" || gate.name.trim().length === 0) invalidWorkspace(`gate "${gateId}" has no name.`);
    if (typeof gate.x_channel !== "string" || !gate.x_channel || typeof gate.y_channel !== "string" || !gate.y_channel) {
      invalidWorkspace(`gate "${gateId}" has invalid channel identifiers.`);
    }
    // The transforms introduced with FlowJo's own rule are held to their readers' checks: a grid
    // (flowjoChannels) that cannot be built, or a biex table this build cannot build, would
    // otherwise be evaluated as something else. Every other kind is read as it always was.
    for (const spec of Object.values((gate as { transforms?: Record<string, unknown> }).transforms ?? {})) {
      if (!isRecord(spec)) continue;
      const table = spec.tableChannels;
      const bad = spec.kind === "flowjoChannels"
        ? parseFlowJoGridSpec(spec) === null
        : spec.kind === "biex" && table !== undefined && !(typeof table === "number" && Number.isInteger(table) && table > 1);
      if (bad) invalidWorkspace(`gate "${gateId}" has an invalid ${String(spec.kind)} transform.`);
    }
    if (gate.gate_type === "polygon" || gate.gate_type === "rectangle") {
      const minVertices = gate.gate_type === "polygon" ? 3 : 2;
      if (!Array.isArray(gate.vertices) || gate.vertices.length < minVertices || !gate.vertices.every(finitePair)) {
        invalidWorkspace(`${gate.gate_type} gate "${gateId}" has invalid geometry.`);
      }
      // A value this build does not know would be evaluated as the default rule without a word.
      // Absent is valid: a rectangle saved before the field existed is closed (RectangleBounds).
      if (gate.bounds !== undefined && (gate.gate_type !== "rectangle" || !isRectangleBounds(gate.bounds))) {
        invalidWorkspace(`${gate.gate_type} gate "${gateId}" has an invalid bounds value.`);
      }
      // FlowJo's raw vertices for a grid polygon, and the axes a rule-imported FlowJo rectangle was
      // saved on (models.ts): read only by the FlowJo export, and refused whole when malformed.
      if (gate.flowjo_vertices !== undefined && (gate.gate_type !== "polygon" || !Array.isArray(gate.flowjo_vertices)
        || gate.flowjo_vertices.length !== gate.vertices.length || !gate.flowjo_vertices.every(finitePair))) {
        invalidWorkspace(`${gate.gate_type} gate "${gateId}" has invalid vertices from a FlowJo workspace.`);
      }
      if (gate.flowjo_axes !== undefined && (gate.gate_type !== "rectangle" || !isRecord(gate.flowjo_axes)
        || !Object.values(gate.flowjo_axes).every((axis) => parseFlowJoGridAxis(axis) !== null))) {
        invalidWorkspace(`${gate.gate_type} gate "${gateId}" has invalid axes from a FlowJo workspace.`);
      }
      // The bounds FlowJo saved where its rule opened one: finite or null, per channel.
      const boundOrNull = (n: unknown): boolean => n === null || (typeof n === "number" && Number.isFinite(n));
      if (gate.flowjo_bounds !== undefined && (gate.gate_type !== "rectangle" || !isRecord(gate.flowjo_bounds)
        || !Object.values(gate.flowjo_bounds).every((b) => Array.isArray(b) && b.length === 2 && b.every(boundOrNull)))) {
        invalidWorkspace(`${gate.gate_type} gate "${gateId}" has invalid bounds from a FlowJo workspace.`);
      }
      const fp = gate.flowjo_polygon as unknown;
      if (fp !== undefined && (gate.gate_type !== "polygon" || !isRecord(fp) || !Number.isInteger(fp.quadId)
        || !(fp.gateResolution === null || Number.isInteger(fp.gateResolution)))) {
        invalidWorkspace(`${gate.gate_type} gate "${gateId}" has invalid polygon attributes from a FlowJo workspace.`);
      }
    } else if (gate.gate_type === "quadrant") {
      if (!finitePair(gate.center)) invalidWorkspace(`quadrant gate "${gateId}" has an invalid center.`);
      if (gate.curl !== undefined && !validCurl(gate.curl)) {
        invalidWorkspace(`quadrant gate "${gateId}" has an invalid curl.`);
      }
      if (gate.arms !== undefined && (gate.curl !== undefined || !validArms(gate.center, gate.arms))) {
        invalidWorkspace(`quadrant gate "${gateId}" has invalid arms.`);
      }
    } else if (gate.gate_type === "ellipse") {
      // An ellipse carries the Gating-ML form and no vertices at all: mean, a symmetric 2x2
      // covariance, and the distanceSquare the boundary sits at. Everything drawn or evaluated
      // is derived from those, so they are what has to survive the round trip.
      if (!finitePair(gate.mean)) invalidWorkspace(`ellipse gate "${gateId}" has an invalid mean.`);
      const cov = gate.covariance as unknown;
      if (!Array.isArray(cov) || cov.length !== 2 || !cov.every(finitePair)) {
        invalidWorkspace(`ellipse gate "${gateId}" has an invalid covariance matrix.`);
      }
      const [[, b], [c]] = cov as [[number, number], [number, number]];
      if (b !== c) invalidWorkspace(`ellipse gate "${gateId}" has a non-symmetric covariance matrix.`);
      if (typeof gate.distance_square !== "number" || !Number.isFinite(gate.distance_square)
        || gate.distance_square <= 0) {
        invalidWorkspace(`ellipse gate "${gateId}" has an invalid distance_square.`);
      }
    } else {
      invalidWorkspace(`gate "${gateId}" has unsupported gate_type "${String((gate as { gate_type?: unknown }).gate_type)}".`);
    }
  }
}

/** Pack workspace JSON + each sample's FCS bytes (keyed by dataPath) into a bundled .gatelab zip. */
export function packWorkspace(
  ws: WorkspaceFile,
  fcsByPath: Record<string, Uint8Array>,
  gatingMLXml?: string,
): Uint8Array {
  validateWorkspace(ws);
  const files: Record<string, Uint8Array> = { "workspace.json": strToU8(JSON.stringify(stampWorkspaceV2(ws), null, 2)) };
  for (const sample of ws.samples) {
    const bytes = fcsByPath[sample.dataPath];
    if (!(bytes instanceof Uint8Array)) {
      invalidWorkspace(`bundled FCS data is missing for "${sample.fileName}" (${sample.dataPath}).`);
    }
    files[sample.dataPath] = bytes;
  }
  if (gatingMLXml) files["gates.gatingml.xml"] = strToU8(gatingMLXml);
  return zipSync(files, { level: 6 });
}

/** A lightweight reference workspace — JSON only; the FCS files are re-linked from disk on open. */
export function packWorkspaceReference(ws: WorkspaceFile): Uint8Array {
  validateWorkspace(ws);
  return strToU8(JSON.stringify(stampWorkspaceV2(ws), null, 2));
}

/** Re-save a workspace without silently changing its storage format. */
export function packWorkspaceForStorage(
  ws: WorkspaceFile,
  fcsByPath: Record<string, Uint8Array>,
  storage: WorkspaceStorage,
  gatingMLXml?: string,
): Uint8Array {
  return storage === "bundle"
    ? packWorkspace(ws, fcsByPath, gatingMLXml)
    : packWorkspaceReference(ws);
}

/**
 * Migrate only the explicitly supported v1/v2 formats to the live v2 model.
 * A samples-shaped future workspace must never be mistaken for current state.
 */
export function migrateWorkspaceToV2(raw: unknown): WorkspaceFile {
  if (!isRecord(raw) || raw.format !== WORKSPACE_FORMAT) {
    throw new Error("Unrecognized workspace format.");
  }
  const r = raw as Record<string, unknown>;
  // Version 2 as a GateLabR host stores it may list what it needs (stampHostedWorkspace).
  if (r.version === 2 && r.requiredFeatures !== undefined) {
    assertKnownWorkspaceFeatures(r.requiredFeatures);
    const { requiredFeatures: _features, ...rest } = r;
    return rest as unknown as WorkspaceFile;
  }
  if (r.version === 2) return raw as unknown as WorkspaceFile;
  // Version 4 is the version 2 layout holding something an older GateLab would misread, which
  // it names (workspaceFeatures.ts); read as version 2 once every feature is one this build has.
  if (r.version === WORKSPACE_VERSION_2_WITH_FEATURES) {
    assertKnownWorkspaceFeatures(r.requiredFeatures);
    const { requiredFeatures: _features, ...rest } = r;
    return { ...rest, version: 2 } as unknown as WorkspaceFile;
  }
  if (r.version !== 1) {
    throw new Error(
      `Unsupported GateLab workspace version '${String(r.version)}'; this app can open versions 1 to 4.`,
    );
  }
  // v1 (single sample) → v2
  const s1 = (r.sample ?? {}) as { fileName?: string; dataPath?: string };
  const scales = (r.scales ?? {}) as { logicleW?: Record<string, number>; globalScales?: Record<string, [number, number]> };
  const comp = (r.compensation ?? {}) as { on?: boolean };
  return {
    format: WORKSPACE_FORMAT,
    version: 2,
    workspaceId: typeof r.workspaceId === "string" && r.workspaceId.trim() ? r.workspaceId : undefined,
    savedAt: (r.savedAt as string) ?? "",
    app: (r.app as string) ?? "GateLab",
    samples: [
      {
        fileName: s1.fileName ?? "",
        dataPath: s1.dataPath ?? "data/sample.fcs",
        logicleW: scales.logicleW ?? {},
        compensationOn: comp.on ?? false,
      },
    ],
    activeSample: 0,
    gating: r.gating as WorkspaceFile["gating"],
    scales: { globalScales: scales.globalScales ?? {} },
    display: r.display as WorkspaceFile["display"],
  };
}

/**
 * Move the colours the old Illustration tab kept by population id (IllustrationConfig.popColors:
 * the workspace's Illustration settings, its Layout figures and its presets, in that order of
 * precedence) onto the populations of every tree that hold that id and have no colour of their
 * own, and empty those maps, so a population's colour lives only on the population. A workspace
 * without such a colour is returned as it is.
 */
export function withLegacyPopulationColors<
  T extends Pick<WorkspaceFile, "gating" | "illustration" | "illustrationPresets" | "layout">,
>(ws: T): T {
  const configsOf = (w: T): Partial<IllustrationConfig>[] => [
    ...(w.illustration ? [w.illustration] : []),
    ...(Array.isArray(w.layout?.sheets) ? w.layout.sheets : []).flatMap((sheet) => (Array.isArray(sheet?.items) ? sheet.items : [])
      .flatMap((item) => (item?.recipe?.kind === "figure" && item.recipe.illustration ? [item.recipe.illustration] : []))),
    ...(w.illustrationPresets ?? []).flatMap((preset) => (preset?.config ? [preset.config] : [])),
  ];
  const holds = (config: Partial<IllustrationConfig>) =>
    isRecord(config.popColors) && Object.keys(config.popColors).length > 0;
  if (!configsOf(ws).some(holds)) return ws;
  const next = structuredClone(ws);
  const trees: PopulationMap[] = [
    next.gating.populations,
    ...(next.gating.stored_hierarchies ?? []).map((h) => h.populations),
  ].filter(isRecord) as PopulationMap[];
  for (const config of configsOf(next)) {
    if (!holds(config)) continue;
    for (const [popId, color] of Object.entries(config.popColors!)) {
      if (!isHexColor(color)) continue;
      for (const populations of trees) {
        const pop = populations[popId];
        if (pop && !ownPopulationColor(pop)) pop.color = color.toLowerCase();
      }
    }
    config.popColors = {};
  }
  return next;
}

/**
 * Read a `.gatelab` file, auto-detecting the encoding: a zip ("PK") is a self-contained bundle
 * (returns each sample's FCS bytes by dataPath); otherwise it's a reference workspace (JSON,
 * `fcsByPath` is null and the caller re-links each sample's data file).
 */
export function readWorkspaceBytes(bytes: Uint8Array): {
  ws: WorkspaceFile;
  fcsByPath: Record<string, Uint8Array> | null;
  storage: WorkspaceStorage;
} {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(bytes);
    } catch {
      throw new Error("Not a valid GateLab workspace (could not read the zip).");
    }
    const raw = files["workspace.json"];
    if (!raw) throw new Error("Not a GateLab workspace: workspace.json is missing.");
    const ws = migrateWorkspaceToV2(parseJson(strFromU8(raw)));
    validateWorkspace(ws);
    const fcsByPath: Record<string, Uint8Array> = {};
    const missing: string[] = [];
    for (const s of ws.samples) {
      if (files[s.dataPath]) fcsByPath[s.dataPath] = files[s.dataPath];
      else missing.push(`${s.fileName} (${s.dataPath})`);
    }
    if (missing.length) {
      throw new Error(`Invalid GateLab workspace: bundled FCS data is missing for ${missing.join(", ")}.`);
    }
    return { ws, fcsByPath, storage: "bundle" };
  }
  const ws = migrateWorkspaceToV2(parseJson(strFromU8(bytes)));
  validateWorkspace(ws);
  return { ws, fcsByPath: null, storage: "reference" };
}

/**
 * Decode the storage envelope without coercing a future/current workspace into v2.
 * The App uses this first for v3 so exact sample/FCS contexts can be constructed before
 * asynchronous compensation-profile validation.
 */
export function readWorkspaceEnvelope(bytes: Uint8Array): WorkspaceEnvelope {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(bytes);
    } catch {
      throw new Error("Not a valid GateLab workspace (could not read the zip).");
    }
    return workspaceEnvelopeFromArchiveFiles(files);
  }
  return {
    raw: parseJson(strFromU8(bytes)),
    fcsByPath: null,
    storage: "reference",
    portableAssays: null,
  };
}

function workspaceEnvelopeFromArchiveFiles(
  files: Readonly<Record<string, Uint8Array>>,
): WorkspaceEnvelope {
  const encoded = files["workspace.json"];
  if (!encoded) throw new Error("Not a GateLab workspace: workspace.json is missing.");
  const raw = parseJson(strFromU8(encoded));
  if (!isRecord(raw) || !Array.isArray(raw.samples)) {
    throw new Error("Not a GateLab workspace: sample declarations are missing.");
  }
  const fcsByPath: Record<string, Uint8Array> = {};
  const missing: string[] = [];
  for (const candidate of raw.samples) {
    if (
      !isRecord(candidate) ||
      typeof candidate.fileName !== "string" ||
      typeof candidate.dataPath !== "string"
    ) {
      throw new Error("Not a GateLab workspace: a sample declaration is malformed.");
    }
    if (files[candidate.dataPath]) fcsByPath[candidate.dataPath] = files[candidate.dataPath];
    else missing.push(`${candidate.fileName} (${candidate.dataPath})`);
  }
  if (missing.length > 0) {
    throw new Error(`Invalid GateLab workspace: bundled FCS data is missing for ${missing.join(", ")}.`);
  }

  const encodedManifest = files[PORTABLE_ASSAY_MANIFEST_PATH];
  let portableAssays: PortableAssayArchiveEnvelope | null = null;
  if (encodedManifest) {
    const manifest = parsePortableAssayManifest(encodedManifest);
    const assayFiles: Record<string, Uint8Array> = {};
    for (const sample of manifest.samples) {
      for (const column of sample.assay?.columns ?? []) {
        const columnBytes = files[column.path];
        if (!columnBytes) {
          throw new Error(`Invalid portable assay bundle: declared assay file '${column.path}' is missing.`);
        }
        assayFiles[column.path] = columnBytes;
      }
    }
    for (const path of Object.keys(files)) {
      if (
        path.startsWith("assays/") &&
        path !== PORTABLE_ASSAY_MANIFEST_PATH &&
        !Object.prototype.hasOwnProperty.call(assayFiles, path)
      ) {
        throw new Error(`Invalid portable assay bundle: undeclared assay file '${path}' is present.`);
      }
    }
    portableAssays = Object.freeze({ manifest, files: Object.freeze(assayFiles) });
  }
  return {
    raw,
    fcsByPath,
    storage: "bundle",
    portableAssays,
  };
}

/**
 * Stream a workspace File so a large bundle is never duplicated as one compressed Uint8Array.
 * New bundles place their strict size manifest before FCS/assay payloads, allowing exact-size
 * allocation; legacy bundles remain supported with a bounded compatibility path.
 */
export async function readWorkspaceEnvelopeFromFile(file: File): Promise<WorkspaceEnvelope> {
  const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
    return readWorkspaceEnvelope(new Uint8Array(await file.arrayBuffer()));
  }

  const expectedSizes = new Map<string, number>();
  const compatibilityOutputLimit = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(512 * 1024 * 1024, file.size * 32),
  );
  const files = await readZipFileEntries(file, {
    select: (path) => path === "workspace.json" ||
      path === PORTABLE_ASSAY_MANIFEST_PATH ||
      path === STORED_ASSAY_MANIFEST_PATH ||
      path.startsWith("data/") ||
      (path.startsWith("assays/") && path.endsWith(".f32")),
    expectedSize: (path) => expectedSizes.get(path),
    // Old deflated bundles have no leading size manifest. Permit their data payloads while
    // retaining a tight cap for untrusted JSON metadata and unknown assay paths.
    unknownEntryLimit: (path) => path.startsWith("data/")
      ? compatibilityOutputLimit
      : 64 * 1024 * 1024,
    totalOutputLimit: compatibilityOutputLimit,
    onEntry: (path, bytes) => {
      if (path !== PORTABLE_ASSAY_MANIFEST_PATH) return;
      const manifest = parsePortableAssayManifest(bytes);
      const declaredSizes = portableAssayExpectedFileSizes(manifest);
      let declaredPayloadBytes = 0;
      for (const [entryPath, byteLength] of declaredSizes) {
        declaredPayloadBytes += byteLength;
        if (!Number.isSafeInteger(declaredPayloadBytes) || declaredPayloadBytes > file.size) {
          throw new Error("Invalid portable assay bundle: declared payload exceeds the archive size.");
        }
        expectedSizes.set(entryPath, byteLength);
      }
    },
  });
  const envelope = workspaceEnvelopeFromArchiveFiles(files);
  const storedManifest = files[STORED_ASSAY_MANIFEST_PATH];
  if (!storedManifest) return envelope;
  // Stored layers only spare a solve: a section that cannot be relied on is set aside, and the
  // workspace opens as one without it.
  try {
    return { ...envelope, storedAssays: await locateStoredAssays(file, storedManifest) };
  } catch (cause) {
    return { ...envelope, storedAssays: null, storedAssaysProblem: cause instanceof Error ? cause.message : String(cause) };
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Not a GateLab workspace (unrecognized / corrupt file).");
  }
}
