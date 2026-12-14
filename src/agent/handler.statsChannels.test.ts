// gatelab_stats over samples whose panels differ: a channel named is checked on every sample read,
// not only the first, and a sample without it is refused, as gatelab_distribution refuses it.
// Before, the sample was skipped while its events still counted in n, so a pooled median was one
// file's over both files' n. With no channels named, the medians are of the channels every sample
// holds.
//
// Synthetic flow data: D1 has FSC-A and CD4, D2 has FSC-A and CD8; every channel holds 1..10 and
// FSC-A is drawn linear.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import { coreReducer, initialCoreState, recomputeGating, type CoreState } from "../store";
import { createAgentHandler, type AgentAdapter } from "./handler";
import type { AgentRequest, AgentResponse, AgentStats } from "./protocol";

function flowSample(columns: Record<string, number[]>): Sample {
  const names = Object.keys(columns);
  const sample = new Sample({
    version: "FCS3.1", nEvents: columns[names[0]].length, instrument: "flow", keywords: {}, spillover: null,
    channels: names.map((name, index) => ({ index, name, marker: null, bits: 32, range: 1024 })),
    columns: names.map((name) => Float32Array.from(columns[name])),
  });
  for (let idx = 0; idx < sample.channels.length; idx++) if (sample.isScatterAxis(idx)) sample.setScatterScale(idx, "linear");
  return sample;
}

function fixture() {
  const ramp = Array.from({ length: 10 }, (_, i) => i + 1);
  const entries = [
    { id: "D1", sample: flowSample({ "FSC-A": ramp, CD4: ramp }) },
    { id: "D2", sample: flowSample({ "FSC-A": ramp, CD8: ramp }) },
  ];
  let state: CoreState = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 10 });
  const adapter: AgentAdapter = {
    info: () => ({ app: "GateLab", version: "test", host: "browser", workspaceName: null }),
    state: () => state,
    samples: () => entries.map((e) => ({ id: e.id, name: `${e.id}.fcs`, sample: e.sample, viewed: e.id === "D1", checked: true, metadata: {}, hierarchyId: state.active_hierarchy_id, gating: () => recomputeGating(e.sample, state) })),
    dispatch: (action) => { state = coreReducer(state, action); },
    settled: async () => {},
    view: () => ({ populationId: state.root_population_id, sampleId: "D1", x: "FSC-A", y: "CD4", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {}, setAxisRange: () => {}, render: async () => ({ png: "", width: 1, height: 1 }),
    workspaceJson: () => "{}", fit: () => {}, clearPan: () => {}, reload: () => {},
  };
  const handler = createAgentHandler(adapter);
  let n = 0;
  return (method: AgentRequest["method"], params?: unknown): Promise<AgentResponse> => handler.handle({ kind: "request", id: `r${++n}`, method, params });
}

describe("gatelab_stats on a channel a sample read lacks", () => {
  it("a pooled CD4 over D1 and D2 is refused, naming D2, as the distribution is", async () => {
    const call = fixture();
    const distribution = await call("distribution", { x: "CD4", pooled: true, sampleIds: ["D1", "D2"] });
    expect(distribution.error?.message).toMatch(/Unknown channel “CD4”/);
    const stats = await call("stats", { channels: ["CD4"], pooled: true, sampleIds: ["D1", "D2"] });
    expect(stats.result).toBeUndefined();
    expect(stats.error?.message).toBe("Unknown channel “CD4” in sample “D2”.");
  });

  it("per-sample series and a threshold on a channel the first sample lacks are refused too", async () => {
    const call = fixture();
    expect((await call("stats", { channels: ["CD4"], sampleIds: ["D1", "D2"] })).error?.message).toBe("Unknown channel “CD4” in sample “D2”.");
    expect((await call("stats", { channels: ["FSC-A"], thresholds: { CD8: 5 }, sampleIds: ["D1", "D2"] })).error?.message).toBe("Unknown channel “CD8” in sample “D1”.");
  });

  it("with no channels named, a pooled read gives the medians of the channels both samples hold", async () => {
    const call = fixture();
    const r = await call("stats", { pooled: true, sampleIds: ["D1", "D2"] });
    const row = (r.result as AgentStats).populations[0];
    // Hand count: 10 events in each file; FSC-A 1..10 twice, linear, median 5.5.
    expect(row.n).toBe(20);
    expect(Object.keys(row.medians)).toEqual(["FSC-A"]);
    expect(row.medians["FSC-A"]).toBe(5.5);
  });

  it("a sample that holds the channel is read as before", async () => {
    const call = fixture();
    const r = await call("stats", { channels: ["CD4"], sampleIds: ["D1"] });
    const row = (r.result as AgentStats).populations[0];
    expect(row.n).toBe(10);
    expect(row.medians.CD4).not.toBeNull();
  });
});
