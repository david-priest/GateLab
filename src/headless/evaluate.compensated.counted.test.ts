// The workspace evaluator on compensated workspaces, with gates drawn around known events and
// counted, and the compensated values it hands a host (evaluate.ts, option compensatedColumns).
//
// Flow, six events: FL1-A = 1,000 and FL2-A = 150, 250, ..., 650. The matrix spills FL1-A into
// FL2-A at 5%, so compensated FL2-A = 100, 200, ..., 600. The raw-space gate FL1-A 500-1,500 x
// FL2-A 120-380 holds 2 events compensated (200, 300) and 3 on the file's values (150, 250, 350).
//
// CyTOF, six events: Nd142Di (CD4) = 100 and Nd144Di (CD19) = 10, 25, 30, 40, 60, 120. The NNLS
// profile spills Nd142Di into Nd144Di at 20%, so compensated CD19 = 0, 5, 10, 20, 40, 100 (the first
// held at 0, which moves its CD4 to 98.08). The raw-space gate CD4 50-200 x CD19 15-1,000 holds 3
// events compensated (20, 40, 100) and 5 on the file's values.
//
// Every case is checked four ways: the population's count, the evaluator's memberships against the
// store's, the values handed over against values computed independently (by hand for the flow
// matrix; by the app's own Apply for the NNLS profile), and the headless runner's agreement.

import { describe, it, expect, beforeAll } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { packWorkspace, packWorkspaceReference, type WorkspaceFile } from "../engine/workspace";
import { writeFcs } from "../engine/fcsExport";
import { parseFcs } from "../engine/fcs";
import { Sample } from "../engine/sample";
import {
  createPortableWorkspaceV3ArchivePlan,
  migrateWorkspaceV2ToV3,
  packWorkspaceV3,
  packWorkspaceV3Reference,
  writePortableWorkspaceV3Archive,
  type WorkspaceFileV3,
} from "../engine/workspaceV3";
import { SAMPLE_ASSAY_BINDING_SCHEMA, WORKSPACE_COMPENSATION_SCHEMA } from "../engine/workspaceCompensation";
import { createCompensationBaselineProfile } from "../engine/compensationProfileRecord";
import { validateAndCanonicalizeCompensationMatrix } from "../engine/compensationProfile";
import { CompensationManager, type CompensationWorkerLike } from "../engine/compensationManager";
import type { CompensationProfileRecord } from "../engine/compensationProfileRecord";
import { decodeUint8Base64 } from "../engine/encode";
import type { Gate } from "../engine/models";
import { getGateMask } from "../engine/gates";
import type { CompensationWorkerRequest, CompensationWorkerResponse } from "../workers/compensationProtocol";
import { createCompensationWorkerRuntime } from "../workers/compensationWorkerRuntime";
import { evaluateWorkspaceArchive, type WorkspaceEvaluation } from "./evaluate";
import { main } from "./cli";
import { authoritativeRProfile } from "../host/compensationContract";

const ROOT = resolve(__dirname, "../..");
const EMBED = join(ROOT, "dist-embed/gatelab-embed.js");
const quiet = { log: () => {}, warn: () => {} };
let dir = "";

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────

const FLOW_FL2 = [150, 250, 350, 450, 550, 650];
const CYTOF_CD19 = [10, 25, 30, 40, 60, 120];

function flowFcs(withSpillover: boolean): Uint8Array {
  return writeFcs([[100, 100, 100, 100, 100, 100], [1000, 1000, 1000, 1000, 1000, 1000], FLOW_FL2], [
    { name: "FSC-A", desc: "" }, { name: "FL1-A", desc: "" }, { name: "FL2-A", desc: "" },
  ], {
    keywords: [
      ["$CYT", "Synthetic flow cytometer"], ["$FIL", "D1.fcs"],
      ...(withSpillover ? [["$SPILLOVER", "2,FL1-A,FL2-A,1,0.05,0,1"] as [string, string]] : []),
    ],
  });
}

function cytofFcs(): Uint8Array {
  return writeFcs([[1, 2, 3, 4, 5, 6], [100, 100, 100, 100, 100, 100], CYTOF_CD19], [
    { name: "Time", desc: "" }, { name: "Nd142Di", desc: "CD4" }, { name: "Nd144Di", desc: "CD19" },
  ], { keywords: [["$CYT", "CyTOF"], ["$FIL", "D2.fcs"]] });
}

