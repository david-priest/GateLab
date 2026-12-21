// compensation.hosted.invariant.test.ts — the compensation and transform invariants on what GateLab
// receives from a GateLabR host (an SCE): the dataset descriptor and assay payloads, built in the
// test as the existing host tests build them (hostedPayloads.ts, sharedCases.ts). What GateLabR must
// test on its side is listed in the pull request. Part of the invariant harness
// (compensation.invariant.test.ts).

import { describe, expect, it, vi } from "vitest";
import {
  CYTOF_METALS, CYTOF_GATE_RECT, FLOW_DETECTORS, R_UNIT, ASINH5,
  asinhColumn, counted, cytofCompensated, cytofProfile, cytofStored, flowCompensated, keyOf,
  linearColumns, rectGate, stateOf, treeOf, worstRelative, TOLERANCE, gateColumns, openBytes, cytofFcsBytes,
} from "./compTransformFixtures";
import { hostedDataset } from "./hostedPayloads";
import {
  hostedAfterApplyInput, hostedCatalystInput, hostedExprsInput, hostedFlowCompcountsInput, hostedLogcountsInput,
  rHostUnitCompensated, rHostUnitInput,
} from "./sharedCases";
import { HostedAssayNotArcsinhError, chooseHostedAssay, loadHostedDataset } from "../host/hostedSample";
import { hostedCompensatedAssayNote } from "../hostedCompensatedAssayNote";
import { hostedAssayIdOf } from "../host/hostedWorkspace";
import { hostedEntriesOf, prepareHostedRestore } from "../workflows/hostedOpen";
import { GATELAB_HOST_WORKSPACE_CONTRACT_VERSION } from "../host/workspaceContract";
import { saveWorkspace } from "../headless/saveWorkspace";
import type { Sample } from "../engine/sample";
import type { CompensationProfileRecord } from "../engine/compensationProfileRecord";
import { createShinySceHost } from "../host/shinySceHost";
import { GATELAB_HOST_COMPENSATION_CONTRACT_VERSION } from "../host/compensationContract";

async function load(input: ReturnType<typeof rHostUnitInput>, assayId?: string): Promise<Sample> {
  const { dataset, port } = hostedDataset(input);
  const [loaded] = await loadHostedDataset(port, dataset, undefined, assayId);
  return loaded.sample;
}

/**
 * An Apply through GateLab's Shiny adapter (what a hosted SCE's Apply runs on), answered as GateLabR
 * answers an Apply it refuses: the error response, in place of the first progress message, before
 * any chunk. Returns the error GateLab gives, which is R's text as it came.
 */
