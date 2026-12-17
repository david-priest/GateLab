// harness.ts — shared steps of the compensation and transform invariant tests: the gates, the
// assertions on the values a gate reads, and the workspace round trips. Test support only.

import { expect } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  CYTOF_GATE_RECT, FLOW_DETECTORS, FLOW_GATE_RECT, TOLERANCE, WORKSPACE_SPILLOVER, ASINH5,
  asinhColumn, counted, cytofCompensated, cytofFcsBytes, cytofStored,
  flowCompensated, flowDetectorColumns, flowFcsBytes, flowStored, gateColumns, insideRect, keyOf,
  linearColumns, openBytes, rectGate, treeOf, worstRelative, CYTOF_METALS,
} from "./compTransformFixtures";
import type { Sample } from "../engine/sample";
import type { Gate } from "../engine/models";
import type { CompensationProfileRecord } from "../engine/compensationProfileRecord";
import { migrateWorkspaceV2ToV3, createPortableWorkspaceV3ArchivePlan, writePortableWorkspaceV3Archive, type WorkspaceFileV3 } from "../engine/workspaceV3";
import { SAMPLE_ASSAY_BINDING_SCHEMA, WORKSPACE_COMPENSATION_SCHEMA, type PersistedCompensatedLayerBinding } from "../engine/workspaceCompensation";
import { recomputeOwnTreeGating } from "../store";
import { treePopulations, type GatedFile, type GatingTree } from "../headless/headless";
import { openWorkspace } from "../headless/workspace";
import { saveWorkspace } from "../headless/saveWorkspace";

// ── Data ──────────────────────────────────────────────────────────────────────────────────

export const FLOW_FCS = flowFcsBytes();
export const STORED = flowStored();
export const COMP_M1 = flowCompensated();
export const COMP_WS = flowCompensated(WORKSPACE_SPILLOVER);
export const STORED_DET = flowDetectorColumns(STORED);
export const SCATTER = ["FSC-A", "SSC-A", "Time"];
export const SCATTER_STORED = [STORED[0], STORED[1], STORED[7]];

export const openFlow = (bytes: Uint8Array = FLOW_FCS) => openBytes(bytes);

/** The flow gate, on the sample's keys. */
export const flowGate = (s: Sample): Gate => rectGate("CD4_CD8", keyOf(s, "FL2-A"), keyOf(s, "FL3-A"), FLOW_GATE_RECT);
/** The CyTOF gate GateLabR names Nd142_low, recorded in arcsinh 5. */
export const cytofGate = (s: Sample): Gate => {
  const x = keyOf(s, "Pr141Di"), y = keyOf(s, "Nd142Di");
  return rectGate("Nd142_low", x, y, CYTOF_GATE_RECT, { space: "display", transforms: { [x]: ASINH5, [y]: ASINH5 } }, "closed");
};

/** The detectors a raw gate reads, and its membership, against expected detector values. */
export function expectFlowGatesOn(s: Sample, detectors: readonly ArrayLike<number>[]): void {
  const g = flowGate(s);
  expect(worstRelative(gateColumns(s, g, FLOW_DETECTORS), detectors)).toBeLessThanOrEqual(TOLERANCE);
  expect(worstRelative(linearColumns(s, FLOW_DETECTORS), detectors)).toBeLessThanOrEqual(TOLERANCE);
  // Scatter and Time are never compensated.
  expect(linearColumns(s, SCATTER)).toEqual(SCATTER_STORED);
  expect(counted(s, g)).toEqual(insideRect(detectors[1], detectors[2], FLOW_GATE_RECT));
}

export const CYTOF_FCS = cytofFcsBytes();
export const CYTOF_STORED = cytofStored();
export const CYTOF_COMP = cytofCompensated();

export function expectCytofGatesOn(s: Sample, metals: readonly ArrayLike<number>[]): void {
  const g = cytofGate(s);
  const display = metals.map((m) => asinhColumn(m, 5));
  expect(worstRelative(linearColumns(s, CYTOF_METALS), metals)).toBeLessThanOrEqual(TOLERANCE);
  expect(worstRelative(gateColumns(s, g, ["Pr141Di", "Nd142Di"]), [display[1], display[2]])).toBeLessThanOrEqual(TOLERANCE);
  expect(linearColumns(s, ["Time", "Event_length", "Ir191Di", "Ir193Di"])).toEqual([0, 1, 5, 6].map((i) => CYTOF_STORED[i]));
  expect(counted(s, g)).toEqual(insideRect(display[1], display[2], CYTOF_GATE_RECT, "closed"));
}

