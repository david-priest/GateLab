/**
 * The state a workspace carries, as one record (App.tsx split, PR 3; plan "GateLab — splitting
 * App.tsx, plan (2026-12-15)", section 2).
 *
 * App holds each field in its own `useState`; `applySession` in App sets them from a record through
 * a `Record<keyof WorkspaceSession, setter>`, so a field added here without a setter does not
 * compile. New Workspace starts from `emptySession`; opening a workspace file and the hosted
 * restore build theirs from the workspace with `sessionFromWorkspace` (PR 4).
 */
import type { DriveTarget } from "../drive/types";
import type { DisplayMode, Sample } from "../engine/sample";
import type { GatingFontSizes, IllustrationPreset, WorkspaceFile, WorkspaceStorage, WorkspaceStoredHierarchy } from "../engine/workspace";
import { WORKSPACE_VERSION_3, newEmptyWorkspaceCompensationState, type WorkspaceFileV3 } from "../engine/workspaceV3";
import type { WorkspaceCompensationState } from "../engine/workspaceCompensation";
import { DEFAULT_FIGURE_STYLE, normalizeFigureStyle, type FigureStyle } from "../engine/figureStyle";
import { normalizeLayoutWorkspace, type LayoutWorkspace } from "../engine/layout";
import type { MetadataColumn } from "../engine/metadata";
import { referencedGateIds, type StoredHierarchy } from "../engine/hierarchies";
import type { Gate } from "../engine/models";
import { DEFAULT_DENSITY_COLOR_POWER, normalizeDensityColorPower } from "../engine/pseudocolor";
import { DEFAULT_GATING_FONT_SIZES } from "../plots/GatingPlot";
import { DEFAULT_GATE_LABEL_BACKGROUND, DEFAULT_GATE_LINE_WIDTH, restoredColouredGates, restoredGateLabelBackground, restoredGateLineWidth } from "../plots/gateInk";
import { restoredMatrixNumbers, withDerivedActiveProfile, type MatrixNumbers } from "../ui/compensationLibrary";
import type { DivisionProfile } from "../ui/DivisionTab";
import { newFigureLayoutWorkspace } from "../ui/figureStyle";
import { restoredSidePaneWidth } from "../ui/sidePaneWidth";
import { hostedMetadataWithSaved } from "../hostedRestore";
import type { Action } from "../store";
import type { MiflowcytAuthorInput } from "../reports/miflowcytReport";
import type { TailoringReasons } from "../reports/tailoringReport";
import type { SavedGatingState } from "../gatingStates";
import { fileGateTransforms, recordLegacyCytofTransforms, withCopiedPopulationMetadata, type TailoredForTransform } from "../gating/cytofGateTransforms";
import { DEFAULT_MARKER_PALETTE, type PaletteName } from "../engine/palettes";
import { DEFAULT_MARKER_COLOR_POWER } from "../engine/markerColour";
import type { ColourByKind } from "../workspaceViewState";
import { ONE_GATING_PLOT, type GatingPlots } from "../ui/gatingPlotViews";
import type { ChorusImportRecord } from "../engine/chorusStatistics";
import type { FlowJoReference } from "../engine/flowjoCountCheck";

/** The main plot's point opacity and mark radius (px) for a new workspace (David, 2026-10-23). */
export const DEFAULT_POINT_ALPHA = 0.75;
export const DEFAULT_POINT_SIZE = 1;

