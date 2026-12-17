import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WORKSPACE_FORMAT, type WorkspaceFile } from "./workspace";
import { stampWorkspaceV3 } from "./workspaceFeatures";
import { migrateWorkspaceV2ToV3, validateWorkspaceV3 } from "./workspaceV3";
import {
  SAMPLE_V3_ALLOWED_KEYS,
  SAMPLE_V3_REQUIRED_KEYS,
  WORKSPACE_KEYS,
  WORKSPACE_V3_ALLOWED_KEYS,
  WORKSPACE_V3_REQUIRED_KEYS,
} from "./workspaceKeys";
import { VIEW_STATE_FIELD } from "../workspaceViewState";
import { GATING_STATES_FIELD } from "../gatingStates";
import { TAILORING_REASONS_FIELD } from "../reports/tailoringReport";
import { MIFLOWCYT_AUTHOR_FIELD } from "../reports/miflowcytAuthor";
import { MIN_EVENTS_FIELD } from "../reports/populationChecks";

// A version 3 workspace is refused when it holds a field its reader does not list. The saver
// gained `strategy`, `derived` and `images` without the lists gaining them, as `groupId`,
// `plotting` and `hostedAssayId` had before, and a workspace with a compensation profile then
// refused to reopen. These tests hold the lists to the fields the workspace types declare.

function v2(): WorkspaceFile {
  return {
    format: WORKSPACE_FORMAT, version: 2, savedAt: "2026-11-11T00:00:00.000Z", app: "GateLab",
    samples: [{ sampleId: "S1", fileName: "S1.fcs", dataPath: "data/0_S1.fcs", logicleW: {}, compensationOn: false }],
    activeSample: 0,
    gating: {
      gates: {}, gate_order: [],
      populations: { root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: [], event_count: null, percent_of_parent: null } },
      root_population_id: "root", active_population_id: "root", selected_gate_id: null,
    },
    scales: { globalScales: {} },
    display: { xChannel: "FL1-A", yChannel: "FL2-A", mode: "pseudocolor", maxEvents: 1000, contourThreshold: 5 },
  } as WorkspaceFile;
}

const reopened = (ws: WorkspaceFile) =>
  validateWorkspaceV3(JSON.parse(JSON.stringify(stampWorkspaceV3(migrateWorkspaceV2ToV3(ws)))));

