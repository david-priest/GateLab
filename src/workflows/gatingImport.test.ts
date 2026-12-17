// @vitest-environment jsdom
// planGatingImport and commitGatingImport on synthetic files D1, D2 and D3: generated events,
// synthetic channels and matrices, no file read from disk. The plan lists the reducer actions an
// import dispatches; every refusal comes from the plan, before any Sample or the live tree
// changes; a commit that fails part way puts back every file it changed and leaves the live tree
// and the strategy as they were.

import { describe, expect, it } from "vitest";
import type { FcsFile } from "../engine/fcs";
import { importGatingML, type GatingMLCompensationResolution, type GatingMLResult } from "../engine/gatingml";
import { Sample } from "../engine/sample";
import { ChannelScales } from "../engine/channelScales";
import type { Sha256Digest } from "../engine/compensationProfile";
import type { PersistedCompensatedLayerBinding } from "../engine/workspaceCompensation";
import { coreReducer, initialCoreState, type Action, type CoreState } from "../store";
import {
  commitGatingImport,
  planGatingImport,
  type GatingImportContext,
  type GatingImportEffects,
  type GatingImportFile,
  type GatingImportPending,
  type GatingImportPlan,
} from "./gatingImport";

const N = 64;

/** Deterministic events, so every run sees the same files. */
function generated(seed: number, scale: number): Float32Array {
  let x = seed;
  return Float32Array.from({ length: N }, () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return (x / 2147483648) * scale;
  });
}

/** FSC-A, FL1-A and FL2-A; the file's own matrix unless `spillover` is false. */
function flowFcs(seed: number, { spillover = true, btim = `10:00:0${seed}` } = {}): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: N,
    instrument: "flow",
    keywords: { $TOT: String(N), $DATE: "01-JAN-2026", $BTIM: btim, ...(spillover ? { $SPILLOVER: "2,FL1-A,FL2-A,1,0.1,0.05,1" } : {}) },
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FL1-A", marker: null, bits: 32, range: 262144 },
      { index: 2, name: "FL2-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [generated(seed, 200000), generated(seed + 10, 1000), generated(seed + 20, 1000)],
    spillover: spillover ? { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0.05, 1]] } : null,
  };
}

function file(id: "D1" | "D2" | "D3", seed: number, opts?: Parameters<typeof flowFcs>[1]): GatingImportFile {
  return { id, name: `${id}.fcs`, sample: new Sample(flowFcs(seed, opts)) };
}

/** One rectangle, CD4, on FL1-A x FL2-A at the given corner. */
function gatingMl(min: number, compensationRef = "FCS"): string {
  return `<?xml version="1.0"?>
<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"
  xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">
  <gating:RectangleGate gating:id="g1" gating:name="CD4">
    <gating:dimension gating:compensation-ref="${compensationRef}" gating:min="${min}" gating:max="900"><data-type:fcs-dimension data-type:name="FL1-A"/></gating:dimension>
    <gating:dimension gating:compensation-ref="${compensationRef}" gating:min="${min}" gating:max="900"><data-type:fcs-dimension data-type:name="FL2-A"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>`;
}

function parsed(sample: Sample, min: number): GatingMLResult {
  const pnn = Object.fromEntries(sample.channels.map((c) => [c.pnn, c.key]));
  return importGatingML(gatingMl(min), sample.channels.map((c) => c.key), pnn, "flow");
}

const ON: GatingMLCompensationResolution = { target: true, source: "dimensions", requiresConfirmation: false };
const KEEP: GatingMLCompensationResolution = { target: null, source: "none", requiresConfirmation: false };

function pending(result: GatingMLResult, over: Partial<GatingImportPending> = {}): GatingImportPending {
  return { result, compensation: KEEP, sourceNote: "", externalSpillover: null, matrixChoice: "workspace", ...over };
}

/** A workspace whose live tree holds `result`, or an empty one. */
function stateWith(result?: GatingMLResult): CoreState {
  const state = initialCoreState();
  if (!result) return state;
  return coreReducer(state, {
    type: "importGating", gates: result.gates, gate_order: result.gate_order,
    populations: result.populations, root_population_id: result.root_population_id, mode: "replace",
  });
}

