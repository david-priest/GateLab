// @vitest-environment jsdom
// buildWorkspaceFile (workflows/buildWorkspace.ts), moved out of App.tsx without a change, on
// synthetic input with every optional field set: what it writes from each input, and the file
// packed as the app packs it and read back through the engine readers the open path calls
// (validateWorkspaceV3 for version 3; migrateWorkspaceToV2 and validateWorkspace for version 2),
// each saved field coming back as written. Then each error it throws. Synthetic files D1 and D2
// (workspaceKeys.fixture.ts), groups treated and control; nothing here is a real experiment.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json";
import { CompensationManager } from "../engine/compensationManager";
import { parseFcs, type FcsFile } from "../engine/fcs";
import { DEFAULT_FIGURE_STYLE } from "../engine/figureStyle";
import { Sample } from "../engine/sample";
import {
  migrateWorkspaceToV2,
  packWorkspaceForStorage,
  readWorkspaceEnvelope,
  validateWorkspace,
  type WorkspaceFile,
} from "../engine/workspace";
import { SAMPLE_ASSAY_BINDING_SCHEMA, WORKSPACE_COMPENSATION_SCHEMA, type SampleAssayBinding } from "../engine/workspaceCompensation";
import { WORKSPACE_KEYS } from "../engine/workspaceKeys";
import {
  newEmptyWorkspaceCompensationState,
  packWorkspaceV3,
  packWorkspaceV3Reference,
  validateWorkspaceV3,
  type WorkspaceFileV3,
  type WorkspaceV3SampleRestoreContexts,
} from "../engine/workspaceV3";
import { captureGatingState, GATING_STATES_FIELD, readGatingStates } from "../gatingStates";
import { MIFLOWCYT_AUTHOR_FIELD, readMiflowcytAuthor } from "../reports/miflowcytAuthor";
import { MIN_EVENTS_FIELD, readMinEvents } from "../reports/populationChecks";
import { readTailoringReasons, TAILORING_REASONS_FIELD } from "../reports/tailoringReport";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { newFigureLayoutWorkspace } from "../ui/figureStyle";
import type { GlobalScales } from "../ui/useContextualGlobalScales";
import { readWorkspaceViewState, VIEW_STATE_FIELD } from "../workspaceViewState";
import { workspaceGatingRecord } from "../workspaceRecords";
import { D1_PATH, D2_PATH, fullWorkspaceFcs, fullWorkspaceV3, syntheticFcs } from "../workspaceKeys.fixture";
import { titrationRecordFromWorkspace } from "../compensationControls/titration";
import type { DivisionProfile } from "../ui/DivisionTab";
import { buildWorkspaceFile, SESSION_FIELDS_NOT_WRITTEN, type BuildWorkspaceInput } from "./buildWorkspace";
import { sessionFromWorkspace, WORKSPACE_VIEW_DEFAULTS, type SessionEntry, type WorkspaceSession } from "./workspaceSession";

const NOW = new Date("2026-12-15T09:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const fcsOf = (offset: number): FcsFile => {
  const bytes = syntheticFcs(offset);
  return parseFcs(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
};

/** D1 and D2, as loaded files. */
function entries(d1: FcsFile = fcsOf(0)) {
  return [
    { id: "file-d1", name: "D1.fcs", sample: new Sample(d1) },
    { id: "file-d2", name: "D2.fcs", sample: new Sample(fcsOf(5)) },
  ];
}

/** One gate on the live tree, D1 in group treated and D2 in group control. */
function gatingState(): CoreState {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, {
    type: "addGate", gateType: "rectangle", name: "CD4_positive", xChannel: "CD3", yChannel: "CD4",
    vertices: [[0, 500], [1100, 1100]], createPop: { name: "CD4_positive", parentId: state.active_population_id! },
  });
  state = coreReducer(state, { type: "addGroup", id: "group-treated", name: "treated", fileIds: ["file-d1"] });
  state = coreReducer(state, { type: "addGroup", id: "group-control", name: "control", fileIds: ["file-d2"] });
  return state;
}

/** The fixture's compensation profile, stored as the workspace stores it. */
async function storedProfile() {
  const v3 = await fullWorkspaceV3();
  const profile = v3.compensation.lineages[0].records[0];
  return {
    profile,
    workspaceCompensation: { schema: WORKSPACE_COMPENSATION_SCHEMA, lineages: [{ baselineProfileId: profile.profileId, records: [profile] }] },
  };
}

