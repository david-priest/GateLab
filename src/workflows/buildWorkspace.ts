// buildWorkspace.ts — the workspace file the app saves, built from what the app holds when the
// save is asked for (App.tsx split, PR 6; plan "GateLab — splitting App.tsx, plan (2026-12-15)",
// section 2). Moved from App.tsx's buildWorkspaceFile without a change in what it writes or
// throws. App gathers the input record from the current render's values and refs at each call,
// so the function reads what it read in place.
//
// The input is grouped as the plan proposes ({ session, live, entries, core, compensation, hosted }).
// `session` is the `WorkspaceSession` the open gives (workflows/workspaceSession.ts), so what the
// save writes and what the open reads are one type; `live` holds what the save reads beside it.

import pkg from "../../package.json";
import type { CompanionPlotView } from "../plots/companionPlotPayload";
import { workspaceTrees } from "../plots/tailoredGates";
import { isDefaultFigureStyle } from "../engine/figureStyle";
import { SAMPLE_ID_FIELD } from "../engine/metadata";
import type { PaletteName } from "../engine/palettes";
import type { Sample } from "../engine/sample";
import type { IllustrationConfig, WorkspaceFile, WorkspacePlottingCharts } from "../engine/workspace";
import { SAMPLE_ASSAY_BINDING_SCHEMA, type SampleAssayBinding } from "../engine/workspaceCompensation";
import { registeredWorkspaceKeys } from "../engine/workspaceKeys";
import { WORKSPACE_VERSION_3, type WorkspaceFileV3 } from "../engine/workspaceV3";
import { GATING_STATES_FIELD } from "../gatingStates";
import { isEmptyMiflowcytAuthor, MIFLOWCYT_AUTHOR_FIELD } from "../reports/miflowcytAuthor";
import { MIN_EVENTS_FIELD } from "../reports/populationChecks";
import { savedTailoringReasons, TAILORING_REASONS_FIELD } from "../reports/tailoringReport";
import type { CoreState } from "../store";
import type { GatingPlots } from "../ui/gatingPlotViews";
import type { StrategyConfig } from "../ui/StrategyTab";
import type { GlobalScales } from "../ui/useContextualGlobalScales";
import { VIEW_STATE_FIELD, type ColourByKind, type WorkspaceViewState } from "../workspaceViewState";
import type { WorkspaceSession } from "./workspaceSession";
import { workspaceGatingRecord, workspaceSampleRecord, type WorkspaceSampleSource } from "../workspaceRecords";

/**
 * How the app was being looked at: the tab, the files selected and pooled, the colouring, the
 * control beneath the plot, the size-by channel and the Gating tab's plots. Saved as the
 * workspace's view state (workspaceViewState.ts).
 */
export interface BuildWorkspaceView {
  activeTab: string;
  poolSelection: boolean;
  excludedSampleIds: ReadonlySet<string>;
  overlayBy: ColourByKind;
  overlayColDataColumn: string | null;
  overlayChannelKey: string | null;
  overlayPalette: PaletteName;
  overlayMarkerPalette: PaletteName;
  markerColorPower: number;
  controlFileId: string | null;
  controlAlpha: number;
  sizeByKey: string | null;
  sizeByClass: string;
  gatingPlots: GatingPlots;
  gatingPlotSide: number | null;
  /** The selected plot's view as it is now; called only when the selected plot is written. */
  currentPlotView(): CompanionPlotView;
}

/**
 * The session fields the save does not write, each with the reason. Every other field of
 * `WorkspaceSession` is written, and comes back through `sessionFromWorkspace` or the readers beside
 * it (buildWorkspace.test.ts, the round trip); a field added to `WorkspaceSession` is either written
 * and read back or listed here.
 */