function context(files: GatingImportFile[], state: CoreState, over: Partial<GatingImportContext> = {}): GatingImportContext {
  return {
    mode: "replace",
    target: "all",
    sample: files[0].sample,
    activeSampleId: files[0].id,
    fileName: files[0].name,
    samples: files,
    checkedSamples: files,
    state,
    activeHierarchyName: state.hierarchies[0].name,
    hierarchyOfFile: () => state.active_hierarchy_id,
    calledLoaded: (name) => name,
    ...over,
  };
}

function planned(p: GatingImportPending, c: GatingImportContext): GatingImportPlan {
  const plan = planGatingImport(p, c);
  if ("refused" in plan) throw new Error(`refused: ${plan.refused}`);
  return plan;
}

/** Every effect recorded, in order. */
function recorder() {
  const calls: [string, unknown][] = [];
  const record = (name: string) => (value?: unknown) => { calls.push([name, value]); };
  const effects: GatingImportEffects = {
    dispatch: (action: Action) => { calls.push(["dispatch", action]); },
    checkpointCurrentWorkspace: async (reason) => { calls.push(["checkpointCurrentWorkspace", reason]); },
    queueCheckpoint: record("queueCheckpoint"),
    setGlobalScales: (update) => { calls.push(["setGlobalScales", update({})]); },
    preserveScalesForContext: record("preserveScalesForContext"),
    bumpScales: record("bumpScales"),
    setXRange: record("setXRange"),
    setYRange: record("setYRange"),
    setPendingGatingMlImport: record("setPendingGatingMlImport"),
    setError: record("setError"),
    setImportMsg: record("setImportMsg"),
    setFlowJoReferences: record("setFlowJoReferences"),
  };
  const names = () => calls.map(([name]) => name);
  const dispatched = () => calls.filter(([name]) => name === "dispatch").map(([, action]) => action as Action);
  const last = (name: string) => [...calls].reverse().find(([n]) => n === name)?.[1];
  return { effects, calls, names, dispatched, last };
}

/** What an import may change on a sample. */
const held = (sample: Sample) => ({
  ...sample.spilloverSnapshot(),
  activeLayer: sample.activeLayer,
  cofactor: sample.arcsinhCofactor,
});

const digest = (character: string): Sha256Digest => `sha256:${character.repeat(64)}` as Sha256Digest;

/** A matrix applied in the Compensation tab: a profile layer, active. */
function installProfileLayer(sample: Sample): void {
  const binding: PersistedCompensatedLayerBinding = {
    profileId: "profile-treated",
    profileHash: digest("a"),
    matrixHash: digest("b"),
    kind: "flow-spillover",
    method: "matrix-inverse",
    includedPnns: ["FL1-A", "FL2-A"],
    channelBindings: [
      { pnn: "FL1-A", fcsColumnIndex: 1, matrixSourceIndex: 0, matrixReceiverIndex: 0, included: true },
      { pnn: "FL2-A", fcsColumnIndex: 2, matrixSourceIndex: 1, matrixReceiverIndex: 1, included: true },
    ],
    transformBinding: { kind: "flow-linear" },
  };
  sample.installCompensatedLayer({
    metadata: binding,
    columns: [
      { pnn: "FL1-A", fcsColumnIndex: 1, values: generated(7, 900) },
      { pnn: "FL2-A", fcsColumnIndex: 2, values: generated(8, 900) },
    ],
  }, { activeLayer: "compensated" });
}