/** The profile's layer installed on a sample and made active, as Apply leaves it. */
async function installProfileLayer(sample: Sample, profile: Awaited<ReturnType<typeof storedProfile>>["profile"]) {
  const manager = new CompensationManager({ workspaceKey: "synthetic", workerPoolSize: 1 });
  try {
    const { binding } = await manager.prepareExternalApplyBinding(profile, sample);
    sample.installCompensatedLayer({
      metadata: binding,
      columns: binding.channelBindings.filter(({ included }) => included).map(({ pnn, fcsColumnIndex }) => ({
        pnn, fcsColumnIndex, values: Float32Array.from(sample.fcs.columns[fcsColumnIndex], (v) => v * 0.9),
      })),
    }, { activeLayer: "compensated" });
    const { runtimeIdentity: _runtimeIdentity, ...persisted } = binding as typeof binding & { runtimeIdentity?: unknown };
    return persisted;
  } finally {
    manager.dispose();
  }
}

/** Input with every optional field set; no compensation, so the file is version 2. */
function fullInput(): BuildWorkspaceInput {
  const samples = entries();
  const state = gatingState();
  const treeId = state.active_hierarchy_id;
  const gateId = state.gate_order[0];
  const viewD1 = { populationId: state.root_population_id, selectedPopulationIds: [], xKey: "CD3", yKey: "CD4", histogram: false, selectedGateId: gateId, selectedGateIds: [gateId] };
  const viewD2 = { populationId: state.root_population_id, selectedPopulationIds: [], xKey: "FSC-A", yKey: "CD4", histogram: true, selectedGateId: null, selectedGateIds: [] };
  return {
    session: {
      ...WORKSPACE_VIEW_DEFAULTS,
      excludedSampleIds: new Set<string>(),
      histogramView: false,
      workspaceId: "workspace-build",
      wsHandle: null,
      driveTarget: null,
      wsName: "workspace-build.gatelab",
      wsStorage: "reference",
      instrumentMode: "auto",
      mode: "contour",
      maxEvents: 20000,
      contourThreshold: 7,
      contourLevels: 12,
      densityColorPower: 0.6,
      branchGatesOnly: false,
      showUnownedGates: false,
      colouredGates: true,
      gateLineWidth: 2.5,
      gateLabelBackground: 0.4,
      matrixNumbers: { next: 2, byKey: { "profile-b1": 1 }, primary: "profile-b1" },
      pointAlpha: 0.5,
      pointSize: 2,
      gatingFontSizes: { tick: 11, axis: 13, title: 14, gate: 12 },
      xIdx: 1,
      yIdx: 2,
      xRange: [0, 1000],
      yRange: [10, 900],
      leftWidth: 320,
      sideWidth: 410,
      autoSizePopulations: false,
      lockScalesBetweenFiles: true,
      illustrationPresets: [{ id: "preset-1", name: "Preset 1", config: { plotType: "biplot" } } as never],
      layoutWorkspace: newFigureLayoutWorkspace(),
      figureStyle: { ...DEFAULT_FIGURE_STYLE, fontTick: DEFAULT_FIGURE_STYLE.fontTick + 1 },
      metadata: { "file-d1": { condition: "treated", batch: "B1" }, "file-d2": { condition: "control", batch: "B2" } },
      metadataColumns: [{ name: "condition" }, { name: "sample_id" }, { name: "batch" }],
      populationMetadata: { [state.root_population_id!]: { lineage: "All" } },
      populationMetaColumns: [{ name: "lineage" }],
      divisionProfiles: { "file-d1": { channelKey: "CD4", boundaries: [100, 600], n: 2, colName: "CD4 division", coordinateBindingKey: "binding-1" } },
      gatingStates: [captureGatingState(state, ["file-d1", "file-d2"], "Before tailoring", NOW, "state-1")],
      tailoringReasons: { [treeId]: { [gateId]: "Shifted after stimulation", missing: "Not a gate" } },
      titrationRecord: { antibody: "CD4", chosen: "1:200" },
      miflowcytAuthor: { purpose: "Compare D1 and D2" },
      minEvents: 3,
      workspaceCompensation: newEmptyWorkspaceCompensationState(),
      transformCopiesNote: null,
    },
    live: {
      globalScales: { CD3: [0, 900] },
      scalesForContext: (key): GlobalScales => (key.includes("file-d1") ? { CD3: [1, 800] } : { CD4: [2, 700] }),
      axisScaleContextKey: (sampleId, workspaceKey) => (sampleId && workspaceKey ? JSON.stringify(["sample", sampleId, workspaceKey]) : null),
      illustration: { plotType: "biplot", popIds: ["p1"] } as never,
      strategy: { mode: "single", popId: "p1" } as never,
      savedPlottingState: () => ({ "prop.chartType": "bar" }),
      plottingCharts: () => ({ activeId: "chart-1", charts: [{ id: "chart-1", name: "Chart 1", plotting: { "prop.chartType": "bar" } }] }),
      view: {
        activeTab: "statistics",
        poolSelection: true,
        excludedSampleIds: new Set(["file-d2"]),
        overlayBy: "coldata",
        overlayColDataColumn: "condition",
        overlayChannelKey: "CD3",
        overlayPalette: "default",
        overlayMarkerPalette: "viridis" as never,
        markerColorPower: 0.8,
        controlFileId: "file-d2",
        controlAlpha: 0.4,
        sizeByKey: "CD3",
        sizeByClass: "1",
        gatingPlots: { slots: [{ id: 1, instance: 1, view: { ...viewD1, xKey: "stale" } }, { id: 2, instance: 2, view: viewD2 }], selected: 0, nextId: 3 },
        gatingPlotSide: 360,
        currentPlotView: () => viewD1,
      },
    },
    entries: { samples, sample: samples[0].sample, activeSampleId: "file-d2" },
    core: { state },
    compensation: {
      compensationPending: new Set(["file-d2"]),
      hostedCompensationBindings: new Map(),
    },
    hosted: { isSceHost: true, hostDrawnAssayId: "counts" },
  };
}