export const SESSION_FIELDS_NOT_WRITTEN = {
  wsHandle: "where the workspace is kept: the open path's identity, not its content",
  driveTarget: "where the workspace is kept: the open path's identity, not its content",
  wsName: "where the workspace is kept: the open path's identity, not its content",
  wsStorage: "how the workspace is kept (portable or by reference): chosen at Save, not a saved field",
  xRange: "the plot's zoom, not saved",
  yRange: "the plot's zoom, not saved",
  autoSizePopulations: "the right pane's auto-fit: the open turns it off when it restores a saved right width",
  transformCopiesNote: "the note the open shows about the transform copies it made: made again by each open",
  instrumentMode: "the viewed file's own mode, saved with each file (workspaceSampleRecord) and read back from it",
  activeTab: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  poolSelection: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  excludedSampleIds: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  overlayBy: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  overlayChannelKey: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  overlayColDataColumn: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  overlayPalette: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  overlayMarkerPalette: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  markerColorPower: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  controlFileId: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  controlAlpha: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  sizeByKey: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  sizeByClass: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  gatingPlots: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  gatingPlotSide: "the view, written beside the session through BuildWorkspaceInput.live.view (workspaceViewState)",
  histogramView: "the viewed plot's histogram switch, saved per file view (currentPlotView), not as a workspace field",
  chorusSource: "a record of what was imported into this workspace, not saved",
  chorusImport: "a record of what was imported into this workspace, not saved",
  flowJoReferences: "a record of what was imported into this workspace, not saved",
} as const satisfies { readonly [K in keyof WorkspaceSession]?: string };

/**
 * What the save reads beside the session: the axis ranges (the active context's and, through the
 * two functions, each file's own), the Illustration and Strategy configurations App keeps in refs,
 * the Plotting tab's settings and the view state.
 */
export interface BuildWorkspaceLive {
  globalScales: GlobalScales;
  /** The ranges kept under a scale context key (ui/useContextualGlobalScales.ts). */
  scalesForContext(contextKey: string): GlobalScales;
  /** App's axisScaleContextKey, passed in because App uses it elsewhere. */
  axisScaleContextKey(
    sampleId: string | null,
    workspaceScaleContextKey: string | null,
    lockedScaleContextKey: string | null,
    lockBetweenFiles: boolean,
  ): string | null;
  illustration: IllustrationConfig | null;
  strategy: StrategyConfig | null;
  /** The Plotting tab's settings (ui/tabState.ts savedPlottingState). */
  savedPlottingState(): Record<string, unknown>;
  /** The Plotting tab's charts (ui/tabState.ts plottingCharts). */
  plottingCharts(): WorkspacePlottingCharts;
  view: BuildWorkspaceView;
}

/** The loaded files, in order, and the one shown. */
export interface BuildWorkspaceEntries {
  samples: readonly WorkspaceSampleSource[];
  /** The active file's sample; null when none is shown. */
  sample: Sample | null;
  activeSampleId: string | null;
}

/** The gating: every tree, the file-to-tree and file-to-group assignments. */
export interface BuildWorkspaceCore {
  state: CoreState;
}

/** What the save reads of compensation beside the session's `workspaceCompensation`. */
export interface BuildWorkspaceCompensation {
  /** Files whose FlowJo matrix is still being installed (App's compensationPendingRef). */
  compensationPending: ReadonlySet<string>;
  /** Bindings set aside while a display assay is drawn, by file id (App's hostedCompensationBindingsRef). */
  hostedCompensationBindings: ReadonlyMap<string, SampleAssayBinding>;
  /**
   * Each hosted file's binding as the user left it before a header assay switch, saved until they
   * edit the gating (App's hostedAsSavedBindingsRef; H-D2). Null or absent when there is none.
   */
  hostedAsSavedBindings?: ReadonlyMap<string, SampleAssayBinding> | null;
}

export interface BuildWorkspaceHosted {
  isSceHost: boolean;
  hostDrawnAssayId: string | null;
}

export interface BuildWorkspaceInput {
  session: WorkspaceSession;
  live: BuildWorkspaceLive;
  entries: BuildWorkspaceEntries;
  core: BuildWorkspaceCore;
  compensation: BuildWorkspaceCompensation;
  hosted: BuildWorkspaceHosted;
}

/**
 * The workspace as Save writes it: version 2, or version 3 when it holds a compensation profile,
 * a profile layer or a binding set aside. Null when no file is loaded. Throws when the workspace
 * cannot be written as it stands: a profile mixed with a file's own embedded matrix, a stale
 * profile layer, or a layer whose profile the workspace does not store.
 */