/** The property names an interface in workspace.ts declares at its top level. */
function declaredFields(name: string): string[] {
  const source = readFileSync(new URL("./workspace.ts", import.meta.url), "utf8");
  const start = source.indexOf(`export interface ${name} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start, source.indexOf("\n}\n", start));
  return [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\??:/gm)].map((match) => match[1]);
}

describe("a version 3 workspace reopens with every field the saver writes", () => {
  it("with the Strategy tab's controls", async () => {
    const ws = v2();
    ws.strategy = { mode: "single" } as WorkspaceFile["strategy"];
    await expect(reopened(ws)).resolves.toMatchObject({ strategy: { mode: "single" } });
  });

  it("with a derived channel on a file", async () => {
    const ws = v2();
    ws.samples[0].derived = [{ name: "Ratio", feature: "ratio", range: 10, dtype: "f32", values: "" } as never];
    const back = await reopened(ws);
    expect(back.samples[0].derived).toHaveLength(1);
  });

  it("with cell images attached to a file", async () => {
    const ws = v2();
    ws.samples[0].images = [{ kind: "cvw", fileName: "S1.cvw", eventCount: 0 }];
    const back = await reopened(ws);
    expect(back.samples[0].images).toEqual([{ kind: "cvw", fileName: "S1.cvw", eventCount: 0 }]);
  });

  it("accepts every field WorkspaceFile declares", async () => {
    const fields = declaredFields("WorkspaceFile").filter((field) => field !== "version");
    expect(fields).toContain("strategy");
    const v3 = stampWorkspaceV3(migrateWorkspaceV2ToV3(v2())) as unknown as Record<string, unknown>;
    // The key check reads the object's own keys, so a declared field is present with no value.
    for (const field of fields) if (!(field in v3)) v3[field] = undefined;
    await expect(validateWorkspaceV3(v3)).resolves.toBeTruthy();
  });

  // The saver writes these keys by computed name, beside the WorkspaceFile interface (App.tsx
  // buildWorkspaceFile), so the declared-fields test above does not see them. viewState was
  // written on every save from 0.11.3 without being listed, and every workspace with a
  // compensation profile then refused to reopen in the app, on Revert, in GateLabR and headless.
  it("accepts every field the saver writes under a computed key", async () => {
    const computed = [VIEW_STATE_FIELD, GATING_STATES_FIELD, TAILORING_REASONS_FIELD, MIFLOWCYT_AUTHOR_FIELD, MIN_EVENTS_FIELD];
    expect(computed.filter((field) => !(field in WORKSPACE_KEYS))).toEqual([]);
    const v3 = stampWorkspaceV3(migrateWorkspaceV2ToV3(v2())) as unknown as Record<string, unknown>;
    v3[VIEW_STATE_FIELD] = { tab: "gating", pooled: false, selectedSampleIds: ["S1"] };
    v3[GATING_STATES_FIELD] = [];
    v3[TAILORING_REASONS_FIELD] = { c1: { g1: "Shifted after stimulation" } };
    v3[MIFLOWCYT_AUTHOR_FIELD] = { purpose: "Compare D1 and D2" };
    v3[MIN_EVENTS_FIELD] = 100;
    const back = await validateWorkspaceV3(JSON.parse(JSON.stringify(v3))) as unknown as Record<string, unknown>;
    expect(back[VIEW_STATE_FIELD]).toEqual({ tab: "gating", pooled: false, selectedSampleIds: ["S1"] });
  });

  it("accepts every field WorkspaceSample declares", async () => {
    const fields = declaredFields("WorkspaceSample").filter((field) => field !== "compensationOn");
    expect(fields).toEqual(expect.arrayContaining(["derived", "images", "groupId"]));
    const v3 = stampWorkspaceV3(migrateWorkspaceV2ToV3(v2())) as unknown as { samples: Record<string, unknown>[] };
    for (const field of fields) if (!(field in v3.samples[0])) v3.samples[0][field] = undefined;
    await expect(validateWorkspaceV3(v3)).resolves.toBeTruthy();
  });

  it("refuses a field the registry does not hold, naming it", async () => {
    const v3 = stampWorkspaceV3(migrateWorkspaceV2ToV3(v2())) as unknown as Record<string, unknown>;
    v3.notRegistered = 1;
    await expect(validateWorkspaceV3(v3)).rejects.toThrow(/Unexpected: notRegistered/);
  });
});

// The reader's lists come from the registry (workspaceKeys.ts). They are the lists the reader
// kept by hand before it (baccff87), so the registry changes no workspace's reading.
describe("the version 3 reader's key lists", () => {
  it("are the registry's, as they were before it", () => {
    expect([...WORKSPACE_V3_REQUIRED_KEYS]).toEqual([
      "format", "version", "savedAt", "app", "samples", "activeSample", "gating", "scales", "display", "compensation",
    ]);
    expect([...WORKSPACE_V3_ALLOWED_KEYS].sort()).toEqual([
      "format", "version", "savedAt", "app", "samples", "activeSample", "gating", "scales", "display", "compensation",
      "workspaceId", "illustration", "illustrationPresets", "strategy", "layout", "metadataColumns", "populationMetadata",
      "populationMetaColumns", "plotting", "plottingCharts", "figureStyle", "requiredFeatures", "hostedAssayId",
      "hostedChannelTransforms", "miflowcytAuthor", "minEvents", "tailoringReasons", "gatingStates", "viewState",
    ].sort());
    expect([...SAMPLE_V3_REQUIRED_KEYS]).toEqual(["fileName", "dataPath", "logicleW", "assay"]);
    expect([...SAMPLE_V3_ALLOWED_KEYS].sort()).toEqual([
      "fileName", "dataPath", "logicleW", "assay", "sampleId", "scatterCofactor", "scatterLinear", "fluorArcsinh",
      "fluorBiex", "fluorBiexRecorded", "cytofCofactor", "instrumentMode", "labels", "metadata", "division",
      "hierarchyId", "groupId", "identity", "externalSpillover", "derived", "images",
    ].sort());
  });
});
