// workspaceViewState.ts — how the app was being looked at when the workspace was saved: the tab
// shown, whether the plot pooled the selected files or showed one, which files were selected, what
// the Gating plot was coloured by, the control drawn beneath it, what its points were sized by,
// and the Gating tab's further plots. Kept beside the engine's workspace under one top-level key
// (src/engine is frozen), as the gating states and the Plotting charts are; a workspace without
// the key opens as it did, and a malformed part is ignored.

import { DEFAULT_MARKER_PALETTE, MARKER_PALETTES, OVERLAY_PALETTES, type PaletteName } from "./engine/palettes";
import { normalizeMarkerColorPower } from "./engine/markerColour";
import type { CompanionPlotView } from "./plots/companionPlotPayload";
import { MAX_GATING_PLOTS, type GatingPlots } from "./ui/gatingPlotViews";

export const VIEW_STATE_FIELD = "viewState";

export const COLOUR_BY_KINDS = ["none", "population", "division", "sample", "coldata", "channel", "image", "objects", "cellclass"] as const;
export type ColourByKind = (typeof COLOUR_BY_KINDS)[number];

export interface SavedColourBy {
  by: ColourByKind;
  /** The colData column, for "coldata". */
  column?: string;
  /** The channel key, for "channel". */
  channel?: string;
  palette: PaletteName;
  markerPalette: PaletteName;
  markerPower: number;
}

export interface SavedGatingPlots {
  /** Every plot's view, the selected one's as the app showed it at the save. */
  views: CompanionPlotView[];
  selected: number;
  /** A plot side set by the grip, in px; null when fitted to the area. */
  side: number | null;
}

/** The file drawn in grey beneath the Gating plot (Display → Control beneath), and its opacity. */
export interface SavedControl {
  /** The control's sample id; null for none. */
  sampleId: string | null;
  opacity: number;
}

/** The channel the Gating plot's points are sized by, and which class of the colouring is sized. */
export interface SavedSizeBy {
  /** The channel key; null for none. */
  channel: string | null;
  /** "all", or a class index of the colouring (objects or single-cell class) as a string. */
  class: string;
}

/** The Control opacity slider's range. */
const CONTROL_OPACITY_MIN = 0.05;
const CONTROL_OPACITY_MAX = 1;