export interface WorkspaceSession {
  // Which workspace this is and where it is kept.
  workspaceId: string;
  wsHandle: FileSystemFileHandle | null;
  driveTarget: DriveTarget | null;
  wsName: string;
  wsStorage: WorkspaceStorage;
  // Display settings.
  instrumentMode: "auto" | "flow" | "cytof";
  mode: DisplayMode;
  maxEvents: number;
  contourThreshold: number;
  contourLevels: number;
  densityColorPower: number;
  branchGatesOnly: boolean;
  showUnownedGates: boolean;
  colouredGates: boolean;
  gateLineWidth: number;
  gateLabelBackground: number;
  matrixNumbers: MatrixNumbers | null;
  pointAlpha: number;
  pointSize: number;
  gatingFontSizes: GatingFontSizes;
  xIdx: number;
  yIdx: number;
  xRange: [number, number] | null;
  yRange: [number, number] | null;
  lockScalesBetweenFiles: boolean;
  // Pane widths: set only when the workspace saved a usable width, so they may be absent.
  leftWidth?: number;
  sideWidth?: number;
  autoSizePopulations?: boolean;
  // Layout, figure style and Illustration presets.
  illustrationPresets: IllustrationPreset[];
  layoutWorkspace: LayoutWorkspace;
  figureStyle: FigureStyle;
  // Metadata and division profiles.
  metadata: Record<string, Record<string, string>>;
  metadataColumns: MetadataColumn[];
  populationMetadata: Record<string, Record<string, string>>;
  populationMetaColumns: MetadataColumn[];
  divisionProfiles: Record<string, DivisionProfile>;
  // Gating states, tailoring, titration, reporting and compensation.
  gatingStates: SavedGatingState[];
  tailoringReasons: TailoringReasons;
  titrationRecord: unknown;
  miflowcytAuthor: MiflowcytAuthorInput;
  minEvents: number | null;
  workspaceCompensation: WorkspaceCompensationState;
  /**
   * What the open did to legacy CyTOF gates that its files read at different cofactors, as the
   * sentence the side pane shows (gating/cytofGateTransforms.ts); null when it gave no file a copy.
   */
  transformCopiesNote: string | null;
  // The view (workspaceViewState.ts): every workspace starts from WORKSPACE_VIEW_DEFAULTS, and an
  // opened one's saved view is put back over them, so nothing of the previous workspace's view
  // stays showing, or is saved into another workspace, when a part is absent from the file.
  activeTab: string;
  poolSelection: boolean;
  /** The files left unchecked; none, every file checked. */
  excludedSampleIds: Set<string>;
  overlayBy: ColourByKind;
  overlayChannelKey: string | null;
  overlayColDataColumn: string | null;
  overlayPalette: PaletteName;
  overlayMarkerPalette: PaletteName;
  markerColorPower: number;
  controlFileId: string | null;
  controlAlpha: number;
  sizeByKey: string | null;
  sizeByClass: string;
  gatingPlots: GatingPlots;
  gatingPlotSide: number | null;
  histogramView: boolean;
  // Records of what was imported into this workspace, not saved: they describe its own files and
  // tree, so another workspace starts without them.
  /** The FACSChorus experiment (.cef) an export writes the tree into; asked for when null. */
  chorusSource: { name: string; bytes: Uint8Array } | null;
  /** The FACSChorus import, for the comparison with its statistics. */
  chorusImport: ChorusImportRecord | null;
  /** The counts the last FlowJo import recorded, for the check against them. */
  flowJoReferences: readonly FlowJoReference[];
}

/** The control's opacity before one is chosen (loadPlots: underlay_alpha). */
export const DEFAULT_CONTROL_ALPHA = 0.3;

/** The view and import records every workspace starts from: New Workspace, and every open before its saved view is put back. */
export const WORKSPACE_VIEW_DEFAULTS = {
  activeTab: "gating",
  poolSelection: false,
  overlayBy: "none",
  overlayChannelKey: null,
  overlayColDataColumn: null,
  overlayPalette: "default",
  overlayMarkerPalette: DEFAULT_MARKER_PALETTE,
  markerColorPower: DEFAULT_MARKER_COLOR_POWER,
  controlFileId: null,
  controlAlpha: DEFAULT_CONTROL_ALPHA,
  sizeByKey: null,
  sizeByClass: "all",
  gatingPlots: ONE_GATING_PLOT,
  gatingPlotSide: null,
  histogramView: false,
  chorusSource: null,
  chorusImport: null,
  flowJoReferences: [],
} as const satisfies Partial<WorkspaceSession>;

