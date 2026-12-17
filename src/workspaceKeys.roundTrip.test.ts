// @vitest-environment jsdom
// A workspace with every registered key set (engine/workspaceKeys.ts), saved as the saver saves it
// and reopened through each reader that runs without the app mounted: the version 3 and version 2
// engine readers, the headless reader and the hosted (GateLabR) reader. Each key the saver writes
// and the reader does not list made every workspace with a compensation profile refuse to reopen
// (PERS-1: viewState; before it strategy, plotting, hostedAssayId, gatingStates, groupId,
// scatterLinear and fluorArcsinh, derived). The app's own open and Revert are in
// App.workspaceKeys.test.tsx. Synthetic files D1 and D2.

import { describe, expect, it } from "vitest";
import { migrateWorkspaceToV2, packWorkspace, readWorkspaceEnvelope, validateWorkspace } from "./engine/workspace";
import { WORKSPACE_KEYS, WORKSPACE_SAMPLE_KEYS, type WorkspaceKey } from "./engine/workspaceKeys";
import { stampWorkspaceV2 } from "./engine/workspaceFeatures";
import { packWorkspaceV3, validateWorkspaceV3 } from "./engine/workspaceV3";
import { openWorkspaceState } from "./headless/workspace";
import type { GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { readHostedWorkspace } from "./host/hostedWorkspace";
import { fullWorkspaceFcs, fullWorkspaceV2, fullWorkspaceV3 } from "./workspaceKeys.fixture";

const REGISTERED = Object.keys(WORKSPACE_KEYS) as WorkspaceKey[];
/** A reader checks `requiredFeatures` against what this build knows and drops it; every other key is kept. */
const KEPT = REGISTERED.filter((key) => key !== "requiredFeatures");
/** The keys a version 2 workspace keeps (no compensation), and each version's sample keys. */
const V2_KEYS = KEPT.filter((key) => key !== "compensation");
const SAMPLE_V3_KEYS = Object.keys(WORKSPACE_SAMPLE_KEYS).filter((key) => key !== "compensationOn");
const SAMPLE_V2_KEYS = Object.keys(WORKSPACE_SAMPLE_KEYS).filter((key) => key !== "assay");

/** The workspace JSON as a saved file holds it. */
const asSaved = <T,>(value: T): Record<string, unknown> => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

/** Each of `keys` is in `back` with the value it was saved with (the gating and samples aside, which readers restate). */
function expectKept(saved: Record<string, unknown>, back: Record<string, unknown>, keys: readonly string[]): void {
  const missing = keys.filter((key) => !Object.prototype.hasOwnProperty.call(back, key));
  expect(missing, "keys the reader dropped").toEqual([]);
  for (const key of keys) {
    if (key === "samples" || key === "gating" || key === "activeSample" || key === "compensation") continue;
    expect(back[key], key).toEqual(saved[key]);
  }
}

describe("the workspace with every key set", () => {
  it("sets every registered key, top level and on a sample", async () => {
    const v3 = asSaved(await fullWorkspaceV3());
    expect(REGISTERED.filter((key) => !(key in v3))).toEqual([]);
    const sample = (v3.samples as Record<string, unknown>[])[0];
    expect(SAMPLE_V3_KEYS.filter((key) => !(key in sample))).toEqual([]);
    // Version 3 holds no compensationOn; version 2 no compensation and no assay.
    expect(Object.keys(sample)).not.toContain("compensationOn");
    const v2 = asSaved(stampWorkspaceV2(fullWorkspaceV2()));
    expect(V2_KEYS.filter((key) => !(key in v2))).toEqual([]);
    expect(SAMPLE_V2_KEYS.filter((key) => !(key in (v2.samples as Record<string, unknown>[])[0]))).toEqual([]);
  });
});

describe("a workspace with every key set reopens through each reader", () => {
  it("the version 3 engine reader (file open, Revert, GateLabR and headless all call it)", async () => {
    const saved = asSaved(await fullWorkspaceV3());
    const back = await validateWorkspaceV3(saved) as unknown as Record<string, unknown>;
    expectKept(saved, back, KEPT);
    expect(Object.keys((back.samples as object[])[0]).sort()).toEqual([...SAMPLE_V3_KEYS].sort());
  });

  it("the version 2 engine reader", () => {
    const saved = asSaved(stampWorkspaceV2(fullWorkspaceV2()));
    const back = migrateWorkspaceToV2(saved) as unknown as Record<string, unknown>;
    expect(validateWorkspace(back as never)).toBe(true);
    expectKept(saved, back, V2_KEYS.filter((key) => key !== "version"));
  });

  it("a portable file, read back from its bytes", async () => {
    const ws = await fullWorkspaceV3();
    const envelope = readWorkspaceEnvelope(packWorkspaceV3(ws, fullWorkspaceFcs()));
    const back = await validateWorkspaceV3(envelope.raw) as unknown as Record<string, unknown>;
    expectKept(asSaved(ws), back, KEPT);
    // Version 2 as packWorkspace writes it.
    const v2Envelope = readWorkspaceEnvelope(packWorkspace(fullWorkspaceV2(), fullWorkspaceFcs()));
    expectKept(asSaved(stampWorkspaceV2(fullWorkspaceV2())), migrateWorkspaceToV2(v2Envelope.raw) as unknown as Record<string, unknown>, V2_KEYS.filter((key) => key !== "version"));
  });

  it("the headless reader", async () => {
    const ws = await fullWorkspaceV3();
    const opened = await openWorkspaceState(packWorkspaceV3(ws, fullWorkspaceFcs()), "every-key.gatelab", []);
    expect(opened.workspace.version).toBe(3);
    expect(opened.fileIds).toEqual(["file-d1", "file-d2"]);
    expectKept(asSaved(ws), opened.workspace as unknown as Record<string, unknown>, KEPT);
  });

  it("the hosted (GateLabR) reader", async () => {
    const ws = await fullWorkspaceV3();
    const dataset = {
      contractVersion: 1,
      id: "sce",
      label: "Synthetic SCE",
      instrument: "flow",
      eventCount: 8,
      channels: [
        { id: "FSC-A", label: "FSC-A", pnn: "FSC-A", pns: "" },
        { id: "CD3", label: "CD3", pnn: "FITC-A", pns: "CD3" },
        { id: "CD4", label: "CD4", pnn: "PE-A", pns: "CD4" },
      ],
      assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
      defaultAssayId: "counts",
      samples: [
        { id: "sample-0", label: "D1.fcs", eventCount: 4, metadata: {}, assayByteLength: 48, eventIndexEncoding: "uint32-le", eventIndexByteLength: 16 },
        { id: "sample-1", label: "D2.fcs", eventCount: 4, metadata: {}, assayByteLength: 48, eventIndexEncoding: "uint32-le", eventIndexByteLength: 16 },
      ],
    } as GateLabHostDatasetDescriptor;
    const restored = await readHostedWorkspace(
      { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: JSON.stringify(ws) },
      dataset,
    );
    expect(restored.workspace.version).toBe(3);
    expectKept(asSaved(ws), restored.workspace as unknown as Record<string, unknown>, KEPT);
  });
});
