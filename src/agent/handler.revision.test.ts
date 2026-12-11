// A display-space command previewed under one arcsinh cofactor must not apply at the same revision
// after the cofactor changed: the Scales control changes the files' transforms without a new
// reducer state, and the applied gate would select other events than the ones previewed.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { ChannelScales } from "../engine/channelScales";
import { coreReducer, initialCoreState, recomputeGating, type Action, type CoreState } from "../store";
import { createAgentHandler, type AgentAdapter, type AgentSampleView } from "./handler";
import type { AgentApplied, AgentDescribe, AgentPreview, AgentRequest, AgentResponse } from "./protocol";

function flowSample(values: Record<string, number[]>): Sample {
  const names = Object.keys(values);
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: values[names[0]].length,
    channels: names.map((name, index) => ({ index, name, marker: name.startsWith("FL") ? "CD4" : null, bits: 32, range: 262144 })),
    keywords: {}, columns: names.map((name) => Float32Array.from(values[name])), spillover: null, instrument: "flow",
  };
  const sample = new Sample(fcs);
  for (let idx = 0; idx < sample.channels.length; idx++) if (sample.isScatterAxis(idx)) sample.setScatterScale(idx, "linear");
  return sample;
}

function fixture(shared: boolean) {
  // D1: CD4 (FL1-A) 0,100,…,19900. D2: CD4 1000…1099.
  const d1 = flowSample({ "FSC-A": Array.from({ length: 200 }, (_, i) => i * 10), "FL1-A": Array.from({ length: 200 }, (_, i) => i * 100) });
  const d2 = flowSample({ "FSC-A": Array.from({ length: 100 }, (_, i) => i), "FL1-A": Array.from({ length: 100 }, (_, i) => 1000 + i) });
  if (shared) {
    // Both files on the workspace's scale registry, as the app attaches them.
    const scales = new ChannelScales();
    d1.attachChannelScales(scales);
    d2.attachChannelScales(scales);
  }
  let state: CoreState = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 200 });
  const entries = [
    { id: "D1", name: "D1.fcs", sample: d1, viewed: true, checked: true, metadata: {} },
    { id: "D2", name: "D2.fcs", sample: d2, viewed: false, checked: true, metadata: {} },
  ];
  const adapter: AgentAdapter = {
    info: () => ({ app: "GateLab", version: "test", host: "browser", workspaceName: null }),
    state: () => state,
    samples: (): AgentSampleView[] => entries.map((e) => ({ ...e, hierarchyId: state.active_hierarchy_id, gating: () => recomputeGating(e.sample, state) })),
    dispatch: (action: Action) => { state = coreReducer(state, action); },
    settled: async () => {},
    view: () => ({ populationId: state.root_population_id, sampleId: "D1", x: "CD4", y: "FSC-A", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {},
    setAxisRange: () => {},
    render: async () => ({ png: "", width: 1, height: 1 }),
    workspaceJson: () => "{}",
    fit: () => {}, clearPan: () => {}, reload: () => {},
    // As the app's key: the editing owners of the drawn gates, which a cofactor does not change.
    editTargetKey: () => "{}",
  };
  const handler = createAgentHandler(adapter);
  let n = 0;
  const send = (method: AgentRequest["method"], params?: unknown): Promise<AgentResponse> => handler.handle({ kind: "request", id: `r${++n}`, method, params });
  const call = async <T,>(method: AgentRequest["method"], params?: unknown): Promise<T> => {
    const response = await send(method, params);
    if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`);
    return response.result as T;
  };
  for (const s of [d1, d2]) {
    const idx = s.index("CD4")!;
    s.setFluorScale(idx, "arcsinh");
    s.setFluorCofactor(idx, 10);
  }
  return { send, call, getState: () => state, d1, d2 };
}

const command = (root: string) => ({ type: "createRange", name: "CD4 low", parentId: root, x: "CD4", y: "FSC-A", space: "display", xBounds: [0, 2], yBounds: [null, null] });
const counts = (pops: { name: string; counts: { n: number | null }[] }[]) => pops.find((p) => p.name === "CD4 low")!.counts.map((c) => c.n);

describe.each([
  ["each file's own cofactor", false],
  ["the workspace scale registry", true],
])("the agent revision and a cofactor change, with %s", (_label, shared) => {
  it("with the scale unchanged, apply at the previewed revision selects the previewed events", async () => {
    const { call, getState } = fixture(shared);
    const root = getState().root_population_id!;
    const rev = (await call<AgentDescribe>("describe")).revision;
    const preview = await call<AgentPreview>("preview", { command: command(root) });
    expect((await call<AgentDescribe>("describe")).revision).toBe(rev);
    const applied = await call<AgentApplied>("apply", { command: command(root), rationale: "test", expectedRevision: rev });
    expect(counts(applied.populations)).toEqual(counts(preview.populations));
    expect(counts(applied.populations)).toEqual([1, 0]);
  });

  it("a cofactor change moves the revision, so an apply at the previewed revision is a conflict", async () => {
    const { send, call, getState, d1, d2 } = fixture(shared);
    const root = getState().root_population_id!;
    const rev = (await call<AgentDescribe>("describe")).revision;
    const preview = await call<AgentPreview>("preview", { command: command(root) });
    expect(counts(preview.populations)).toEqual([1, 0]);

    // The Scales control: the cofactor on every file changes from 10 to 1000.
    for (const s of [d1, d2]) s.setFluorCofactor(s.index("CD4")!, 1000);

    const describedAfter = (await call<AgentDescribe>("describe")).revision;
    expect(describedAfter).not.toBe(rev);
    const response = await send("apply", { command: command(root), rationale: "test", expectedRevision: rev });
    expect(response.result).toBeUndefined();
    expect(response.error).toMatchObject({ code: "conflict", revision: describedAfter });
    expect(getState().gate_order).toEqual([]);

    // Previewed again at the new revision, the command applies and selects what it previewed.
    const again = await call<AgentPreview>("preview", { command: command(root) });
    const applied = await call<AgentApplied>("apply", { command: command(root), rationale: "test", expectedRevision: describedAfter });
    expect(counts(applied.populations)).toEqual(counts(again.populations));
    expect(counts(applied.populations)).toEqual([37, 100]);
  });
});