describe("planGatingImport lists the reducer actions", () => {
  it("replace: the tree is imported and every file follows it", async () => {
    const files = [file("D1", 1), file("D2", 2)];
    const state = stateWith();
    const plan = planned(pending(parsed(files[0].sample, 100)), context(files, state));
    expect(plan.actions.map((a) => a.type)).toEqual(["importGating", "assignFileHierarchies"]);
    expect(plan.actions[0]).toMatchObject({ type: "importGating", mode: "replace" });
    expect(plan.actions[1]).toEqual({ type: "assignFileHierarchies", assignments: { D1: state.active_hierarchy_id, D2: state.active_hierarchy_id } });

    const run = recorder();
    await commitGatingImport(plan, run.effects);
    expect(run.names()).toEqual([
      "checkpointCurrentWorkspace", "queueCheckpoint", "dispatch", "dispatch",
      "setPendingGatingMlImport", "setError", "setImportMsg", "setFlowJoReferences",
    ]);
    expect(run.dispatched()[0]).toMatchObject({ type: "importGating", clearHistory: false });
    expect(run.last("setImportMsg")).toBe("Imported 1 gates, 1 populations · applied to all 2 files · current strategy replaced");
  });

  it("replace with compensation: the files' compensation changes and the history is cleared", async () => {
    const files = [file("D1", 1), file("D2", 2)];
    const plan = planned(pending(parsed(files[0].sample, 100), { compensation: ON }), context(files, stateWith()));
    const run = recorder();
    await commitGatingImport(plan, run.effects);
    expect(files[0].sample.compensationEnabled).toBe(true);
    expect(run.dispatched()[0]).toMatchObject({ type: "importGating", clearHistory: true });
    expect(run.last("setImportMsg")).toContain(" · FCS compensation enabled on 1 of 2 files; D2.fcs is not compensated");
  });

  it("merge: the tree is kept and every file already follows it, so nothing is assigned", async () => {
    const files = [file("D1", 1), file("D2", 2)];
    const state = stateWith(parsed(files[0].sample, 100));
    const plan = planned(pending(parsed(files[0].sample, 300)), context(files, state, { mode: "merge" }));
    expect(plan.actions.map((a) => a.type)).toEqual(["importGating"]);
    expect(plan.actions[0]).toMatchObject({ type: "importGating", mode: "merge" });

    const run = recorder();
    await commitGatingImport(plan, run.effects);
    expect(run.names()).not.toContain("checkpointCurrentWorkspace");
    expect(run.last("setImportMsg")).toBe("Merged 1 gates, 1 populations · merged into the tree all 2 files follow · existing strategy retained");
  });

  it("tailor: the viewed file takes the imported coordinates as a copy of the tree", async () => {
    const files = [file("D1", 1), file("D2", 2)];
    const state = stateWith(parsed(files[0].sample, 100));
    const plan = planned(pending(parsed(files[0].sample, 300)), context(files, state, { target: "viewed" }));
    expect(plan.actions.map((a) => a.type)).toEqual(["addHierarchyCopies"]);
    const copies = plan.actions[0] as Extract<Action, { type: "addHierarchyCopies" }>;
    expect(copies.copies).toHaveLength(1);
    expect(copies.copies[0].owner_sample_id).toBe("D1");
    expect(copies.assignments).toEqual({ D1: copies.copies[0].id });
    expect(plan.tailoredCount).toBe(1);

    const run = recorder();
    await commitGatingImport(plan, run.effects);
    expect(run.last("setImportMsg")).toBe("Imported 1 gates, 1 populations · as D1.fcs's tailoring");
  });

  it("Cytobank: the file Cytobank tailored gates for takes them as its copy; the others follow the tree", async () => {
    const files = [file("D1", 1), file("D2", 2), file("D3", 3)];
    const plan = planned(pending(parsed(files[0].sample, 100), {
      cytobankTailoring: [{ fileName: "D3.fcs", entryId: "D3", result: parsed(files[2].sample, 300) }],
    }), context(files, stateWith()));
    expect(plan.actions.map((a) => a.type)).toEqual(["importGating", "addHierarchyCopies"]);
    const copies = plan.actions[1] as Extract<Action, { type: "addHierarchyCopies" }>;
    expect(copies.copies.map((c) => c.owner_sample_id)).toEqual(["D3"]);
    expect(copies.assignments).toMatchObject({ D1: plan.activeId, D2: plan.activeId, D3: copies.copies[0].id });
    expect(plan.cytobankSummary).toBe(" · Cytobank's tailored gates applied to the file they were tailored for: D3.fcs");
  });

  it("per file: one tree, each other file tailored to it", () => {
    const files = [file("D1", 1), file("D2", 2)];
    const plan = planned(pending(parsed(files[0].sample, 100), {
      primaryFileName: "D1.fcs",
      primaryEntryId: "D1",
      siblingTrees: [{ name: "D2", fileName: "D2.fcs", entryId: "D2", result: parsed(files[1].sample, 300) }],
    }), context(files, stateWith()));
    expect(plan.actions.map((a) => a.type)).toEqual(["importGating", "renameHierarchy", "addHierarchyCopies"]);
    expect(plan.perFileSummary).toMatch(/^Imported one tree, ".*", from D1\.fcs for 2 files: 1 follows it, 1 tailored\.$/);
  });
});