/** What the open path gives the version 3 reader: each declared file's channels and instrument, from the file loaded. */
function openContexts(ws: WorkspaceFileV3): WorkspaceV3SampleRestoreContexts {
  const loaded: Record<string, Sample> = { [D1_PATH]: new Sample(fcsOf(0)), [D2_PATH]: new Sample(fcsOf(5)) };
  return Object.fromEntries(ws.samples.map((wss) => [wss.dataPath, { sampleChannels: loaded[wss.dataPath].channels, instrumentKind: loaded[wss.dataPath].instrument }]));
}

/** The workspace JSON as a saved file holds it. */
const asSaved = (value: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

/** Every key of `saved` is in `back` with the same value; the version and the features stamp are the packer's. */
function expectEverySavedField(saved: Record<string, unknown>, back: Record<string, unknown>): void {
  const keys = Object.keys(saved).filter((key) => key !== "requiredFeatures");
  expect(keys.filter((key) => !Object.prototype.hasOwnProperty.call(back, key)), "keys the reader dropped").toEqual([]);
  for (const key of keys) {
    if (key === "version") continue;
    expect(back[key], key).toEqual(saved[key]);
  }
}

describe("buildWorkspaceFile writes what the app holds", () => {
  it("returns null when no file is loaded, or none is shown", () => {
    const input = fullInput();
    expect(buildWorkspaceFile({ ...input, entries: { ...input.entries, samples: [] } })).toBeNull();
    expect(buildWorkspaceFile({ ...input, entries: { ...input.entries, sample: null } })).toBeNull();
  });

  it("writes each input into its field, version 2 without compensation", () => {
    const input = fullInput();
    const ws = buildWorkspaceFile(input) as WorkspaceFile & Record<string, unknown>;
    const { session, live, entries: { samples }, core: { state } } = input;
    expect(ws.version).toBe(2);
    expect(ws.format).toBe("gatelab-workspace");
    expect(ws.workspaceId).toBe("workspace-build");
    expect(ws.savedAt).toBe(NOW.toISOString());
    expect(ws.app).toBe(`GateLab ${pkg.version}`);
    expect(ws[MIFLOWCYT_AUTHOR_FIELD]).toEqual(session.miflowcytAuthor);
    expect(ws.hostedAssayId).toBe("counts");
    expect(Object.keys(ws.hostedChannelTransforms!)).toEqual(samples[0].sample.channels.map(({ key }) => key));
    // D2 is to be compensated: its FlowJo matrix is still being installed (compensationPending).
    expect(ws.samples.map((s) => [s.sampleId, s.fileName, s.dataPath, s.hierarchyId, s.groupId, s.compensationOn, s.metadata])).toEqual([
      ["file-d1", "D1.fcs", D1_PATH, state.file_hierarchies["file-d1"], "group-treated", false, { condition: "treated", batch: "B1", sample_id: "D1.fcs" }],
      ["file-d2", "D2.fcs", D2_PATH, state.file_hierarchies["file-d2"], "group-control", true, { condition: "control", batch: "B2", sample_id: "D2.fcs" }],
    ]);
    expect(ws.samples[0].division).toEqual(session.divisionProfiles["file-d1"]);
    expect(ws.samples[1].division).toBeUndefined();
    // The active file is found by id; the shown sample supplies the axes.
    expect(ws.activeSample).toBe(1);
    expect(ws.gating).toEqual(workspaceGatingRecord(state));
    expect(ws.scales).toEqual({
      globalScales: { CD3: [0, 900] },
      lockBetweenFiles: true,
      perSampleGlobalScales: { "file-d1": { CD3: [1, 800] }, "file-d2": { CD4: [2, 700] } },
    });
    expect(ws.display).toEqual({
      pointAlpha: 0.5, pointSize: 2,
      xChannel: samples[0].sample.channels[1].key, yChannel: samples[0].sample.channels[2].key,
      mode: "contour", maxEvents: 20000, contourThreshold: 7, contourLevels: 12, densityColorPower: 0.6,
      fontSizes: session.gatingFontSizes, branchGatesOnly: false, showUnownedGates: false,
      colouredGates: true, gateLineWidth: 2.5, gateLabelBackground: 0.4,
      matrixNumbers: session.matrixNumbers, titrationReview: session.titrationRecord,
      paneWidths: { left: 320, right: 410 },
    });
    expect(ws.illustration).toBe(live.illustration);
    expect(ws.illustrationPresets).toBe(session.illustrationPresets);
    expect(ws.strategy).toBe(live.strategy);
    expect(ws.layout).toBe(session.layoutWorkspace);
    expect(ws.plotting).toEqual({ "prop.chartType": "bar" });
    expect(ws.plottingCharts).toEqual(live.plottingCharts());
    expect(ws.figureStyle).toEqual(session.figureStyle);
    // The sample id column is put first.
    expect(ws.metadataColumns).toEqual([{ name: "sample_id" }, { name: "condition" }, { name: "batch" }]);
    expect(ws.populationMetadata).toBe(session.populationMetadata);
    expect(ws.populationMetaColumns).toBe(session.populationMetaColumns);
    expect(ws[MIN_EVENTS_FIELD]).toBe(3);
    expect(ws[GATING_STATES_FIELD]).toBe(session.gatingStates);
    expect(ws[VIEW_STATE_FIELD]).toEqual({
      activeTab: "statistics",
      pooled: true,
      selectedSampleIds: ["file-d1"],
      colourBy: { by: "coldata", column: "condition", palette: "default", markerPalette: "viridis", markerPower: 0.8 },
      control: { sampleId: "file-d2", opacity: 0.4 },
      sizeBy: { channel: "CD3", class: "1" },
      gatingPlots: { views: [live.view.currentPlotView(), live.view.gatingPlots.slots[1].view], selected: 0, side: 360 },
    });
    // A reason for a gate no tree holds is not saved.
    expect(ws[TAILORING_REASONS_FIELD]).toEqual({ [state.active_hierarchy_id]: { [state.gate_order[0]]: "Shifted after stimulation" } });
    // Every key written is registered (engine/workspaceKeys.ts).
    expect(Object.keys(ws).filter((key) => !(key in WORKSPACE_KEYS))).toEqual([]);
  });

  it("leaves out the optional fields that are unset", () => {
    const input = fullInput();
    const ws = buildWorkspaceFile({
      ...input,
      session: {
        ...input.session,
        miflowcytAuthor: {}, matrixNumbers: null, titrationRecord: undefined, figureStyle: { ...DEFAULT_FIGURE_STYLE },
        minEvents: null, gatingStates: [], tailoringReasons: {},
      },
      live: { ...input.live, illustration: null, strategy: null, view: { ...input.live.view, overlayBy: "channel" } },
      hosted: { isSceHost: false, hostDrawnAssayId: "counts" },
    }) as WorkspaceFile & Record<string, unknown>;
    for (const key of [MIFLOWCYT_AUTHOR_FIELD, "hostedAssayId", "hostedChannelTransforms", "figureStyle", MIN_EVENTS_FIELD, GATING_STATES_FIELD, TAILORING_REASONS_FIELD]) {
      expect(ws, key).not.toHaveProperty(key);
    }
    expect(ws.illustration).toBeUndefined();
    expect(ws.strategy).toBeUndefined();
    expect(ws.display).not.toHaveProperty("matrixNumbers");
    expect(ws.display).not.toHaveProperty("titrationReview");
    expect((ws[VIEW_STATE_FIELD] as { colourBy: unknown }).colourBy).toEqual({ by: "channel", channel: "CD3", palette: "default", markerPalette: "viridis", markerPower: 0.8 });
  });
});

describe("the built workspace reopens through the engine readers with every field", () => {
  it("version 2, packed by reference as Save packs it", () => {
    const input = fullInput();
    const ws = buildWorkspaceFile(input) as WorkspaceFile;
    const saved = asSaved(ws);
    const back = migrateWorkspaceToV2(readWorkspaceEnvelope(packWorkspaceForStorage(ws, {}, "reference")).raw);
    expect(validateWorkspace(back)).toBe(true);
    expectEverySavedField(saved, back as unknown as Record<string, unknown>);
    // The app's own readers of the fields the engine's types do not declare.
    expect(readGatingStates(back)).toEqual(input.session.gatingStates);
    expect(readMiflowcytAuthor(back)).toEqual(input.session.miflowcytAuthor);
    expect(readMinEvents(back)).toBe(3);
    expect(readTailoringReasons(back)).toEqual(saved[TAILORING_REASONS_FIELD]);
    expect(readWorkspaceViewState(back)).toEqual(saved[VIEW_STATE_FIELD]);
  });

  it("version 2, packed as a bundle with D1 and D2", () => {
    const ws = buildWorkspaceFile(fullInput()) as WorkspaceFile;
    const envelope = readWorkspaceEnvelope(packWorkspaceForStorage(ws, fullWorkspaceFcs(), "bundle"));
    expect(Object.keys(envelope.fcsByPath ?? {}).sort()).toEqual([D1_PATH, D2_PATH]);
    const back = migrateWorkspaceToV2(envelope.raw);
    expect(validateWorkspace(back)).toBe(true);
    expectEverySavedField(asSaved(ws), back as unknown as Record<string, unknown>);
  });

  it("version 3: a profile layer on D1 and a binding set aside for D2, by reference and as a bundle", async () => {
    const input = fullInput();
    // The version 2 build of the same input, before any layer is installed.
    const { version: _v2, samples: _s2, ...rest2 } = buildWorkspaceFile(input) as WorkspaceFile & Record<string, unknown>;
    const { profile, workspaceCompensation } = await storedProfile();
    const d1Binding = await installProfileLayer(input.entries.samples[0].sample, profile);
    // D2's binding as it was before a display assay was drawn: kept, and saved as it was.
    const d2Sample = new Sample(fcsOf(5));
    const d2Binding = await installProfileLayer(d2Sample, profile);
    const setAside: SampleAssayBinding = { schema: SAMPLE_ASSAY_BINDING_SCHEMA, activeLayer: "compensated", compensatedLayer: d2Binding as never };
    const ws = buildWorkspaceFile({
      ...input,
      session: { ...input.session, workspaceCompensation },
      compensation: { ...input.compensation, hostedCompensationBindings: new Map([["file-d2", setAside]]) },
    }) as WorkspaceFileV3 & Record<string, unknown>;
    expect(ws.version).toBe(3);
    expect(ws.compensation).toBe(workspaceCompensation);
    expect(ws.samples.map((s) => s.assay)).toEqual([
      { schema: SAMPLE_ASSAY_BINDING_SCHEMA, activeLayer: "compensated", compensatedLayer: d1Binding },
      setAside,
    ]);
    expect(ws.samples.every((s) => !("compensationOn" in s))).toBe(true);
    // Every field but the version and the samples is the version 2 build's.
    const { version: _v3, samples: _s3, compensation: _c3, ...rest3 } = ws;
    expect(rest3).toEqual(rest2);

    const saved = asSaved(ws);
    const byReference = await validateWorkspaceV3(readWorkspaceEnvelope(packWorkspaceV3Reference(ws)).raw, openContexts(ws));
    expectEverySavedField(saved, byReference as unknown as Record<string, unknown>);
    const bundle = readWorkspaceEnvelope(packWorkspaceV3(ws, fullWorkspaceFcs()));
    const fromBundle = await validateWorkspaceV3(bundle.raw, openContexts(ws));
    expectEverySavedField(saved, fromBundle as unknown as Record<string, unknown>);
    expect(readWorkspaceViewState(fromBundle)).toEqual(saved[VIEW_STATE_FIELD]);
    expect(readGatingStates(fromBundle)).toEqual(input.session.gatingStates);
  });

  it("version 3 with no layer and no binding: each file saved on its original values", async () => {
    const input = fullInput();
    const { workspaceCompensation } = await storedProfile();
    const ws = buildWorkspaceFile({ ...input, session: { ...input.session, workspaceCompensation } }) as WorkspaceFileV3;
    expect(ws.samples.map((s) => s.assay)).toEqual([
      { schema: SAMPLE_ASSAY_BINDING_SCHEMA, activeLayer: "original", compensatedLayer: null },
      { schema: SAMPLE_ASSAY_BINDING_SCHEMA, activeLayer: "original", compensatedLayer: null },
    ]);
    expectEverySavedField(asSaved(ws), await validateWorkspaceV3(readWorkspaceEnvelope(packWorkspaceV3Reference(ws)).raw, openContexts(ws)) as unknown as Record<string, unknown>);
  });
});

describe("buildWorkspaceFile refuses a workspace it cannot write", () => {
  it("a profile beside a file on its own embedded matrix, naming that file", async () => {
    const input = fullInput();
    const { workspaceCompensation } = await storedProfile();
    const d1 = fcsOf(0);
    d1.spillover = { channels: ["FITC-A", "PE-A"], matrix: [[1, 0.1], [0.05, 1]] };
    const samples = entries(d1);
    samples[0].sample.setCompensation(true);
    const status = samples[0].sample.compensatedLayerStatus();
    expect(status.state !== "missing" && status.metadata.runtimeIdentity).toBe("legacy-embedded-fcs");
    expect(() => buildWorkspaceFile({
      ...input,
      entries: { ...input.entries, samples, sample: samples[0].sample },
      session: { ...input.session, workspaceCompensation },
    })).toThrow(
      "This workspace mixes an imported compensation profile with legacy embedded-FCS compensation. Switch the embedded layer to Original before saving: D1.fcs (view each file and set Assay, in the header, to Original).",
    );
  });

  it("a stale profile layer", async () => {
    const input = fullInput();
    const { profile, workspaceCompensation } = await storedProfile();
    const d1 = input.entries.samples[0].sample;
    await installProfileLayer(d1, profile);
    d1.setInstrumentMode("cytof");
    expect(d1.compensatedLayerStatus().state).toBe("stale");
    expect(() => buildWorkspaceFile({ ...input, session: { ...input.session, workspaceCompensation } }))
      .toThrow("A stale compensation profile cannot be saved as an available assay layer.");
  });

  it("a layer whose profile the workspace does not store", async () => {
    const input = fullInput();
    const { profile } = await storedProfile();
    await installProfileLayer(input.entries.samples[0].sample, profile);
    expect(() => buildWorkspaceFile(input)).toThrow(`Compensation profile '${profile.profileId}' is not stored in this workspace.`);
  });
});

/**
 * The open path's per-file reading of a version 2 workspace, as prepareOpenedWorkspace does it
 * (workflows/openWorkspace.ts): each saved file's metadata, tree, group and division profile, by
 * the loaded file's id.
 */
function fileSource(ws: WorkspaceFile | WorkspaceFileV3, loaded: readonly SessionEntry[]) {
  const metadata: Record<string, Record<string, string>> = {};
  const divisionProfiles: Record<string, DivisionProfile> = {};
  const fileHierarchies: Record<string, string> = {};
  const fileGroups: Record<string, string> = {};
  ws.samples.forEach((wss, index) => {
    const { id, sample } = loaded[index];
    if (wss.metadata && Object.keys(wss.metadata).length) metadata[id] = wss.metadata;
    if (wss.hierarchyId) fileHierarchies[id] = wss.hierarchyId;
    if (wss.groupId) fileGroups[id] = wss.groupId;
    if (wss.division) {
      divisionProfiles[id] = {
        ...wss.division,
        coordinateBindingKey: wss.division.coordinateBindingKey ??
          (sample.index(wss.division.channelKey) === undefined
            ? `unavailable:${wss.division.channelKey}`
            : sample.displayCoordinateBindingKey(wss.division.channelKey)),
      };
    }
  });
  return { kind: "file" as const, metadata, divisionProfiles, fileHierarchies, fileGroups, currentKey: (key: string) => key };
}

describe("the session a saved workspace gives back: sessionFromWorkspace(buildWorkspaceFile(x))", () => {
  /**
   * fullInput's session in the form an open gives: the sample id column first and in each file's
   * metadata, no reason for a gate no tree holds, and the shown file the active one. Typed Required,
   * so a field added to WorkspaceSession, optional or not, does not compile here until it is set.
   */
  function roundTripInput(): BuildWorkspaceInput & { session: Required<WorkspaceSession> } {
    const input = fullInput();
    const { state } = input.core;
    const session: Required<WorkspaceSession> = {
      ...input.session,
      // A power the Display menu offers (0.8 to 5 in steps of 0.1): the open normalises to that range.
      densityColorPower: 2.4,
      leftWidth: 320,
      sideWidth: 410,
      autoSizePopulations: false,
      metadata: { "file-d1": { condition: "treated", batch: "B1", sample_id: "D1.fcs" }, "file-d2": { condition: "control", batch: "B2", sample_id: "D2.fcs" } },
      metadataColumns: [{ name: "sample_id" }, { name: "condition" }, { name: "batch" }],
      tailoringReasons: { [state.active_hierarchy_id]: { [state.gate_order[0]]: "Shifted after stimulation" } },
    };
    return { ...input, session, entries: { ...input.entries, sample: input.entries.samples[1].sample } };
  }

  /** The session the open gives, with the fields it reads beside the workspace read as the open reads them. */
  function reopened(ws: WorkspaceFile | WorkspaceFileV3, input: ReturnType<typeof roundTripInput>): WorkspaceSession {
    const { session: identity } = input;
    const loaded = input.entries.samples;
    const { session } = sessionFromWorkspace(ws, loaded, {
      activeIdx: ws.activeSample,
      identity: { workspaceId: ws.workspaceId ?? "", wsHandle: identity.wsHandle, driveTarget: identity.driveTarget, wsName: identity.wsName, wsStorage: identity.wsStorage },
      from: fileSource(ws, loaded),
    });
    return {
      ...session,
      titrationRecord: titrationRecordFromWorkspace(ws),
      miflowcytAuthor: readMiflowcytAuthor(ws),
      minEvents: readMinEvents(ws),
      gatingStates: readGatingStates(ws),
      tailoringReasons: readTailoringReasons(ws),
    };
  }

  function expectEveryWrittenField(back: WorkspaceSession, session: Required<WorkspaceSession>): void {
    const written = (Object.keys(session) as (keyof WorkspaceSession)[]).filter((key) => !(key in SESSION_FIELDS_NOT_WRITTEN));
    expect(written.length).toBeGreaterThan(30);
    for (const key of written) expect(back[key], key).toEqual(session[key]);
  }

  it("version 2: every field the save writes comes back through the open, by reference and as a bundle", () => {
    const input = roundTripInput();
    const ws = buildWorkspaceFile(input) as WorkspaceFile;
    const byReference = migrateWorkspaceToV2(readWorkspaceEnvelope(packWorkspaceForStorage(ws, {}, "reference")).raw);
    expect(validateWorkspace(byReference)).toBe(true);
    expectEveryWrittenField(reopened(byReference, input), input.session);
    const bundle = migrateWorkspaceToV2(readWorkspaceEnvelope(packWorkspaceForStorage(ws, fullWorkspaceFcs(), "bundle")).raw);
    expect(validateWorkspace(bundle)).toBe(true);
    expectEveryWrittenField(reopened(bundle, input), input.session);
  });

  it("version 3: the stored compensation profiles come back with the rest", async () => {
    const input = roundTripInput();
    const { workspaceCompensation } = await storedProfile();
    input.session.workspaceCompensation = workspaceCompensation;
    const ws = buildWorkspaceFile(input) as WorkspaceFileV3;
    expect(ws.version).toBe(3);
    const back = await validateWorkspaceV3(readWorkspaceEnvelope(packWorkspaceV3Reference(ws)).raw, openContexts(ws));
    expectEveryWrittenField(reopened(back, input), input.session);
  });

  it("the fields the save does not write are each a field of WorkspaceSession", () => {
    const session = roundTripInput().session;
    expect(Object.keys(SESSION_FIELDS_NOT_WRITTEN).filter((key) => !(key in session))).toEqual([]);
  });
});
