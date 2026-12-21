// HEAD-4 (second code review, 2026-12-12). gatelab_stats pooled over samples whose panels differ
// must refuse a channel one sample lacks, as gatelab_distribution does, rather than report the
// median of the sample that has it over both samples' event count.
//
// Synthetic flow data: D1 has FSC-A and CD4 (values 1..10), D2 has FSC-A and CD8 only.

import { describe, expect, it } from "vitest";
import { Sample } from "../../engine/sample";
import { coreReducer, initialCoreState, recomputeGating, type CoreState } from "../../store";
import { createAgentHandler, type AgentAdapter } from "../../agent/handler";
import type { AgentRequest, AgentResponse, AgentStats } from "../../agent/protocol";

function flowSample(columns: Record<string, number[]>): Sample {
  const names = Object.keys(columns);
  return new Sample({
    version: "FCS3.1", nEvents: columns[names[0]].length, instrument: "flow", keywords: {}, spillover: null,
    channels: names.map((name, index) => ({ index, name, marker: null, bits: 32, range: 1024 })),
    columns: names.map((name) => Float32Array.from(columns[name])),
  });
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

describe("HEAD-4 pooled agent statistics on a channel one sample lacks", () => {
  it("a pooled agent statistic on a channel one file lacks is refused rather than taking one file's median over both files' events [HEAD-4]", async () => {
    const call = fixture();
    const r = await call("stats", { channels: ["CD4"], pooled: true, sampleIds: ["D1", "D2"] });
    const row = (r.result as AgentStats | undefined)?.populations[0];
    expect(row ? { n: row.n, median: row.medians.CD4 } : null).toBeNull();
    expect(r.error?.message).toMatch(/Unknown channel “CD4”.*D2/);
  });
});
