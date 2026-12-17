// A version 3 workspace with every registered key set (engine/workspaceKeys.ts), top level and
// on a sample, and the two synthetic FCS files it declares: D1 and D2, three channels (FSC-A, CD3
// on FITC-A, CD4 on PE-A) and four events each. It holds a compensation profile, so it is written
// and read as version 3, as a workspace with a profile is. Test use only.

import { createCompensationBaselineProfile } from "./engine/compensationProfileRecord";
import { validateAndCanonicalizeCompensationMatrix } from "./engine/compensationProfile";
import { WORKSPACE_FORMAT, type WorkspaceFile } from "./engine/workspace";
import { WORKSPACE_COMPENSATION_SCHEMA } from "./engine/workspaceCompensation";
import { stampWorkspaceV3 } from "./engine/workspaceFeatures";
import { migrateWorkspaceV2ToV3, type WorkspaceFileV3 } from "./engine/workspaceV3";
import { GATING_STATES_FIELD } from "./gatingStates";
import { MIFLOWCYT_AUTHOR_FIELD } from "./reports/miflowcytAuthor";
import { MIN_EVENTS_FIELD } from "./reports/populationChecks";
import { TAILORING_REASONS_FIELD } from "./reports/tailoringReport";
import { VIEW_STATE_FIELD } from "./workspaceViewState";

export const D1_PATH = "data/0_D1.fcs";
export const D2_PATH = "data/1_D2.fcs";

/** FSC-A, CD3 (FITC-A) and CD4 (PE-A): four events, each value shifted by `offset`. */
export function syntheticFcs(offset: number): Uint8Array {
  const rows = [[100, 10, 20], [200, 500, 40], [300, 600, 900], [400, 700, 1000]].map((row) => row.map((v) => v + offset));
  const data = new Uint8Array(rows.length * 12);
  const dv = new DataView(data.buffer);
  rows.forEach((row, e) => row.forEach((v, c) => dv.setFloat32(e * 12 + c * 4, v, true)));
  const textStart = 64;
  let begin = 0;
  let text = new Uint8Array(0);
  for (let i = 0; i < 4; i++) {
    text = new TextEncoder().encode(
      `/$BYTEORD/1,2,3,4/$DATATYPE/F/$MODE/L/$NEXTDATA/0/$PAR/3/$TOT/${rows.length}` +
      "/$P1N/FSC-A/$P1B/32/$P1E/0,0/$P1R/1024" +
      "/$P2N/FITC-A/$P2S/CD3/$P2B/32/$P2E/0,0/$P2R/1024" +
      "/$P3N/PE-A/$P3S/CD4/$P3B/32/$P3E/0,0/$P3R/1024" +
      `/$BEGINDATA/${begin}/$ENDDATA/${begin + data.length - 1}/`);
    begin = textStart + text.length;
  }
  const out = new Uint8Array(begin + data.length);
  const head = "FCS3.1    " + [textStart, textStart + text.length - 1, begin, begin + data.length - 1, 0, 0]
    .map((n) => String(n).padStart(8)).join("");
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(text, textStart);
  out.set(data, begin);
  return out;
}

export function fullWorkspaceFcs(): Record<string, Uint8Array> {
  return { [D1_PATH]: syntheticFcs(0), [D2_PATH]: syntheticFcs(5) };
}

const gating = (): WorkspaceFile["gating"] => ({
  gates: {
    g1: { gate_id: "g1", name: "CD4_positive", gate_type: "rectangle", x_channel: "CD3", y_channel: "CD4", vertices: [[0, 500], [1100, 1100]], color: "#000000", label_offset: null },
  },
  gate_order: ["g1"],
  populations: {
    root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["p1"], event_count: null, percent_of_parent: 100 },
    p1: { population_id: "p1", name: "CD4_positive", gate_refs: [{ gate_id: "g1", include: true }], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
  },
  root_population_id: "root",
  active_population_id: "root",
  selected_gate_id: null,
  hierarchies: [{ id: "main", name: "Main" }],
  active_hierarchy_id: "main",
});

/** Four u8 values, base64. */
const DERIVED_VALUES = btoa(String.fromCharCode(0, 1, 2, 3));