export function gated(sample: Sample, tree: GatingTree, file = "D1.fcs"): GatedFile {
  return {
    file, sample, tree, hierarchy: null, source: { kind: "gatelab", detail: "" }, notes: [], refusals: [],
    compensation: { enabled: sample.compensationEnabled, resolution: "" },
  };
}

/** A version 2 workspace saved from the sample, by reference, as the app's Save writes the record. */
export function savedV2(sample: Sample, fcs: Uint8Array, file = "D1.fcs") {
  return saveWorkspace([{ gated: gated(sample, treeOf([flowGate(sample)]), file), bytes: fcs, name: file }], { portable: false, renames: [], app: "GateLab test" });
}

export async function reopen(bytes: Uint8Array, fcs: Uint8Array, file = "D1.fcs"): Promise<Sample> {
  const [g] = await openWorkspace(bytes, "ws.gatelab", [{ name: file, path: file, bytes: fcs }]);
  return g.sample;
}

/** A version 3 workspace from the sample's record, its file bound to a profile layer. */
export function v3Bound(sample: Sample, fcs: Uint8Array, binding: PersistedCompensatedLayerBinding, active: "original" | "compensated", tree: GatingTree, file: string, profile: CompensationProfileRecord): WorkspaceFileV3 {
  const v2 = saveWorkspace([{ gated: gated(sample, tree, file), bytes: fcs, name: file }], { portable: false, renames: [], app: "GateLab test" }).workspace;
  const v3 = migrateWorkspaceV2ToV3({ ...v2, samples: v2.samples.map((s) => ({ ...s, compensationOn: false })) });
  return {
    ...v3,
    samples: v3.samples.map((s) => ({ ...s, assay: { schema: SAMPLE_ASSAY_BINDING_SCHEMA, activeLayer: active, compensatedLayer: binding } })),
    compensation: { schema: WORKSPACE_COMPENSATION_SCHEMA, lineages: [{ baselineProfileId: profile.profileId, records: [profile] }], activeProfileId: profile.profileId },
  };
}

export async function portableBytes(ws: WorkspaceFileV3, sample: Sample, fcs: Uint8Array): Promise<Uint8Array> {
  const plan = await createPortableWorkspaceV3ArchivePlan(ws, [{ dataPath: ws.samples[0].dataPath, fcsBytes: fcs, sample }]);
  const chunks: Uint8Array[] = [];
  await writePortableWorkspaceV3Archive(plan, async (chunk) => { chunks.push(chunk); });
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}

/** Each population's events on the sample, by name. */
export function eventsByName(sample: Sample, tree: GatingTree): Record<string, number[]> {
  const masks = recomputeOwnTreeGating(sample, tree).masks;
  return Object.fromEntries(treePopulations(tree).map((p) => {
    const m = masks[p.id];
    const idx: number[] = [];
    if (m) for (let i = 0; i < m.length; i++) if (m[i]) idx.push(i);
    return [p.name, idx];
  }));
}

/** A minimal FACSChorus experiment to write into (as the interchange harness makes one). */
export function chorusSource(): Uint8Array {
  const parameter = (name: string) => ({ measurementId: name, fluorochrome: name, measurement: "A", scatter: name, scale: "Linear", numerator: null, denominator: null, parameterKind: "Scatter" });
  const gate = {
    gateId: "1", gateKind: "Polygon", name: "P1", parentPopulationId: "0-1",
    parameters: [parameter("FSC"), parameter("SSC")], vertices: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 900 }],
    children: [{ name: "Cells", color: "0,0,255", populationId: "1-1" }],
  };
  return zipSync({
    "manifest.json": strToU8(JSON.stringify({ chorusVersion: "6.3.0" })),
    "experiment.json": strToU8(JSON.stringify({ experiment: { name: "synthetic", panels: [{ name: "Panel 1", analysis: { gates: [gate], visualizationSettings: { analysisRValueMap: [] } } }] }, sortRecords: [] })),
  });
}