/** WORKSPACE_VIEW_DEFAULTS with a set of its own for the unchecked files. */
function viewDefaults(): typeof WORKSPACE_VIEW_DEFAULTS & Pick<WorkspaceSession, "excludedSampleIds"> {
  return { ...WORKSPACE_VIEW_DEFAULTS, excludedSampleIds: new Set<string>() };
}

/**
 * The fields New Workspace leaves as they were. It has never reset these (contour levels, the
 * branch-gates and unowned-gates toggles, the pane widths and the auto-fit of the right pane);
 * opening a workspace sets them. Kept as it was by the move; whether New Workspace should reset
 * them is a separate decision.
 */
export type KeptOnNewWorkspace =
  | "contourLevels"
  | "branchGatesOnly"
  | "showUnownedGates"
  | "leftWidth"
  | "sideWidth"
  | "autoSizePopulations";

export type EmptySession = Omit<WorkspaceSession, KeptOnNewWorkspace>;

/** The session New Workspace starts: the values `startNewWorkspace` set before the move. */
export function emptySession({ workspaceId }: { workspaceId: string }): EmptySession {
  return {
    workspaceId,
    minEvents: null,
    gatingStates: [],
    tailoringReasons: {},
    workspaceCompensation: newEmptyWorkspaceCompensationState(),
    matrixNumbers: null,
    wsHandle: null,
    driveTarget: null,
    wsName: "",
    wsStorage: "reference",

    xIdx: 0,
    yIdx: 1,
    xRange: null,
    yRange: null,
    mode: "pseudocolor",
    maxEvents: 50000,
    contourThreshold: 5,
    pointAlpha: DEFAULT_POINT_ALPHA,
    pointSize: DEFAULT_POINT_SIZE,
    densityColorPower: DEFAULT_DENSITY_COLOR_POWER,
    gatingFontSizes: { ...DEFAULT_GATING_FONT_SIZES },

    instrumentMode: "auto",
    lockScalesBetweenFiles: false,
    colouredGates: false,
    gateLineWidth: DEFAULT_GATE_LINE_WIDTH,
    gateLabelBackground: DEFAULT_GATE_LABEL_BACKGROUND,

    illustrationPresets: [],
    layoutWorkspace: newFigureLayoutWorkspace(),
    figureStyle: { ...DEFAULT_FIGURE_STYLE },
    metadata: {},
    metadataColumns: [],
    populationMetadata: {},
    populationMetaColumns: [],
    divisionProfiles: {},
    miflowcytAuthor: {},
    titrationRecord: undefined,
    transformCopiesNote: null,
    ...viewDefaults(),
  };
}

/** A setter for each field of the session, as App's `useState` setters are. */
export type WorkspaceSessionSetters = {
  [K in keyof WorkspaceSession]-?: (value: Required<WorkspaceSession>[K]) => void;
};

/**
 * Sets each field the session holds through its setter, in the order of `setters`' keys. A field
 * absent from the record (`key in session` false) is left as it is; a field present with the value
 * `undefined` is set to `undefined`.
 */
export function applySessionWith(setters: WorkspaceSessionSetters, session: Partial<WorkspaceSession>): void {
  for (const key of Object.keys(setters) as (keyof WorkspaceSession)[]) {
    if (!(key in session)) continue;
    (setters[key] as (value: unknown) => void)(session[key]);
  }
}

/** Point-mark settings restored from a workspace, clamped to the ranges the UI offers. */
export function restoredPointAlpha(value: unknown): number {
  const v = typeof value === "number" ? value : Number(value);
  return Number.isFinite(v) ? Math.max(0.05, Math.min(1, v)) : DEFAULT_POINT_ALPHA;
}
export function restoredPointSize(value: unknown): number {
  const v = typeof value === "number" ? value : Number(value);
  return Number.isFinite(v) ? Math.max(0.5, Math.min(2, v)) : DEFAULT_POINT_SIZE;
}