/** The channel key GateLab gives a $PnN of these bytes. */
function keyOf(bytes: Uint8Array, pnn: string, instrument: "flow" | "cytof"): string {
  const sample = new Sample(parseFcs(bytes.slice().buffer as ArrayBuffer));
  sample.setInstrumentMode(instrument);
  return sample.channels.find((c) => c.pnn === pnn)!.key;
}

const RECT = (x: string, y: string, v: [number, number][]): Gate =>
  ({ gate_id: "g", name: "CD4_positive", gate_type: "rectangle", x_channel: x, y_channel: y, vertices: v, color: "#e41a1c", label_offset: null, space: "raw" } as Gate);

const POP = (id: string, name: string, parent: string | null, children: string[], gates: string[]) =>
  ({ population_id: id, name, parent_id: parent, children, gate_refs: gates.map((g) => ({ gate_id: g, include: true })), gate_logic: "and" as const, event_count: null, percent_of_parent: null });

function v2(instrument: "flow" | "cytof", gate: Gate, sample: Partial<WorkspaceFile["samples"][number]> = {}): WorkspaceFile {
  const fileName = instrument === "flow" ? "D1.fcs" : "D2.fcs";
  return {
    format: "gatelab-workspace", version: 2, savedAt: "2026-01-01T00:00:00.000Z", app: "GateLab",
    samples: [{ sampleId: "s1", fileName, dataPath: `data/0_${fileName}`, logicleW: {}, compensationOn: false, instrumentMode: instrument, ...sample }],
    activeSample: 0,
    gating: {
      gates: { g: gate }, gate_order: ["g"],
      populations: { root: POP("root", "All Events", null, ["p"], []), p: POP("p", "CD4_positive", "root", [], ["g"]) },
      root_population_id: "root", active_population_id: "root", selected_gate_id: null,
      hierarchies: [{ id: "main", name: "Main" }], active_hierarchy_id: "main", stored_hierarchies: [],
    },
    scales: { globalScales: {} },
    display: { xChannel: gate.x_channel, yChannel: gate.y_channel, mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
  } as WorkspaceFile;
}

const flowGate = () => RECT("FL1-A", "FL2-A", [[500, 120], [1500, 120], [1500, 380], [500, 380]]);
const cytofGate = (bytes: Uint8Array) => {
  const x = keyOf(bytes, "Nd142Di", "cytof");
  const y = keyOf(bytes, "Nd144Di", "cytof");
  return RECT(x, y, [[50, 15], [200, 15], [200, 1000], [50, 1000]]);
};

async function flowProfile(): Promise<CompensationProfileRecord> {
  const canonical = validateAndCanonicalizeCompensationMatrix(
    { sourceChannels: ["FL1-A", "FL2-A"], receiverChannels: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] }, "flow-spillover");
  if (!canonical.ok) throw new Error("matrix");
  return createCompensationBaselineProfile({
    kind: "flow-spillover", method: "matrix-inverse", solverVersion: "flow-lu-v1",
    solverSettings: { singularTolerance: 1e-12, conditionWarningThreshold: 1e8 }, matrix: canonical.value,
  }, { profileId: "flow-p1", name: "D1 matrix", createdAt: "2026-01-01T00:00:00.000Z", origin: { type: "uploaded", fileName: "d1.csv", format: "csv", sourceColumnHeader: "channel" } });
}

async function cytofProfile(): Promise<CompensationProfileRecord> {
  const canonical = validateAndCanonicalizeCompensationMatrix(
    { sourceChannels: ["Nd142Di", "Nd144Di"], receiverChannels: ["Nd142Di", "Nd144Di"], matrix: [[1, 0.2], [0, 1]] }, "cytof-spillover");
  if (!canonical.ok) throw new Error("matrix");
  return createCompensationBaselineProfile({
    kind: "cytof-spillover", method: "nnls", solverVersion: "coordinate-descent-qr-v1",
    solverSettings: { tolerance: 1e-10, kktTolerance: 1e-9, maxIterations: 1000, adaptationVersion: "identity-backed-v1" },
    matrix: canonical.value, includedChannels: ["Nd142Di", "Nd144Di"],
  }, { profileId: "cytof-p1", name: "D2 NNLS", createdAt: "2026-01-01T00:00:00.000Z", origin: { type: "uploaded", fileName: "d2.csv", format: "csv", sourceColumnHeader: "channel" } });
}