describe("planGatingImport refuses before anything changes", () => {
  it("merge blocked: the import would change compensation under the existing gates", () => {
    const files = [file("D1", 1), file("D2", 2)];
    const before = files.map((f) => held(f.sample));
    const plan = planGatingImport(
      pending(parsed(files[0].sample, 300), { compensation: ON }),
      context(files, stateWith(parsed(files[0].sample, 100)), { mode: "merge" }));
    expect(plan).toEqual({ refused: expect.stringContaining("Merge is unavailable because this import would change compensation") });
    expect(files.map((f) => held(f.sample))).toEqual(before);
  });

  it("the viewed file holds a profile layer", () => {
    const files = [file("D1", 1), file("D2", 2)];
    installProfileLayer(files[0].sample);
    const before = files.map((f) => held(f.sample));
    const plan = planGatingImport(pending(parsed(files[0].sample, 100), { compensation: ON }), context(files, stateWith()));
    expect(plan).toEqual({ refused: expect.stringMatching(/^D1\.fcs holds a compensation matrix applied in the Compensation tab/) });
    expect(files.map((f) => held(f.sample))).toEqual(before);
  });

  it("a file with a tree of its own holds a profile layer", () => {
    const files = [file("D1", 1), file("D2", 2)];
    installProfileLayer(files[1].sample);
    const before = files.map((f) => held(f.sample));
    const plan = planGatingImport(pending(parsed(files[0].sample, 100), {
      compensation: ON,
      siblingTrees: [{ name: "D2", fileName: "D2.fcs", entryId: "D2", sampleId: "D2", compensation: ON, result: parsed(files[1].sample, 300) }],
    }), context(files, stateWith()));
    expect(plan).toEqual({ refused: expect.stringMatching(/^D2\.fcs holds a compensation matrix applied in the Compensation tab/) });
    expect(files.map((f) => held(f.sample))).toEqual(before);
  });

  it("a CyTOF file on a profile layer applied at another cofactor than the gates were drawn at keeps its cofactor and the layer (COMP-2)", async () => {
    const fcs: FcsFile = {
      version: "FCS3.1",
      nEvents: N,
      instrument: "cytof",
      keywords: { $TOT: String(N), $BTIM: "10:00:01" },
      channels: [
        { index: 0, name: "Yb171Di", marker: "CD4", bits: 32, range: 262144 },
        { index: 1, name: "Yb172Di", marker: "CD8", bits: 32, range: 262144 },
      ],
      columns: [generated(1, 500), generated(2, 500)],
      spillover: null,
    };
    const d1: GatingImportFile = { id: "D1", name: "D1.fcs", sample: new Sample(fcs) };
    d1.sample.installCompensatedLayer({
      metadata: {
        profileId: "profile-treated",
        profileHash: digest("c"),
        matrixHash: digest("d"),
        kind: "cytof-spillover",
        method: "nnls",
        includedPnns: ["Yb171Di", "Yb172Di"],
        channelBindings: [
          { pnn: "Yb171Di", fcsColumnIndex: 0, matrixSourceIndex: 0, matrixReceiverIndex: 0, included: true },
          { pnn: "Yb172Di", fcsColumnIndex: 1, matrixSourceIndex: 1, matrixReceiverIndex: 1, included: true },
        ],
        transformBinding: { kind: "cytof-asinh", cofactor: d1.sample.arcsinhCofactor },
      },
      columns: [
        { pnn: "Yb171Di", fcsColumnIndex: 0, values: generated(3, 500) },
        { pnn: "Yb172Di", fcsColumnIndex: 1, values: generated(4, 500) },
      ],
    }, { activeLayer: "compensated" });
    const result: GatingMLResult = { ...parsed(file("D2", 2).sample, 100), cytof_cofactor: d1.sample.arcsinhCofactor + 2 };
    const plan = planned(pending(result), context([d1], stateWith()));
    await commitGatingImport(plan, recorder().effects);
    expect(d1.sample.activeLayer).toBe("compensated");
    expect(d1.sample.arcsinhCofactor).toBe(5);
  });

  it("the structure differs from the tree the files are to be tailored to", () => {
    // Before, this was found after every file's compensation had been set, and left them set.
    const files = [file("D1", 1), file("D2", 2)];
    const before = files.map((f) => held(f.sample));
    const other = importGatingML(gatingMl(100).replace('gating:name="CD4"', 'gating:name="CD8"'),
      files[0].sample.channels.map((c) => c.key), {}, "flow");
    const plan = planGatingImport(pending(other, { compensation: ON }), context(files, stateWith(parsed(files[0].sample, 100)), { target: "viewed" }));
    expect(plan).toEqual({ refused: "The imported tree differs in structure from the current tree, so it cannot tailor files. Import it for all files to replace the tree, or open it in a new workspace." });
    expect(files.map((f) => held(f.sample))).toEqual(before);
  });

  it("a copy of the viewed file holds a profile layer", () => {
    // Before, the files with trees of their own had been compensated, and were put back.
    const files = [file("D1", 1), file("D2", 2), file("D3", 1, { btim: "10:00:01" })];
    installProfileLayer(files[2].sample);
    const before = files.map((f) => held(f.sample));
    const plan = planGatingImport(pending(parsed(files[0].sample, 100), {
      compensation: ON,
      siblingTrees: [{ name: "D2", fileName: "D2.fcs", entryId: "D2", sampleId: "D2", compensation: ON, result: parsed(files[1].sample, 300) }],
    }), context(files, stateWith()));
    expect(plan).toEqual({ refused: expect.stringMatching(/^D3\.fcs holds a compensation matrix applied in the Compensation tab/) });
    expect(files.map((f) => held(f.sample))).toEqual(before);
  });

  it("the compensation profile the gates were drawn on is no longer installed", () => {
    const files = [file("D1", 1)];
    const before = held(files[0].sample);
    const plan = planGatingImport(pending(parsed(files[0].sample, 100), {
      profileLayer: { action: "activate", record: { version: 1, gated_on: "profile", values: "compensated-fcs", profile: {
        id: "profile-treated", profile_hash: digest("a"), matrix_hash: digest("b"), kind: "flow-spillover", method: "matrix-inverse", channels: ["FL1-A", "FL2-A"],
      } } },
    }), context(files, stateWith()));
    expect(plan).toEqual({ refused: "The compensation profile these gates were drawn on is no longer installed on this file, so the gating strategy was not imported." });
    expect(held(files[0].sample)).toEqual(before);
  });
});