/**
 * A parked hierarchy as the store wants it, from a workspace file.
 *
 * Hierarchies own their gates. A workspace written before they did has none of its own and its
 * populations reference the shared table, so the gates it actually uses are lifted out of that
 * table -- giving the old file the same meaning it had, under the new arrangement.
 */
export function restoreStoredHierarchy(
  stored: WorkspaceStoredHierarchy,
  sharedGates: Record<string, Gate>,
): StoredHierarchy {
  if (stored.gates) {
    return {
      ...stored,
      gates: stored.gates,
      gate_order: stored.gate_order ?? Object.keys(stored.gates),
      selected_pop_ids: [],
    } as StoredHierarchy;
  }
  const used = referencedGateIds(stored.populations);
  const gates: Record<string, Gate> = {};
  for (const id of used) if (sharedGates[id]) gates[id] = sharedGates[id];
  return {
    ...stored,
    gates,
    gate_order: Object.keys(gates),
    selected_pop_ids: [],
  } as StoredHierarchy;
}

/** A workspace as read: version 2 or version 3. */
export type OpenedWorkspace = WorkspaceFile | WorkspaceFileV3;

/** The store action that loads a workspace's gating. */
export type LoadWorkspaceAction = Extract<Action, { type: "loadWorkspace" }>;

/** What `sessionFromWorkspace` reads of a loaded sample: after the open's sample changes are made. */
export type SessionSample = Pick<Sample, "instrumentMode" | "instrument" | "index" | "transformSpec" | "arcsinhCofactor" | "defaultChannelIndices" | "displayCoordinateBindingKey">;

/** A loaded file, in the workspace's sample order. */
export interface SessionEntry {
  readonly id: string;
  readonly name: string;
  readonly sample: SessionSample;
}

/**
 * The fields the two paths read beside the workspace: a workspace file sets them in its commit from
 * the saved JSON; the hosted restore sets them before it, from the SCE's JSON, also when the
 * restore is refused. `sessionFromWorkspace` leaves them to the caller.
 */
export type ReadBesideWorkspace = "titrationRecord" | "miflowcytAuthor" | "minEvents" | "gatingStates" | "tailoringReasons";

/** Where the workspace came from, and what that path prepared before its commit. */
export type SessionSource =
  | {
    readonly kind: "file";
    /** Per-file metadata gathered from the saved samples while they were matched to loaded files. */
    readonly metadata: Record<string, Record<string, string>>;
    /** Division profiles as the open restated them on the loaded files. */
    readonly divisionProfiles: Record<string, DivisionProfile>;
    readonly fileHierarchies: Record<string, string>;
    readonly fileGroups: Record<string, string>;
    /** A saved channel key as GateLab names that channel now (workspaceChannelKeys.ts). */
    readonly currentKey: (key: string) => string;
  }
  | {
    readonly kind: "hosted";
    /** The SCE's colData as the object holds it now, by entry id, and its column names. */
    readonly hostMetadata: Readonly<Record<string, Record<string, string>>>;
    readonly hostColumns: readonly string[];
  };

export interface SessionFromWorkspaceOptions {
  readonly activeIdx: number;
  /** Which workspace this becomes and where it is kept: these differ between the paths by design. */
  readonly identity: Pick<WorkspaceSession, "workspaceId" | "wsHandle" | "driveTarget" | "wsName" | "wsStorage">;
  readonly from: SessionSource;
}

/**
 * The session and the gating load an opened workspace gives, on its loaded files (`entries`, in the
 * workspace's sample order, with the open's changes to the samples already made: the instrument
 * mode, the channel indices and the division bindings are read from them).
 *
 * The workspace is a validated one (validateWorkspace, validateWorkspaceV3, or a hosted translation
 * that validates), so its display settings are present.
 */