export interface WorkspaceViewState {
  activeTab?: string;
  pooled?: boolean;
  /** The files selected (checked); a pooled plot pools them. */
  selectedSampleIds?: string[];
  colourBy?: SavedColourBy;
  control?: SavedControl;
  sizeBy?: SavedSizeBy;
  gatingPlots?: SavedGatingPlots;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? [...value as string[]] : undefined;
const palette = (value: unknown, list: readonly { value: PaletteName }[]): PaletteName | undefined =>
  list.find((item) => item.value === value)?.value;

function readView(value: unknown): CompanionPlotView | null {
  if (!isRecord(value) || typeof value.xKey !== "string" || typeof value.yKey !== "string") return null;
  return {
    populationId: typeof value.populationId === "string" ? value.populationId : null,
    selectedPopulationIds: stringList(value.selectedPopulationIds) ?? [],
    xKey: value.xKey,
    yKey: value.yKey,
    histogram: value.histogram === true,
    selectedGateId: typeof value.selectedGateId === "string" ? value.selectedGateId : null,
    selectedGateIds: stringList(value.selectedGateIds) ?? [],
  };
}

function readColourBy(value: unknown): SavedColourBy | undefined {
  if (!isRecord(value) || !COLOUR_BY_KINDS.includes(value.by as ColourByKind)) return undefined;
  const by = value.by as ColourByKind;
  if (by === "coldata" && typeof value.column !== "string") return undefined;
  if (by === "channel" && typeof value.channel !== "string") return undefined;
  return {
    by,
    ...(by === "coldata" ? { column: value.column as string } : {}),
    ...(by === "channel" ? { channel: value.channel as string } : {}),
    palette: palette(value.palette, OVERLAY_PALETTES) ?? "default",
    markerPalette: palette(value.markerPalette, MARKER_PALETTES) ?? DEFAULT_MARKER_PALETTE,
    markerPower: normalizeMarkerColorPower(value.markerPower),
  };
}

function readControl(value: unknown): SavedControl | undefined {
  if (!isRecord(value) || (value.sampleId !== null && typeof value.sampleId !== "string")) return undefined;
  const opacity = value.opacity;
  if (typeof opacity !== "number" || !(opacity >= CONTROL_OPACITY_MIN && opacity <= CONTROL_OPACITY_MAX)) return undefined;
  return { sampleId: value.sampleId as string | null, opacity };
}

function readSizeBy(value: unknown): SavedSizeBy | undefined {
  if (!isRecord(value) || (value.channel !== null && typeof value.channel !== "string")) return undefined;
  if (typeof value.class !== "string" || !(value.class === "all" || /^\d+$/.test(value.class))) return undefined;
  return { channel: value.channel as string | null, class: value.class };
}

function readGatingPlots(value: unknown): SavedGatingPlots | undefined {
  if (!isRecord(value) || !Array.isArray(value.views)) return undefined;
  const views = value.views.map(readView);
  if (views.length < 1 || views.length > MAX_GATING_PLOTS || views.some((view) => view === null)) return undefined;
  const selected = typeof value.selected === "number" && Number.isInteger(value.selected) && value.selected >= 0 && value.selected < views.length
    ? value.selected
    : 0;
  const side = typeof value.side === "number" && Number.isFinite(value.side) && value.side > 0 ? value.side : null;
  return { views: views as CompanionPlotView[], selected, side };
}

/** The view state a saved workspace holds; only its well-formed parts. */
export function readWorkspaceViewState(workspace: unknown): WorkspaceViewState {
  if (!isRecord(workspace) || !isRecord(workspace[VIEW_STATE_FIELD])) return {};
  const raw = workspace[VIEW_STATE_FIELD] as Record<string, unknown>;
  const colourBy = readColourBy(raw.colourBy);
  const control = readControl(raw.control);
  const sizeBy = readSizeBy(raw.sizeBy);
  const gatingPlots = readGatingPlots(raw.gatingPlots);
  const selectedSampleIds = stringList(raw.selectedSampleIds);
  return {
    ...(typeof raw.activeTab === "string" ? { activeTab: raw.activeTab } : {}),
    ...(typeof raw.pooled === "boolean" ? { pooled: raw.pooled } : {}),
    ...(selectedSampleIds ? { selectedSampleIds } : {}),
    ...(colourBy ? { colourBy } : {}),
    ...(control ? { control } : {}),
    ...(sizeBy ? { sizeBy } : {}),
    ...(gatingPlots ? { gatingPlots } : {}),
  };
}

/**
 * The Gating tab's plots for a saved set of views: each plot a fresh slot, drawn with instances 1
 * to n. A view's population or channel the workspace no longer has is put back to `fallback`'s,
 * so no plot names what is not there.
 */
export function gatingPlotsFromSaved(
  saved: SavedGatingPlots,
  has: { population: (id: string) => boolean; channel: (key: string) => boolean; gate: (id: string) => boolean },
  fallback: CompanionPlotView,
): GatingPlots {
  const views = saved.views.map((view): CompanionPlotView => ({
    populationId: view.populationId && has.population(view.populationId) ? view.populationId : fallback.populationId,
    selectedPopulationIds: view.selectedPopulationIds.filter(has.population),
    xKey: has.channel(view.xKey) ? view.xKey : fallback.xKey,
    yKey: has.channel(view.yKey) ? view.yKey : fallback.yKey,
    histogram: view.histogram,
    selectedGateId: view.selectedGateId && has.gate(view.selectedGateId) ? view.selectedGateId : null,
    selectedGateIds: (view.selectedGateIds ?? []).filter(has.gate),
  }));
  return {
    slots: views.map((view, index) => ({ id: index + 1, instance: index + 1, view })),
    selected: saved.selected,
    nextId: views.length + 1,
  };
}

/**
 * The size-by for a saved one: its channel when the viewed file has it, with its class when the
 * colouring restored beside it has that class (`classCount` classes); none, for all cells,
 * otherwise.
 */
export function sizeByFromSaved(saved: SavedSizeBy, hasChannel: (key: string) => boolean, classCount: number): SavedSizeBy {
  if (saved.channel === null || !hasChannel(saved.channel)) return { channel: null, class: "all" };
  return { channel: saved.channel, class: saved.class !== "all" && Number(saved.class) < classCount ? saved.class : "all" };
}