class RuntimeWorker implements CompensationWorkerLike {
  onmessage: ((event: MessageEvent<CompensationWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private readonly runtime = createCompensationWorkerRuntime({
    emit: (response) => this.onmessage?.({ data: response } as MessageEvent<CompensationWorkerResponse>),
    yieldToEventLoop: () => Promise.resolve(),
  });
  postMessage(message: CompensationWorkerRequest): void { this.runtime.dispatch(message); }
  terminate(): void {}
}

/** The app's Apply of a profile to a file: the Sample with its layer, and the binding the app saves. */
async function applied(bytes: Uint8Array, instrument: "flow" | "cytof", profile: CompensationProfileRecord) {
  const sample = new Sample(parseFcs(bytes.slice().buffer as ArrayBuffer));
  sample.setInstrumentMode(instrument);
  const manager = new CompensationManager({ workspaceKey: "test", workerFactory: () => new RuntimeWorker(), yieldToEventLoop: () => Promise.resolve() });
  const result = await manager.apply({ profile, targets: [{ sample, activeLayer: "compensated" }] });
  manager.dispose();
  return { sample, binding: result.targets[0].binding };
}

/** A version 3 workspace of one sample, its layer bound to `profile` as the app saves it. */
function v3With(base: WorkspaceFile, profile: CompensationProfileRecord, binding: unknown, activeLayer: "compensated" | "original" = "compensated"): WorkspaceFileV3 {
  const ws = migrateWorkspaceV2ToV3(base);
  ws.compensation = { schema: WORKSPACE_COMPENSATION_SCHEMA, lineages: [{ baselineProfileId: profile.profileId, records: [profile] }] };
  const { runtimeIdentity: _r, ...persisted } = binding as { runtimeIdentity?: unknown };
  ws.samples[0].assay = { schema: SAMPLE_ASSAY_BINDING_SCHEMA, activeLayer, compensatedLayer: persisted as never };
  return ws;
}

async function portable(ws: WorkspaceFileV3, fcsBytes: Uint8Array, sample: Sample): Promise<Uint8Array> {
  const plan = await createPortableWorkspaceV3ArchivePlan(ws, [{ dataPath: ws.samples[0].dataPath, fcsBytes, sample }]);
  const chunks: Uint8Array[] = [];
  await writePortableWorkspaceV3Archive(plan, async (chunk) => { chunks.push(chunk); });
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}

// ── Reading the evaluation ───────────────────────────────────────────────────────────────────

function countOf(ev: WorkspaceEvaluation, name: string): number {
  const population = ev.memberships.populations.find((p) => p.populationName === name)!;
  const mask = population.sampleMasks[0];
  const bits = decodeUint8Base64(mask.membershipBitsBase64);
  let count = 0;
  for (let i = 0; i < ev.samples[0].eventCount; i++) count += (bits[i >> 3] >> (i & 7)) & 1;
  return count;
}

/** Evaluate with compensatedColumns, keeping what was written by path. */
async function evaluateWithColumns(input: Parameters<typeof evaluateWorkspaceArchive>[0]) {
  const written = new Map<string, Uint8Array>();
  const ev = await evaluateWorkspaceArchive(input, { compensatedColumns: { write: (path, bytes) => { written.set(path, bytes.slice()); } } });
  return { ev, written };
}

/** The written file's columns, by $PnN. */
function columnsOf(ev: WorkspaceEvaluation, written: Map<string, Uint8Array>): Map<string, number[]> {
  const file = ev.samples[0].compensatedColumns!;
  const bytes = written.get(file.path)!;
  expect(bytes.byteLength).toBe(file.byteLength);
  expect(file.byteLength).toBe(file.columns.length * file.eventCount * 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return new Map(file.columns.map((c, k) => [c.pnn, Array.from({ length: file.eventCount }, (_, i) => view.getFloat32((k * file.eventCount + i) * 4, true))]));
}

/**
 * The restated workspace as a host restores it (App.tsx restoreCompensationBindings, the SCE host's
 * path): the adopted profile's binding made again on a fresh Sample of the file must be the one
 * saved, and the values handed over, installed under it, count as the evaluation counted.
 */
async function expectAdoptionRestores(ev: WorkspaceEvaluation, written: Map<string, Uint8Array>, fcsBytes: Uint8Array, instrument: "flow" | "cytof", gate: Gate) {
  const file = ev.samples[0].compensatedColumns!;
  const restated = JSON.parse(ev.adoptedWorkspaceJson!);
  expect(restated.version).toBe(3);
  const binding = restated.samples[0].assay.compensatedLayer;
  expect(binding.profileId).toBe(file.adoptedProfileId);
  expect(restated.samples[0].assay.activeLayer).toBe(file.active ? "compensated" : "original");
  expect(restated.samples[0].compensationOn).toBeUndefined();
  const profile = restated.compensation.lineages.flatMap((l: { records: CompensationProfileRecord[] }) => l.records)
    .find((p: CompensationProfileRecord) => p.profileId === file.adoptedProfileId) as CompensationProfileRecord;
  expect(profile.scientific.solverVersion).toBe("r-external-precomputed-v1");
  expect(profile.profileHash).toBe(binding.profileHash);

  const sample = new Sample(parseFcs(fcsBytes.slice().buffer as ArrayBuffer));
  sample.setInstrumentMode(instrument);
  const manager = new CompensationManager({ workspaceKey: "restore" });
  const external = await manager.prepareExternalApplyBinding(profile, sample);
  manager.dispose();
  expect(JSON.parse(JSON.stringify(external.binding))).toEqual(binding);
  const columns = columnsOf(ev, written);
  sample.installCompensatedLayer({
    metadata: external.binding,
    columns: external.binding.channelBindings.filter((b) => b.included).map((b) => ({
      pnn: b.pnn, fcsColumnIndex: b.fcsColumnIndex, values: Float32Array.from(columns.get(b.pnn)!),
    })),
  }, { activeLayer: file.active ? "compensated" : "original" });
  const counted = getGateMask(gate, sample.gateAssayData().forGate(gate)).reduce((n, inside) => n + inside, 0);
  expect(counted).toBe(countOf(ev, "CD4_positive"));
  // The same workspace restated again: the same text.
  return restated;
}

async function runner(workspacePath: string, out: string, fcsPaths: string[] = []) {
  const status = await main(["--gating", workspacePath, "--out", out, ...fcsPaths], quiet);
  const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  const counts: Record<string, number> = {};
  if (existsSync(join(out, "counts.csv"))) {
    const [head, ...lines] = readFileSync(join(out, "counts.csv"), "utf8").trim().split("\n");
    const cols = head.split(",");
    for (const line of lines) {
      const row = Object.fromEntries(line.split(",").map((v, i) => [cols[i], v]));
      counts[row.population] = Number(row.events);
    }
  }
  return { status, report, counts };
}

const FLOW_COMPENSATED_FL2 = [100, 200, 300, 400, 500, 600];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "gatelab-evaluate-compensated-"));
});