async function refusedHostApply(profile: CompensationProfileRecord, sampleId: string): Promise<string> {
  const text = "Compensation Apply refused: the source assay 'counts' is taken as uncompensated from its name alone, and " +
    "metadata(sce)$spillover holds a spillover matrix. Then apply again if it is uncompensated.";
  const handlers = new Map<string, (message: unknown) => void>();
  const shiny = {
    addCustomMessageHandler(type: string, handler: (message: unknown) => void) { handlers.set(type, handler); },
    setInputValue(name: string, value: unknown) {
      const request = value as { requestId: string; operation: string };
      if (name === "gatelabr_host_request" && request.operation === "apply-compensation") {
        queueMicrotask(() => handlers.get("gatelabr-host-response")!({ requestId: request.requestId, ok: false, result: null, error: text }));
      }
    },
    shinyapp: { isConnected: () => true },
  };
  const fetchImpl = vi.fn(async () => { throw new Error("no chunk is read after a refusal"); });
  vi.stubGlobal("window", { Shiny: shiny, setTimeout, clearTimeout });
  try {
    const host = createShinySceHost({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const onProgress = vi.fn();
    let refusal = "";
    try {
      await host.compensation!.applyProfile({
        contractVersion: GATELAB_HOST_COMPENSATION_CONTRACT_VERSION,
        datasetId: "sce",
        profile,
        targets: [{ sampleId, sourceAssayId: "counts", expectedAssayRevision: 0, activeLayer: "compensated" }],
      }, undefined, onProgress);
    } catch (e) {
      refusal = e instanceof Error ? e.message : String(e);
    }
    expect(refusal).toBe(text);
    expect(onProgress).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    return refusal;
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("compensation invariant: hosted flow", () => {
  it("C31 (r-host-unit-flow): the host's flow matrix on counts compensates once, as the R host unit test computes", async () => {
    const s = await load(rHostUnitInput(), "counts");
    expect(s.spillover).not.toBeNull();
    s.setCompensation(true);
    expect(stateOf(s)).toMatchObject({ compensationEnabled: true, layer: "legacy-embedded-fcs", hostedAssayId: "counts" });
    expect(worstRelative(linearColumns(s, R_UNIT.channels), rHostUnitCompensated())).toBeLessThanOrEqual(TOLERANCE);
  });

  it("C31: the host's M1 matrix on D1's counts compensates once", async () => {
    const s = await load(hostedFlowCompcountsInput(), "counts");
    s.setCompensation(true);
    expect(worstRelative(linearColumns(s, FLOW_DETECTORS), flowCompensated())).toBeLessThanOrEqual(TOLERANCE);
  });

  // Fixed: hostedSample passes the assay's role; Sample.storedCompensation refuses the switch.
  it("CI-5 (hosted-flow-compcounts): the host's matrix is not applied to an assay the host calls compensated", async () => {
    const s = await load(hostedFlowCompcountsInput(), "compcounts");
    expect(stateOf(s)).toMatchObject({ activeLayer: "original", hostedAssayId: "compcounts", storedCompensated: "role compensated" });
    let refusal = "";
    try {
      s.setCompensation(true);
    } catch (e) {
      refusal = String(e);
    }
    expect(refusal).toMatch(/compcounts[\s\S]*"compensated"[\s\S]*the stored matrix is not applied to it/);
    // Whatever the switch does, the values gated on are compensated once.
    expect(worstRelative(linearColumns(s, FLOW_DETECTORS), flowCompensated())).toBeLessThanOrEqual(TOLERANCE);
    expect(s.compensationEnabled).toBe(false);
  });
});

describe("compensation invariant: hosted CyTOF", () => {
  // Fixed (David, 2026-12-16, decision 3): GateLabR refuses the Apply, and GateLab passes its refusal
  // on as it comes, applying nothing (App.hostedApplyRefusal.test.tsx shows it in the app, with no
  // layer change and no fallback to GateLab's NNLS). A fake Shiny sending GateLabR's confirmed error
  // response stands in for R; GateLab alone still cannot tell that counts is compensated.
  it("H-D4 (hosted-cytof-catalyst-in-place): counts compensated in place with the matrix stored beside them: the matrix is not applied again without a question", async () => {
    const input = hostedCatalystInput();
    const s = await load(input, "counts");
    const { dataset } = hostedDataset(input);
    expect(dataset.compensationMatrix?.kind).toBe("cytof-spillover");
    const refusal = await refusedHostApply(await cytofProfile(), dataset.samples[0].id);
    expect(refusal).toMatch(/counts[\s\S]*spillover|spillover[\s\S]*counts/i);
    // Nothing applied: the values are counts as stored, compensated once (by CATALYST).
    expect(stateOf(s)).toMatchObject({ compensationEnabled: false, hostedAssayId: "counts" });
    expect(worstRelative(linearColumns(s, CYTOF_METALS), cytofCompensated())).toBeLessThanOrEqual(TOLERANCE);
  });

  // Fixed: the header says so, naming the compensated assay beside the drawn one (hostedCompensatedAssayNote).
  it("H-D3 (hosted-exprs-beside-compensated): with a compensated assay beside an uncompensated exprs, GateLab does not open on exprs unsaid", () => {
    const { dataset } = hostedDataset(hostedAfterApplyInput());
    let refusal = "";
    let drawn: ReturnType<typeof chooseHostedAssay> | null = null;
    try {
      drawn = chooseHostedAssay(dataset);
    } catch (e) {
      refusal = String(e);
    }
    if (refusal) expect(refusal).toMatch(/gatelab_compensated/);
    else if (drawn!.role !== "compensated") {
      const t = (source: string, values: Record<string, string | number> = {}) => source.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
      expect(hostedCompensatedAssayNote(dataset, drawn!.id, false, t)).toMatch(/^exprs is not compensated[\s\S]*gatelab_compensated/);
    }
  });

  // Fixed: prepareHostedRestore sets each sample's saved cytofCofactor (restoreSavedCytofCofactors).
  it("H-D1 (hosted-cytof-cofactor-restore): the hosted restore sets the saved per-sample CyTOF cofactor", async () => {
    // The workspace a file-based session saved at cofactor 10, on a file named as the SCE's sample.
    const file = openBytes(cytofFcsBytes());
    file.setCytofCofactor(10);
    const x = keyOf(file, "Pr141Di"), y = keyOf(file, "Nd142Di");
    // Pr141Di from 100 to 300 at cofactor 10, every Nd142Di: at cofactor 5 the same vertices are
    // 50 to 150, another region, so the count tells the cofactor the gate was evaluated at.
    const legacy = rectGate("Pr141_band", x, y, { x: [Math.asinh(100 / 10), Math.asinh(300 / 10)], y: [Math.asinh(-1e6 / 10), Math.asinh(1e6 / 10)] }, { space: "display" });
    const atFive = openBytes(cytofFcsBytes());
    expect(counted(atFive, { ...legacy, x_channel: keyOf(atFive, "Pr141Di"), y_channel: keyOf(atFive, "Nd142Di") })).not.toEqual(counted(file, legacy));
    const tree = treeOf([legacy]);
    const saved = saveWorkspace([{
      gated: { file: "D1", sample: file, tree, hierarchy: null, source: { kind: "gatelab", detail: "" }, notes: [], refusals: [], compensation: { enabled: false, resolution: "" } },
      bytes: cytofFcsBytes(), name: "D1",
    }], { portable: false, renames: [], app: "GateLab test" });
    expect(saved.workspace.samples[0].cytofCofactor).toBe(10);
    // Saved by a hosted session, its gates name the object's channel ids (the $PnN here), not the
    // file's marker keys: a hosted restore does not rename channels.
    const workspaceJson = JSON.stringify({ ...saved.workspace, hostedAssayId: "counts" }).replaceAll(`"x_channel":"${x}"`, '"x_channel":"Pr141Di"');
    const input = hostedExprsInput();
    const { dataset, port } = hostedDataset(input);
    // The hosted restore's steps outside App: the saved assay drawn, then prepareHostedRestore
    // (workflows/hostedOpen.ts), which App calls before it changes anything.
    const assayId = hostedAssayIdOf(workspaceJson);
    const hostedSamples = await loadHostedDataset(port, dataset, undefined, assayId);
    const entries = hostedEntriesOf(hostedSamples);
    const plan = await prepareHostedRestore(
      { contractVersion: GATELAB_HOST_WORKSPACE_CONTRACT_VERSION, datasetId: dataset.id, sourceFormat: "gatelab-workspace", revision: 1, workspaceJson },
      dataset, entries, dataset.assays.find(({ id }) => id === assayId)!,
      { scaleMapsOf: () => new Map(), scaleContextOf: () => null, makeWorkspaceId: () => "ws", prepareCompensation: async () => undefined },
    );
    const loaded = hostedSamples[0];
    expect(plan.read.workspace.samples[0].cytofCofactor).toBe(10);
    expect(stateOf(loaded.sample).cofactor).toBe(10);
    // The restored gate, its channels put to the object's ids, holds the events it held in the file.
    const restoredGate = plan.read.workspace.gating.gates[legacy.gate_id];
    expect([restoredGate.x_channel, restoredGate.y_channel]).toEqual(["Pr141Di", "Nd142Di"]);
    expect(counted(loaded.sample, restoredGate)).toEqual(counted(file, legacy));
  });
});

describe("transform invariant: hosted assays", () => {
  it("T22 (hosted-exprs-cofactor-5): exprs = asinh(counts / 5) is drawn and gated as stored, through one arcsinh", async () => {
    const s = await load(hostedExprsInput(), "exprs");
    expect(stateOf(s)).toMatchObject({ cofactor: 5, hostedAssayId: "exprs" });
    const display = cytofStored().slice(2, 5).map((c) => asinhColumn(c, 5));
    const metals = CYTOF_METALS.map((m) => s.index(keyOf(s, m))!);
    expect(worstRelative(metals.map((i) => s.displayColumn(i)), display)).toBeLessThanOrEqual(TOLERANCE);
    const x = keyOf(s, "Pr141Di"), y = keyOf(s, "Nd142Di");
    const g = rectGate("Nd142_low", x, y, CYTOF_GATE_RECT, { space: "display", transforms: { [x]: ASINH5, [y]: ASINH5 } }, "closed");
    expect(worstRelative(gateColumns(s, g, ["Pr141Di", "Nd142Di"]), [display[1], display[2]])).toBeLessThanOrEqual(TOLERANCE);
    // Time and Event_length are linear: drawn as their nominal values, never through arcsinh.
    expect(s.transformSpec(keyOf(s, "Time"))).toEqual({ kind: "identity" });
  });

  it("T22 (hosted-display-above-30): a display assay holding values no arcsinh gives is refused, saying how to declare it", async () => {
    const input = hostedExprsInput(10);
    const { dataset, port } = hostedDataset(input);
    await expect(loadHostedDataset(port, dataset, undefined, "exprs")).rejects.toThrow(HostedAssayNotArcsinhError);
    await expect(loadHostedDataset(port, dataset, undefined, "exprs")).rejects.toThrow(/exprs[\s\S]*linear/);
  });

  // Fixed: loadHostedDataset refuses a CyTOF linear assay whose values all lie within ±20 (HostedAssayNotLinearError).
  it("H-D5 (hosted-logcounts-asinh): a linear-by-name logcounts holding arcsinh values is refused or questioned, not arcsinh'd again", async () => {
    const input = hostedLogcountsInput();
    const { dataset, port } = hostedDataset(input);
    let refusal = "";
    let s: Sample | null = null;
    try {
      [{ sample: s }] = await loadHostedDataset(port, dataset, undefined, "logcounts");
    } catch (e) {
      refusal = String(e);
    }
    if (refusal) expect(refusal).toMatch(/logcounts/);
    else {
      // Not refused: then it must not be drawn through a second arcsinh.
      const i = s!.index(keyOf(s!, "Pr141Di"))!;
      expect(worstRelative([s!.displayColumn(i)], [asinhColumn(cytofStored()[3], 5)])).toBeLessThanOrEqual(TOLERANCE);
    }
  });
});