/** A workspace whose live tree is D1's tailored copy of the template. */
function liveCopy(files: GatingImportFile[]): { state: CoreState; templateId: string; copyId: string } {
  let state = stateWith(parsed(files[0].sample, 100));
  const templateId = state.active_hierarchy_id;
  const tailor = planned(pending(parsed(files[0].sample, 300)), context(files, state, { target: "viewed" }));
  for (const action of tailor.actions) state = coreReducer(state, action);
  const copyId = (tailor.actions[0] as Extract<Action, { type: "addHierarchyCopies" }>).copies[0].id;
  state = coreReducer(state, { type: "switchHierarchy", id: copyId });
  return { state, templateId, copyId };
}

describe("the live tree", () => {
  it("a plan made while a file's copy is live switches to the template first", async () => {
    const files = [file("D1", 1), file("D2", 2)];
    const { state, templateId, copyId } = liveCopy(files);
    expect(state.active_hierarchy_id).toBe(copyId);
    const plan = planned(pending(parsed(files[0].sample, 100)), context(files, state));
    expect(plan.actions.map((a) => a.type)).toEqual(["switchHierarchy", "importGating", "assignFileHierarchies"]);
    expect(plan.actions[0]).toEqual({ type: "switchHierarchy", id: templateId });
    const run = recorder();
    await commitGatingImport(plan, run.effects);
    expect(run.dispatched().map((a) => a.type)).toEqual(["switchHierarchy", "importGating", "assignFileHierarchies"]);
  });

  it("a refused import does not switch it", () => {
    const files = [file("D1", 1), file("D2", 2)];
    const { state } = liveCopy(files);
    const plan = planGatingImport(pending(parsed(files[0].sample, 300), { compensation: ON }), context(files, state, { mode: "merge" }));
    expect(plan).toEqual({ refused: expect.stringContaining("Merge is unavailable") });
  });
});