export function sessionFromWorkspace(
  ws: OpenedWorkspace,
  entries: readonly SessionEntry[],
  { activeIdx, identity, from }: SessionFromWorkspaceOptions,
): { session: Omit<WorkspaceSession, ReadBesideWorkspace>; load: LoadWorkspaceAction; transformCopies: TailoredForTransform[] } {
  const active = entries[activeIdx].sample;
  const currentKey = from.kind === "file" ? from.currentKey : (key: string) => key;
  // workspace.samples are the object's samples in its order (readHostedWorkspace pairs them), so
  // the per-sample records go to the entry at the same place.
  const savedSamples = ws.samples.length === entries.length ? ws.samples : [];

  let metadata: Record<string, Record<string, string>>;
  let metadataColumns: MetadataColumn[];
  let divisionProfiles: Record<string, DivisionProfile>;
  let fileHierarchies: Record<string, string>;
  let fileGroups: Record<string, string>;
  if (from.kind === "file") {
    metadata = from.metadata;
    metadataColumns = ws.metadataColumns ?? [];
    divisionProfiles = from.divisionProfiles;
    fileHierarchies = from.fileHierarchies;
    fileGroups = from.fileGroups;
  } else {
    // Division profiles are the app's own; the object holds only calls written from them.
    divisionProfiles = Object.fromEntries(savedSamples.flatMap((wss, index) => {
      if (!wss.division) return [];
      const sample = entries[index].sample;
      const coordinateBindingKey = wss.division.coordinateBindingKey ??
        (sample.index(wss.division.channelKey) === undefined
          ? `unavailable:${wss.division.channelKey}`
          : sample.displayCoordinateBindingKey(wss.division.channelKey));
      return [[entries[index].id, { ...wss.division, coordinateBindingKey }]];
    }));
    // The object's colData columns as the object holds them now; the columns typed in the
    // Metadata tab and never written to colData, from the workspace.
    const restoredMetadata = hostedMetadataWithSaved({
      entryIds: entries.map(({ id }) => id),
      entryNames: entries.map(({ name }) => name),
      hostMetadata: from.hostMetadata,
      hostColumns: from.hostColumns,
      savedMetadata: ws.samples.length === entries.length ? ws.samples.map(({ metadata: fields }) => fields) : [],
      savedColumns: ws.metadataColumns,
    });
    metadata = restoredMetadata.metadata;
    metadataColumns = restoredMetadata.columns;
    // The SCE's sample order is the workspace's; a count mismatch means the samples
    // changed under the workspace, and no assignment is safer than a shifted one.
    fileHierarchies = ws.samples.length === entries.length
      ? Object.fromEntries(ws.samples.flatMap((wss, i) => (wss.hierarchyId ? [[entries[i].id, wss.hierarchyId]] : [])))
      : {};
    fileGroups = ws.samples.length === entries.length
      ? Object.fromEntries(ws.samples.flatMap((wss, i) => (wss.groupId ? [[entries[i].id, wss.groupId]] : [])))
      : {};
  }

  const [dx, dy] = active.defaultChannelIndices();
  const session: Omit<WorkspaceSession, ReadBesideWorkspace> = {
    workspaceCompensation: ws.version === WORKSPACE_VERSION_3
      ? withDerivedActiveProfile(ws.compensation, ws.samples.map(({ assay }) => assay.compensatedLayer?.profileId ?? null))
      : newEmptyWorkspaceCompensationState(),
    metadata,
    metadataColumns,
    populationMetadata: ws.populationMetadata ?? {},
    transformCopiesNote: null,
    populationMetaColumns: ws.populationMetaColumns ?? [],
    illustrationPresets: ws.illustrationPresets ?? [],
    // The Layout's sheets; on the hosted path its sample ids are the SCE's, as the Plotting charts'
    // are, and a workspace saved without a Layout keeps the new sheet the app opened with.
    layoutWorkspace: from.kind === "hosted" && ws.layout === undefined ? newFigureLayoutWorkspace() : normalizeLayoutWorkspace(ws.layout),
    figureStyle: normalizeFigureStyle(ws.figureStyle),
    divisionProfiles,
    lockScalesBetweenFiles: ws.scales.lockBetweenFiles !== false,
    instrumentMode: active.instrumentMode,
    mode: ws.display?.mode ?? "pseudocolor",
    maxEvents: ws.display?.maxEvents ?? 50000,
    contourThreshold: ws.display?.contourThreshold ?? 5,
    contourLevels: ws.display?.contourLevels ?? 10,
    densityColorPower: normalizeDensityColorPower(ws.display?.densityColorPower),
    branchGatesOnly: (ws.display as { branchGatesOnly?: boolean } | undefined)?.branchGatesOnly !== false,
    showUnownedGates: (ws.display as { showUnownedGates?: boolean } | undefined)?.showUnownedGates !== false,
    colouredGates: restoredColouredGates((ws.display as { colouredGates?: unknown } | undefined)?.colouredGates),
    gateLineWidth: restoredGateLineWidth((ws.display as { gateLineWidth?: unknown } | undefined)?.gateLineWidth),
    gateLabelBackground: restoredGateLabelBackground((ws.display as { gateLabelBackground?: unknown } | undefined)?.gateLabelBackground),
    matrixNumbers: restoredMatrixNumbers((ws.display as { matrixNumbers?: unknown } | undefined)?.matrixNumbers),
    pointAlpha: restoredPointAlpha(ws.display?.pointAlpha),
    pointSize: restoredPointSize(ws.display?.pointSize),
    gatingFontSizes: { ...DEFAULT_GATING_FONT_SIZES, ...ws.display?.fontSizes },
    xIdx: active.index(currentKey(ws.display?.xChannel ?? "")) ?? dx,
    yIdx: active.index(currentKey(ws.display?.yChannel ?? "")) ?? dy,
    xRange: null,
    yRange: null,
    // The caller puts the workspace's saved view back over these (App restoreWorkspaceViewState).
    ...viewDefaults(),
    ...identity,
  };
  // The panes as the user left them; a saved right width is theirs, so the auto-fit stands down.
  const panes = ws.display?.paneWidths;
  if (panes?.left && Number.isFinite(panes.left)) session.leftWidth = Math.max(200, Math.min(900, panes.left));
  if (panes?.right && Number.isFinite(panes.right)) { session.sideWidth = restoredSidePaneWidth(panes.right); session.autoSizePopulations = false; }

  const saved: LoadWorkspaceAction = {
    type: "loadWorkspace",
    gates: ws.gating.gates,
    gate_order: ws.gating.gate_order,
    populations: ws.gating.populations,
    root_population_id: ws.gating.root_population_id,
    active_population_id: ws.gating.active_population_id,
    selected_gate_id: ws.gating.selected_gate_id,
    // The whole workspace file, parked hierarchies included; restoring only the active tree
    // would drop them (on every reload in GateLabR, for an SCE).
    hierarchies: ws.gating.hierarchies,
    active_hierarchy_id: ws.gating.active_hierarchy_id,
    stored_hierarchies: ws.gating.stored_hierarchies?.map(
      (h) => restoreStoredHierarchy(h, ws.gating.gates)),
    // A workspace saved with per-file hierarchies off meant every file on the first tree.
    file_hierarchies: ws.gating.perFileHierarchies === true ? fileHierarchies : {},
    groups: ws.gating.groups ?? [],
    file_groups: fileGroups,
  };
  // Every legacy CyTOF gate records the transform its files read it in, each file at another
  // cofactor on a copy of its own, so no count changes (gating/cytofGateTransforms.ts). The samples'
  // cofactors are restored before this point on both paths (restoreWorkspaceTransforms).
  const migrated = recordLegacyCytofTransforms(saved, entries.map(({ id, name, sample }) => fileGateTransforms(id, name, sample)));
  session.populationMetadata = withCopiedPopulationMetadata(session.populationMetadata, migrated.tailored);
  session.transformCopiesNote = migrated.note;
  // The copies' tailoring reasons go beside the workspace's own (withTransformCopyReasons), where
  // the caller reads tailoringReasons.
  return { session, load: migrated.load, transformCopies: migrated.tailored };
}