/** The fields of every registered top-level key a version 2 workspace can hold, set. */
export function fullWorkspaceV2(): WorkspaceFile & Record<string, unknown> {
  const strategy = {
    mode: "single", exportDpi: 300, multiPops: [], popId: "p1", fullPath: true, gateView: ["forward"],
    displayMode: "pseudocolor", maxEvents: 1000, allEvents: false, plotSize: 200, nColumns: 3, fitToColumns: true,
    pointSize: 1, pointAlpha: 0.5, contourThreshold: 5, kdeBandwidth: 1, pubStyle: false, gateLineWidth: 1,
    fontTick: 9, fontAxis: 12, fontTitle: 12, fontGate: 10,
  } satisfies WorkspaceFile["strategy"];
  return {
    format: WORKSPACE_FORMAT,
    version: 2,
    workspaceId: "workspace-every-key",
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    hostedAssayId: "counts",
    hostedChannelTransforms: { CD3: { kind: "asinh", cofactor: 5 } as never },
    samples: [
      {
        sampleId: "file-d1",
        fileName: "D1.fcs",
        dataPath: D1_PATH,
        logicleW: { CD4: 0.5 },
        compensationOn: false,
        scatterCofactor: { "FSC-A": 300 },
        scatterLinear: ["FSC-A"],
        fluorArcsinh: ["CD3"],
        fluorBiex: { CD4: { maxValue: 262144, pos: 4.42, neg: 0, widthBasis: -10, channelRange: 4096 } },
        fluorBiexRecorded: { CD4: { maxValue: 262144, pos: 4.5, neg: 0, widthBasis: -10, channelRange: 4096 } },
        cytofCofactor: 5,
        instrumentMode: "flow",
        labels: { CD4: "CD4 T" },
        metadata: { condition: "treated", batch: "B1" },
        division: { channelKey: "CD4", boundaries: [100, 600], n: 2, colName: "CD4 division" },
        hierarchyId: "main",
        groupId: "group-treated",
        identity: { $TOT: "4" },
        externalSpillover: { label: "Synthetic matrix", channels: ["FITC-A", "PE-A"], matrix: [[1, 0.1], [0.05, 1]] },
        derived: [{ name: "Objects", feature: "ObjectCount", range: 4, dtype: "u8", values: DERIVED_VALUES }],
        images: [{ kind: "cvw", fileName: "D1.cvw", eventCount: 4 }],
      },
      { sampleId: "file-d2", fileName: "D2.fcs", dataPath: D2_PATH, logicleW: {}, compensationOn: false, metadata: { condition: "control", batch: "B2" } },
    ],
    activeSample: 0,
    gating: gating(),
    scales: { globalScales: {} },
    display: { xChannel: "CD3", yChannel: "CD4", mode: "dots", maxEvents: 50000, contourThreshold: 5 },
    illustration: { plotType: "biplot", popIds: ["p1"] } as WorkspaceFile["illustration"],
    illustrationPresets: [],
    strategy,
    layout: { version: 2, activeSheetId: "sheet-1", sheets: [] } as unknown as WorkspaceFile["layout"],
    plotting: {},
    plottingCharts: { activeId: "chart-1", charts: [{ id: "chart-1", name: "Chart 1", plotting: {} }] },
    figureStyle: { fontTick: 8 } as unknown as WorkspaceFile["figureStyle"],
    metadataColumns: [{ name: "sample_id" }, { name: "condition", levels: ["treated", "control"] }, { name: "batch" }],
    populationMetadata: { p1: { lineage: "T cell" } },
    populationMetaColumns: [{ name: "lineage" }],
    [MIFLOWCYT_AUTHOR_FIELD]: { purpose: "Compare D1 and D2" },
    [MIN_EVENTS_FIELD]: 2,
    [TAILORING_REASONS_FIELD]: { main: { g1: "Shifted after stimulation" } },
    [GATING_STATES_FIELD]: [{
      id: "state-1", name: "Before tailoring", savedAt: "2026-12-15T00:00:00.000Z", gating: gating(),
      files: ["file-d1", "file-d2"], file_hierarchies: {}, file_groups: {},
    }],
    [VIEW_STATE_FIELD]: { activeTab: "gating", pooled: false, selectedSampleIds: ["file-d1", "file-d2"] },
  };
}

/** The workspace, version 3, with one compensation profile stored, as the saver writes it before packing. */
export async function fullWorkspaceV3(): Promise<WorkspaceFileV3 & Record<string, unknown>> {
  const matrix = validateAndCanonicalizeCompensationMatrix(
    { sourceChannels: ["FITC-A", "PE-A"], receiverChannels: ["FITC-A", "PE-A"], matrix: [[1, 0.1], [0.05, 1]] },
    "flow-spillover",
  );
  if (!matrix.ok) throw new Error(matrix.errors.map(({ message }) => message).join(" "));
  const profile = await createCompensationBaselineProfile(
    {
      kind: "flow-spillover",
      method: "matrix-inverse",
      solverVersion: "flow-lu-v1",
      solverSettings: { singularTolerance: 1e-12, conditionWarningThreshold: 1e8 },
      matrix: matrix.value,
    },
    {
      profileId: "profile-b1",
      name: "B1 matrix",
      createdAt: "2026-12-15T00:00:00.000Z",
      origin: { type: "uploaded", fileName: "B1.csv", format: "csv", sourceColumnHeader: "channel" },
    },
  );
  const v3 = migrateWorkspaceV2ToV3(fullWorkspaceV2()) as WorkspaceFileV3 & Record<string, unknown>;
  v3.compensation = {
    schema: WORKSPACE_COMPENSATION_SCHEMA,
    lineages: [{ baselineProfileId: profile.profileId, records: [profile] }],
  };
  return stampWorkspaceV3(v3);
}