describe("commitGatingImport", () => {
  it("a failure on the third file leaves the first two and the live tree as they were", async () => {
    // D2 and D3 have trees of their own and their own matrices, and are set first; D1, viewed,
    // has no matrix, so its compensation cannot be turned on. D1's copy of the tree is live.
    const files = [file("D1", 1, { spillover: false }), file("D2", 2), file("D3", 3)];
    const { state } = liveCopy(files);
    const before = files.map((f) => held(f.sample));
    const plan = planned(pending(parsed(files[0].sample, 100), {
      compensation: ON,
      siblingTrees: (["D2", "D3"] as const).map((id, i) => ({
        name: id, fileName: `${id}.fcs`, entryId: id, sampleId: id, compensation: ON, result: parsed(files[i + 1].sample, 300),
      })),
    }), context(files, state));
    expect(plan.actions[0]).toMatchObject({ type: "switchHierarchy" });
    // What D2 and D3 were when D1's turn came.
    let othersDuring: boolean[] = [];
    const viewed = files[0].sample;
    const setCompensation = viewed.setCompensation.bind(viewed);
    viewed.setCompensation = (on: boolean) => {
      othersDuring = files.slice(1).map((f) => f.sample.compensationEnabled);
      setCompensation(on);
    };
    const run = recorder();
    await commitGatingImport(plan, run.effects);
    // The files before it had been changed, and are put back.
    expect(othersDuring).toEqual([true, true]);
    expect(run.last("setError")).toBe("The FCS spillover matrix could not be applied, so the gating strategy was not imported.");
    expect(files.map((f) => held(f.sample))).toEqual(before);
    // Neither the live tree nor the strategy changed, and no checkpoint was asked for.
    expect(run.dispatched()).toEqual([]);
    expect(run.names()).not.toContain("queueCheckpoint");
    expect(run.names()).not.toContain("setGlobalScales");
  });
});

describe("commitGatingImport puts the viewed file's display transforms back", () => {
  it("when restoring the imported scales throws part way", async () => {
    // D1, viewed, draws through shared scales, as in the app. The import turns its compensation on
    // and sets FL1-A's logicle W and FL2-A's arcsinh and cofactor; setting the cofactor throws,
    // after the W and the arcsinh choice are set.
    const files = [file("D1", 1)];
    const viewed = files[0].sample;
    viewed.attachChannelScales(new ChannelScales());
    const fl1 = viewed.index("FL1-A")!;
    const fl2 = viewed.index("FL2-A")!;
    const before = held(viewed);
    const transformsBefore = viewed.displayTransformSnapshot();
    const keyBefore = viewed.displayTransformContextKey;
    const displayBefore = [fl1, fl2].map((idx) => Array.from(viewed.displayColumn(idx)));
    const result = { ...parsed(viewed, 100), scales: { "FL1-A": { w: 1.7 }, "FL2-A": { cofactor: 37 } } };
    const plan = planned(pending(result, { compensation: ON }), context(files, stateWith()));
    let partway: { w: number; arcsinh: string; compensated: boolean } | null = null;
    viewed.setFluorCofactor = () => {
      partway = { w: viewed.currentLogicleW(fl1), arcsinh: viewed.fluorScale(fl2), compensated: viewed.compensationEnabled };
      throw new Error("The scale of FL2-A could not be set.");
    };
    const run = recorder();
    await commitGatingImport(plan, run.effects);
    // The throw came part way: the W, the arcsinh choice and the compensation were set.
    expect(partway).toEqual({ w: 1.7, arcsinh: "arcsinh", compensated: true });
    expect(run.last("setError")).toBe("The scale of FL2-A could not be set.");
    // Everything is as it was: compensation, layer, the transforms and what is drawn.
    expect(held(viewed)).toEqual(before);
    expect(viewed.displayTransformSnapshot()).toEqual(transformsBefore);
    // The key without the shared scales' roster generation, which moves by design whenever a
    // file's values change (here compensation on, then off again) and is no setting to put back.
    const settingsOf = (key: string) => {
      const parts = JSON.parse(key) as unknown[];
      parts[6] = Array.isArray(parts[6]) && parts[6].length ? (parts[6] as unknown[])[0] : parts[6];
      return parts;
    };
    expect(settingsOf(viewed.displayTransformContextKey)).toEqual(settingsOf(keyBefore));
    expect([fl1, fl2].map((idx) => Array.from(viewed.displayColumn(idx)))).toEqual(displayBefore);
    expect(run.dispatched()).toEqual([]);
    expect(run.names()).not.toContain("queueCheckpoint");
    expect(run.names()).not.toContain("setGlobalScales");
  });
});