/**
 * The session fields that do not mark the workspace changed, each with the reason (pattern 7 of
 * "GateLab architecture changes against recurring defects"). Every other field is a saved setting:
 * a change to it marks the workspace changed (App's dirty effect follows `savedSettingsDeps`), so a
 * field added to WorkspaceSession marks it unless it is listed here.
 */
export const SESSION_FIELDS_NOT_MARKING_CHANGED = {
  workspaceId: "which workspace this is: set on open, New Workspace and Save As, never an edit",
  wsHandle: "where the workspace is kept: set on open and save",
  driveTarget: "where the workspace is kept: set on open and save",
  wsName: "where the workspace is kept: set on open and save",
  wsStorage: "where the workspace is kept: set on open and save",
  xRange: "the plot's zoom, not saved",
  yRange: "the plot's zoom, not saved",
  autoSizePopulations: "whether the right pane fits its contents, not saved",
  leftWidth: "a pane width: window layout, saved but not an edit of the analysis",
  sideWidth: "a pane width: window layout, changed by the right pane's auto-fit; saved but not an edit of the analysis",
  transformCopiesNote: "the note the open shows about the transform copies it made: not saved, and hiding it is not an edit",
  matrixNumbers: "the Compensation list's M-numbers, assigned by the app when a matrix is first listed; the matrices themselves are workspaceCompensation",
  // The view is saved but has not marked the workspace changed (workspaceKeys.ts calls it display
  // only); whether it should is David's question 5 of the 2026-12-20 bug hunt, still open.
  activeTab: "the view: saved, does not mark the workspace changed (an open question)",
  poolSelection: "the view: saved, does not mark the workspace changed (an open question)",
  excludedSampleIds: "the view: saved, does not mark the workspace changed (an open question)",
  overlayBy: "the view: saved, does not mark the workspace changed (an open question)",
  overlayChannelKey: "the view: saved, does not mark the workspace changed (an open question)",
  overlayColDataColumn: "the view: saved, does not mark the workspace changed (an open question)",
  overlayPalette: "the view: saved, does not mark the workspace changed (an open question)",
  overlayMarkerPalette: "the view: saved, does not mark the workspace changed (an open question)",
  markerColorPower: "the view: saved, does not mark the workspace changed (an open question)",
  controlFileId: "the view: saved, does not mark the workspace changed (an open question)",
  controlAlpha: "the view: saved, does not mark the workspace changed (an open question)",
  sizeByKey: "the view: saved, does not mark the workspace changed (an open question)",
  sizeByClass: "the view: saved, does not mark the workspace changed (an open question)",
  gatingPlots: "the view: saved, does not mark the workspace changed (an open question)",
  gatingPlotSide: "the view: saved, does not mark the workspace changed (an open question)",
  histogramView: "the view: saved, does not mark the workspace changed (an open question)",
  chorusSource: "an import record, not saved",
  chorusImport: "an import record, not saved",
  flowJoReferences: "an import record, not saved",
} as const satisfies { readonly [K in keyof WorkspaceSession]?: string };

/** The saved settings: the session fields whose change marks the workspace changed. */
export type SavedSettingKey = Exclude<keyof WorkspaceSession, keyof typeof SESSION_FIELDS_NOT_MARKING_CHANGED>;
export type SavedSettings = { readonly [K in SavedSettingKey]-?: WorkspaceSession[K] };

/**
 * The values of the saved settings, in a fixed order (by name), for the dependency list of App's
 * dirty effect: an element changes (by `Object.is`) whenever a setting is set to a new value.
 */
export function savedSettingsDeps(settings: SavedSettings): unknown[] {
  return (Object.keys(settings) as SavedSettingKey[]).sort().map((key) => settings[key]);
}