describe("evaluateWorkspaceArchive on compensated workspaces", () => {
  it("version 2, the file's $SPILLOVER on: counts on the compensated values and hands them over", async () => {
    const bytes = packWorkspace(v2("flow", flowGate(), { compensationOn: true }), { "data/0_D1.fcs": flowFcs(true) });
    const { ev, written } = await evaluateWithColumns(bytes);
    expect(ev.samples[0].compensation).toBe(true);
    expect(countOf(ev, "CD4_positive")).toBe(2);
    const file = ev.samples[0].compensatedColumns!;
    expect(file).toMatchObject({
      path: "compensated/1.f32", encoding: "float32-le", layout: "channel-major", eventCount: 6, active: true,
      source: { kind: "matrix", origin: "fcs", pnns: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] },
    });
    expect(file.columns.map((c) => [c.pnn, c.fcsColumn])).toEqual([["FL1-A", 1], ["FL2-A", 2]]);
    const columns = columnsOf(ev, written);
    expect(columns.get("FL1-A")).toEqual([1000, 1000, 1000, 1000, 1000, 1000]);
    columns.get("FL2-A")!.forEach((v, i) => expect(v).toBeCloseTo(FLOW_COMPENSATED_FL2[i], 3));
    const restated = await expectAdoptionRestores(ev, written, flowFcs(true), "flow", flowGate());
    expect(restated.compensation.lineages[0].records[0]).toMatchObject({ name: "$SPILLOVER of D1.fcs", origin: { type: "embedded-fcs", fileName: "D1.fcs" } });
    expect((await evaluateWithColumns(bytes)).ev.adoptedWorkspaceJson).toBe(ev.adoptedWorkspaceJson);

    // Without the option: the same evaluation, nothing handed over.
    const plain = await evaluateWorkspaceArchive(bytes);
    expect(plain.memberships).toEqual(ev.memberships);
    expect(plain.samples[0].compensatedColumns).toBeUndefined();
    expect(plain.adoptedWorkspaceJson).toBeUndefined();

    // The same file with compensation off: 3, and no compensated values to hand over.
    const off = await evaluateWithColumns(packWorkspace(v2("flow", flowGate()), { "data/0_D1.fcs": flowFcs(true) }));
    expect(countOf(off.ev, "CD4_positive")).toBe(3);
    expect(off.ev.samples[0].compensatedColumns).toBeUndefined();
    expect(off.written.size).toBe(0);
    expect(off.ev.adoptedWorkspaceJson).toBeUndefined();
  });

  it("version 2, a matrix saved with the workspace, linked FCS: the workspace's matrix is named", async () => {
    const fcsPath = join(dir, "D1.fcs");
    writeFileSync(fcsPath, flowFcs(false));
    const ws = v2("flow", flowGate(), {
      compensationOn: true,
      externalSpillover: { label: "W1 matrix", channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] },
    });
    const wsPath = join(dir, "matrix-linked.gatelab");
    writeFileSync(wsPath, packWorkspaceReference(ws));
    const fcs = [{ name: "D1.fcs", path: fcsPath, bytes: new Uint8Array(readFileSync(fcsPath)) }];
    const { ev, written } = await evaluateWithColumns({ workspace: new Uint8Array(readFileSync(wsPath)), fcs });
    expect(ev.storage).toBe("reference");
    expect(countOf(ev, "CD4_positive")).toBe(2);
    expect(ev.samples[0].compensatedColumns!.source).toEqual({ kind: "matrix", origin: "workspace", label: "W1 matrix", pnns: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] });
    columnsOf(ev, written).get("FL2-A")!.forEach((v, i) => expect(v).toBeCloseTo(FLOW_COMPENSATED_FL2[i], 3));
    const restated = await expectAdoptionRestores(ev, written, flowFcs(false), "flow", flowGate());
    expect(restated.compensation.lineages[0].records[0]).toMatchObject({ name: "W1 matrix", origin: { type: "uploaded", fileName: "W1 matrix" } });
    expect(restated.samples[0].externalSpillover.label).toBe("W1 matrix");
    const run = await runner(wsPath, join(dir, "matrix-linked"), [fcsPath]);
    expect(run.status, run.report.error).toBe(0);
    expect(run.counts.CD4_positive).toBe(2);
  });

  it("version 3, a flow profile layer kept by reference: computed as the app computes it on opening", async () => {
    const fcsBytes = flowFcs(false);
    const profile = await flowProfile();
    const app = await applied(fcsBytes, "flow", profile);
    const ws = v3With(v2("flow", flowGate()), profile, app.binding);
    const wsPath = join(dir, "flow-profile.gatelab");
    writeFileSync(wsPath, packWorkspaceV3(ws, { "data/0_D1.fcs": fcsBytes }));
    const { ev, written } = await evaluateWithColumns(new Uint8Array(readFileSync(wsPath)));
    expect(ev.samples[0].compensation).toBe(true);
    expect(countOf(ev, "CD4_positive")).toBe(2);
    expect(ev.samples[0].compensatedColumns!.source).toEqual({ kind: "profile", profileId: "flow-p1", profileHash: profile.profileHash });
    const columns = columnsOf(ev, written);
    columns.get("FL2-A")!.forEach((v, i) => expect(v).toBeCloseTo(FLOW_COMPENSATED_FL2[i], 3));
    // Bit for bit the values the app's Apply gives.
    expect(columns.get("FL2-A")).toEqual(Array.from(app.sample.compensatedColumnData(app.sample.index("FL2-A")!)));
    const restated = await expectAdoptionRestores(ev, written, fcsBytes, "flow", flowGate());
    // The saved profile is kept; the adopted one is added beside it.
    expect(restated.compensation.lineages.map((l: { baselineProfileId: string }) => l.baselineProfileId)).toEqual(["flow-p1", ev.samples[0].compensatedColumns!.adoptedProfileId]);
    expect(ev.notes.join("\n")).toMatch(/Compensated from the workspace's compensation profiles/);
    const run = await runner(wsPath, join(dir, "flow-profile"));
    expect(run.status, run.report.error).toBe(0);
    expect(run.counts.CD4_positive).toBe(2);
  });

  it("version 3, a layer kept only to switch back to: computed and handed over, the gates on the file's values", async () => {
    const fcsBytes = flowFcs(false);
    const profile = await flowProfile();
    const app = await applied(fcsBytes, "flow", profile);
    const ws = v3With(v2("flow", flowGate()), profile, app.binding, "original");
    const { ev, written } = await evaluateWithColumns(packWorkspaceV3(ws, { "data/0_D1.fcs": fcsBytes }));
    expect(ev.samples[0].compensation).toBe(false);
    expect(countOf(ev, "CD4_positive")).toBe(3);
    expect(ev.samples[0].compensatedColumns).toMatchObject({ active: false, source: { kind: "profile", profileId: "flow-p1" } });
    await expectAdoptionRestores(ev, written, fcsBytes, "flow", flowGate());
  });

  it("version 3, a CyTOF NNLS profile layer, linked FCS: computed as the app's Apply computes it", async () => {
    const fcsBytes = cytofFcs();
    const fcsPath = join(dir, "D2.fcs");
    writeFileSync(fcsPath, fcsBytes);
    const profile = await cytofProfile();
    const app = await applied(fcsBytes, "cytof", profile);
    expect(app.binding).toMatchObject({ kind: "cytof-spillover", method: "nnls" });
    const ws = v3With(v2("cytof", cytofGate(fcsBytes)), profile, app.binding);
    const wsPath = join(dir, "cytof-linked.gatelab");
    writeFileSync(wsPath, packWorkspaceV3Reference(ws));
    const fcs = [{ name: "D2.fcs", path: fcsPath, bytes: new Uint8Array(fcsBytes) }];
    const { ev, written } = await evaluateWithColumns({ workspace: new Uint8Array(readFileSync(wsPath)), fcs });
    expect(ev.storage).toBe("reference");
    expect(ev.samples[0]).toMatchObject({ instrument: "cytof", compensation: true });
    expect(countOf(ev, "CD4_positive")).toBe(3);
    const columns = columnsOf(ev, written);
    expect(ev.samples[0].compensatedColumns!.columns.map((c) => c.pnn)).toEqual(["Nd142Di", "Nd144Di"]);
    expect(columns.get("Nd144Di")![0]).toBe(0);
    [0, 5, 10, 20, 40, 100].forEach((v, i) => expect(columns.get("Nd144Di")![i]).toBeCloseTo(v, 3));
    expect(columns.get("Nd142Di")![0]).toBeCloseTo(98.0769, 3);
    for (const pnn of ["Nd142Di", "Nd144Di"]) {
      expect(columns.get(pnn)).toEqual(Array.from(app.sample.compensatedColumnData(app.sample.channels.findIndex((c) => c.pnn === pnn))));
    }
    const restated = await expectAdoptionRestores(ev, written, fcsBytes, "cytof", cytofGate(fcsBytes));
    expect(restated.samples[0].assay.compensatedLayer.transformBinding).toEqual({ kind: "cytof-asinh", cofactor: 5 });
    const run = await runner(wsPath, join(dir, "cytof-linked"), [fcsPath]);
    expect(run.status, run.report.error).toBe(0);
    expect(run.counts.CD4_positive).toBe(3);
  });

  it("version 3 portable: the values the bundle carries are the ones handed over", async () => {
    const fcsBytes = cytofFcs();
    const profile = await cytofProfile();
    const app = await applied(fcsBytes, "cytof", profile);
    const ws = v3With(v2("cytof", cytofGate(fcsBytes)), profile, app.binding);
    const bytes = await portable(ws, fcsBytes, app.sample);
    const { ev, written } = await evaluateWithColumns(bytes);
    expect(ev.storage).toBe("bundle");
    expect(countOf(ev, "CD4_positive")).toBe(3);
    expect(ev.notes.join("\n")).not.toMatch(/Compensated from the workspace's compensation profiles/);
    const columns = columnsOf(ev, written);
    expect(columns.get("Nd144Di")).toEqual(Array.from(app.sample.compensatedColumnData(app.sample.channels.findIndex((c) => c.pnn === "Nd144Di"))));
    await expectAdoptionRestores(ev, written, fcsBytes, "cytof", cytofGate(fcsBytes));
  });

  it("refuses a sample gated on a layer of a profile another solver computed, as the headless runner does", async () => {
    const fcsBytes = flowFcs(false);
    const profile = await flowProfile();
    const app = await applied(fcsBytes, "flow", profile);
    // The matrix re-identified as R's solver, as the Compensation tab's Apply does under the R host.
    const rProfile = await authoritativeRProfile(profile);
    const { runtimeIdentity: _r, ...binding } = app.binding as typeof app.binding & { runtimeIdentity?: unknown };
    const ws = v3With(v2("flow", flowGate()), rProfile, { ...binding, profileId: rProfile.profileId, profileHash: rProfile.profileHash, matrixHash: rProfile.matrixHash });
    const wsPath = join(dir, "r-profile.gatelab");
    writeFileSync(wsPath, packWorkspaceV3(ws, { "data/0_D1.fcs": fcsBytes }));
    const run = await runner(wsPath, join(dir, "r-profile"));
    expect(run.status).toBe(1);
    expect(run.report.error).toMatch(/gates D1\.fcs on a compensated layer kept by reference to a compensation profile \("D1 matrix", solver r-matrix-inverse-v1\)/);
    await expect(evaluateWorkspaceArchive({ workspace: new Uint8Array(readFileSync(wsPath)), path: wsPath })).rejects.toThrow(run.report.error);
  });

  it.runIf(existsSync(EMBED))("writes the same files from the embed build, in a plain node process", async () => {
    const fcsBytes = cytofFcs();
    const fcsPath = join(dir, "D2-embed.fcs");
    writeFileSync(fcsPath, fcsBytes);
    const profile = await cytofProfile();
    const app = await applied(fcsBytes, "cytof", profile);
    const wsPath = join(dir, "cytof-embed.gatelab");
    const ws = v3With(v2("cytof", cytofGate(fcsBytes)), profile, app.binding);
    ws.samples[0].fileName = "D2-embed.fcs";
    writeFileSync(wsPath, packWorkspaceV3Reference(ws));
    const out = join(dir, "embed-out");
    const script = join(dir, "evaluate-embed-columns.mjs");
    writeFileSync(script, [
      'import { readFileSync, writeFileSync, mkdirSync } from "node:fs";',
      'import { dirname, join } from "node:path";',
      'import { pathToFileURL } from "node:url";',
      "const [bundle, file, fcsPath, out] = process.argv.slice(2);",
      "const core = await import(pathToFileURL(bundle).href);",
      "const ev = await core.evaluateWorkspaceArchive(",
      "  { workspace: new Uint8Array(readFileSync(file)), fcs: [{ name: 'D2-embed.fcs', bytes: new Uint8Array(readFileSync(fcsPath)) }] },",
      "  { compensatedColumns: { write: (path, bytes) => { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), bytes); } } });",
      "process.stdout.write(JSON.stringify(ev));",
    ].join("\n"));
    const fromBundle = JSON.parse(execFileSync(process.execPath, [script, EMBED, wsPath, fcsPath, out], { encoding: "utf8", maxBuffer: 1 << 28 })) as WorkspaceEvaluation;
    const here = await evaluateWithColumns({ workspace: new Uint8Array(readFileSync(wsPath)), fcs: [{ name: "D2-embed.fcs", bytes: new Uint8Array(fcsBytes) }] });
    expect(fromBundle).toEqual(JSON.parse(JSON.stringify(here.ev)));
    const path = here.ev.samples[0].compensatedColumns!.path;
    mkdirSync(dirname(join(out, path)), { recursive: true });
    expect(new Uint8Array(readFileSync(join(out, path)))).toEqual(here.written.get(path));
  });
});