export function buildWorkspaceFile(input: BuildWorkspaceInput): WorkspaceFile | WorkspaceFileV3 | null {
  const { samples, sample, activeSampleId } = input.entries;
  const { state } = input.core;
  const fileHierarchies = state.file_hierarchies;
  const { compensationPending, hostedCompensationBindings, hostedAsSavedBindings } = input.compensation;
  const { isSceHost, hostDrawnAssayId } = input.hosted;
  const {
    workspaceId, mode, maxEvents, contourThreshold, contourLevels, densityColorPower, branchGatesOnly,
    showUnownedGates, colouredGates, gateLineWidth, gateLabelBackground, matrixNumbers, pointAlpha,
    pointSize, gatingFontSizes, xIdx, yIdx, leftWidth, sideWidth, lockScalesBetweenFiles,
    illustrationPresets, layoutWorkspace, figureStyle, metadata, metadataColumns, populationMetadata,
    populationMetaColumns, divisionProfiles, gatingStates, tailoringReasons, titrationRecord,
    miflowcytAuthor, minEvents, workspaceCompensation,
  } = input.session;
  const { globalScales, scalesForContext, axisScaleContextKey, illustration, strategy, savedPlottingState, plottingCharts } = input.live;
  const {
    activeTab, poolSelection, excludedSampleIds, overlayBy, overlayColDataColumn, overlayChannelKey,
    overlayPalette, overlayMarkerPalette, markerColorPower, controlFileId, controlAlpha, sizeByKey,
    sizeByClass, gatingPlots, gatingPlotSide, currentPlotView,
  } = input.live.view;
  if (samples.length === 0 || !sample) return null;
  const perSampleGlobalScales = Object.fromEntries(samples.map((entry) => {
    const contextKey = axisScaleContextKey(
      entry.id,
      entry.sample.workspaceScaleContextKey,
      entry.sample.lockedScaleContextKey,
      false,
    );
    return [entry.id, contextKey ? scalesForContext(contextKey) : {}];
  }));
  // Every top-level key is registered (engine/workspaceKeys.ts), so the version 3 reader accepts it.
  const legacy: WorkspaceFile = registeredWorkspaceKeys({
    format: "gatelab-workspace",
    version: 2,
    workspaceId,
    savedAt: new Date().toISOString(),
    // The version that wrote the file, so a saved workspace says which GateLab evaluated it.
    // Nothing reads this field back as a fixed string.
    app: `GateLab ${pkg.version}`,
    // The MIFlowCyt items the author typed, when there are any (reports/miflowcytAuthor.ts).
    ...(isEmptyMiflowcytAuthor(miflowcytAuthor) ? {} : { [MIFLOWCYT_AUTHOR_FIELD]: miflowcytAuthor }),
    ...(isSceHost && hostDrawnAssayId ? {
      hostedAssayId: hostDrawnAssayId,
      // The axes as drawn, for R to keep on the object (rowData(sce)$gatelab_transform).
      hostedChannelTransforms: Object.fromEntries(sample.channels.map((channel) => [channel.key, sample.transformSpec(channel.key)])),
    } : {}),
    samples: samples.map((e, i) => workspaceSampleRecord(e, i, {
      metadata: metadata[e.id],
      division: divisionProfiles[e.id],
      hierarchyId: fileHierarchies[e.id],
      groupId: state.file_groups[e.id],
      compensationPending: compensationPending.has(e.id),
    })),
    activeSample: Math.max(0, samples.findIndex((e) => e.id === activeSampleId)),
    gating: workspaceGatingRecord(state),
    scales: {
      globalScales,
      lockBetweenFiles: lockScalesBetweenFiles,
      perSampleGlobalScales,
    },
    display: {
      pointAlpha,
      pointSize,
      xChannel: sample.channels[xIdx].key,
      yChannel: sample.channels[yIdx].key,
      mode,
      maxEvents,
      contourThreshold,
      contourLevels,
      densityColorPower,
      fontSizes: gatingFontSizes,
      branchGatesOnly,
      showUnownedGates,
      // Not in the engine's display type (src/engine is frozen); read back by cast, as above.
      ...({
        colouredGates,
        gateLineWidth,
        gateLabelBackground,
        // The Compensation list's M1, M2, … (compensationLibrary.ts MatrixNumbers).
        ...(matrixNumbers ? { matrixNumbers } : {}),
        ...(titrationRecord === undefined ? {} : { titrationReview: titrationRecord }),
      } as Record<string, unknown>),
      paneWidths: { left: leftWidth, right: sideWidth },
    },
    illustration: illustration ?? undefined,
    illustrationPresets,
    strategy: strategy ?? undefined,
    layout: layoutWorkspace,
    plotting: savedPlottingState(),
    plottingCharts: plottingCharts(),
    // Only when set: a workspace on the defaults stays readable by a GateLab without the field.
    ...(isDefaultFigureStyle(figureStyle) ? {} : { figureStyle }),
    metadataColumns: [{ name: SAMPLE_ID_FIELD }, ...metadataColumns.filter(column => column.name !== SAMPLE_ID_FIELD)],
    populationMetadata,
    populationMetaColumns,
    ...(minEvents === null ? {} : { [MIN_EVENTS_FIELD]: minEvents }),
    // Not in the engine's workspace type (src/engine is frozen); read back by readGatingStates.
    ...(gatingStates.length ? { [GATING_STATES_FIELD]: gatingStates } : {}),
    // Not in the engine's workspace type either; read back by readWorkspaceViewState.
    ...({ [VIEW_STATE_FIELD]: {
      activeTab,
      pooled: poolSelection,
      selectedSampleIds: samples.filter(({ id }) => !excludedSampleIds.has(id)).map(({ id }) => id),
      colourBy: {
        by: overlayBy,
        ...(overlayBy === "coldata" && overlayColDataColumn ? { column: overlayColDataColumn } : {}),
        ...(overlayBy === "channel" && overlayChannelKey ? { channel: overlayChannelKey } : {}),
        palette: overlayPalette,
        markerPalette: overlayMarkerPalette,
        markerPower: markerColorPower,
      },
      control: { sampleId: controlFileId, opacity: controlAlpha },
      sizeBy: { channel: sizeByKey, class: sizeByClass },
      gatingPlots: {
        views: gatingPlots.slots.map((slot, index) => (index === gatingPlots.selected ? currentPlotView() : slot.view)),
        selected: gatingPlots.selected,
        side: gatingPlotSide,
      },
    } satisfies WorkspaceViewState }),
    ...(() => {
      const reasons = savedTailoringReasons(tailoringReasons, workspaceTrees(state));
      return Object.keys(reasons).length ? { [TAILORING_REASONS_FIELD]: reasons } : {};
    })(),
  });
  const needsV3 = workspaceCompensation.lineages.length > 0 || hostedCompensationBindings.size > 0 || (hostedAsSavedBindings?.size ?? 0) > 0 || samples.some(({ sample: candidate }) => {
    const status = candidate.compensatedLayerStatus();
    return status.state !== "missing" && status.metadata.runtimeIdentity === "profile";
  });
  if (!needsV3) return legacy;

  const knownProfiles = new Set(
    workspaceCompensation.lineages.flatMap(({ records }) => records.map(({ profileId }) => profileId)),
  );
  const samplesV3 = legacy.samples.map((legacySample, index) => {
    const runtimeSample = samples[index].sample;
    const status = runtimeSample.compensatedLayerStatus();
    let assay: SampleAssayBinding;
    const asSaved = hostedAsSavedBindings?.get(samples[index].id);
    if (asSaved) {
      // As the user left it before a header assay switch, until they edit the gating.
      assay = asSaved;
    } else if (status.state === "missing") {
      // A binding set aside while a display assay is drawn is saved as it was.
      assay = hostedCompensationBindings.get(samples[index].id) ?? {
        schema: SAMPLE_ASSAY_BINDING_SCHEMA,
        activeLayer: "original",
        compensatedLayer: null,
      };
    } else if (status.metadata.runtimeIdentity !== "profile") {
      // Every file still on its FCS's own matrix is named, so the one message is enough to act on.
      const embedded = samples
        .filter((entry) => {
          const layer = entry.sample.compensatedLayerStatus();
          return layer.state !== "missing" && layer.metadata.runtimeIdentity !== "profile";
        })
        .map((entry) => entry.name);
      throw new Error(
        `This workspace mixes an imported compensation profile with legacy embedded-FCS compensation. Switch the embedded layer to Original before saving: ${embedded.join(", ")} (view each file and set Assay, in the header, to Original).`,
      );
    } else {
      if (status.state !== "ready") {
        throw new Error("A stale compensation profile cannot be saved as an available assay layer.");
      }
      if (!knownProfiles.has(status.metadata.profileId)) {
        throw new Error(`Compensation profile '${status.metadata.profileId}' is not stored in this workspace.`);
      }
      const { runtimeIdentity: _runtimeIdentity, ...persistedBinding } = status.metadata;
      assay = {
        schema: SAMPLE_ASSAY_BINDING_SCHEMA,
        activeLayer: runtimeSample.activeLayer,
        compensatedLayer: persistedBinding,
      };
    }
    const { compensationOn: _legacyCompensationOn, ...common } = legacySample;
    return { ...common, assay };
  });
  const { version: _legacyVersion, samples: _legacySamples, ...common } = legacy;
  return {
    ...common,
    version: WORKSPACE_VERSION_3,
    samples: samplesV3,
    compensation: workspaceCompensation,
  };
}
