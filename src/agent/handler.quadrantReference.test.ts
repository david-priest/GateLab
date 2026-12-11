// A quadrant population's reference as describe and apply return it ({gateId, include, quadrant})
// passed back into definePopulation selects that quadrant, not Q1; a bare reference to a quadrant
// gate, which the engine would read as Q1, is refused.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { coreReducer, initialCoreState, recomputeGating, type Action, type CoreState } from "../store";
import { createAgentHandler, type AgentAdapter, type AgentSampleView } from "./handler";
import type { AgentApplied, AgentRequest, AgentResponse } from "./protocol";

function flowSample(values: Record<string, number[]>): Sample {
  const names = Object.keys(values);
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: values[names[0]].length,
    channels: names.map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    keywords: {}, columns: names.map((name) => Float32Array.from(values[name])), spillover: null, instrument: "flow",
  };
  const sample = new Sample(fcs);
  for (let idx = 0; idx < sample.channels.length; idx++) if (sample.isScatterAxis(idx)) sample.setScatterScale(idx, "linear");
  return sample;
}

function fixture() {
  // D1: FSC-A 0,10,…,1990; SSC-A reversed. D2: FSC-A 0…99, SSC-A 500.
  const d1 = flowSample({ "FSC-A": Array.from({ length: 200 }, (_, i) => i * 10), "SSC-A": Array.from({ length: 200 }, (_, i) => (199 - i) * 10) });
  const d2 = flowSample({ "FSC-A": Array.from({ length: 100 }, (_, i) => i), "SSC-A": Array.from({ length: 100 }, () => 500) });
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
    view: () => ({ populationId: state.root_population_id, sampleId: "D1", x: "FSC-A", y: "SSC-A", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {},
    setAxisRange: () => {},
    render: async () => ({ png: "", width: 1, height: 1 }),
    workspaceJson: () => "{}",
    fit: () => {}, clearPan: () => {}, reload: () => {},
  };
  const handler = createAgentHandler(adapter);
  let n = 0;
  const send = (method: AgentRequest["method"], params?: unknown): Promise<AgentResponse> => handler.handle({ kind: "request", id: `r${++n}`, method, params });
  const call = async <T,>(method: AgentRequest["method"], params?: unknown): Promise<T> => {
    const response = await send(method, params);
    if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`);
    return response.result as T;
  };
  return { send, call, getState: () => state };
}

async function withQuadrant() {
  const f = fixture();
  const root = f.getState().root_population_id!;
  const applied = await f.call<AgentApplied>("apply", {
    command: { type: "createQuadrant", name: "Q", names: ["Q1", "Q2", "Q3", "Q4"], parentId: root, x: "FSC-A", y: "SSC-A", space: "display", center: [500, 500] },
    rationale: "test",
  });
  const counts = (name: string, pops = applied.populations) => pops.find((p) => p.name === name)!.counts.map((c) => c.n);
  return { ...f, root, applied, counts, gateId: applied.created.gateIds[0] };
}

describe("a quadrant reference in definePopulation", () => {
  it("each returned reference, and its complement, selects that quadrant's events", async () => {
    const { call, root, applied, counts, gateId } = await withQuadrant();
    // D1: Q1 = i<50, Q2 = 50<=i<=149, Q3 = i>=150; D2: every event is Q1 (FSC < 500, SSC = 500).
    expect(["Q1", "Q2", "Q3", "Q4"].map((name) => counts(name))).toEqual([[50, 100], [100, 0], [50, 0], [0, 0]]);
    for (const [index, name] of ["Q1", "Q2", "Q3", "Q4"].entries()) {
      const returned = applied.populations.find((p) => p.name === name)!;
      expect(returned.gates).toEqual([{ gateId, include: true, quadrant: index + 1 }]);
      const again = await call<AgentApplied>("apply", { command: { type: "definePopulation", name: `${name} again`, parentId: root, gates: returned.gates }, rationale: "test" });
      expect(counts(`${name} again`, again.populations)).toEqual(counts(name));
      expect(again.populations.find((p) => p.name === `${name} again`)!.gates).toEqual(returned.gates);
      const not = await call<AgentApplied>("apply", { command: { type: "definePopulation", name: `not ${name}`, parentId: root, gates: [{ ...returned.gates[0], include: false }] }, rationale: "test" });
      expect(counts(`not ${name}`, not.populations)).toEqual(counts(name).map((n, i) => [200, 100][i] - n!));
    }
  });

  it("refuses a bare quadrant reference, a quadrant out of range, and a quadrant on another gate", async () => {
    const { send, call, root, gateId, getState } = await withQuadrant();
    const range = await call<AgentApplied>("apply", {
      command: { type: "createRange", name: "FSC high", parentId: root, x: "FSC-A", y: "SSC-A", space: "display", xBounds: [1000, null], yBounds: [null, null] },
      rationale: "test",
    });
    const rangeId = range.created.gateIds[0];
    const before = Object.keys(getState().populations).length;
    const refusal = async (gates: unknown) => (await send("apply", { command: { type: "definePopulation", name: "P", parentId: root, gates }, rationale: "test" })).error;
    expect(await refusal([{ gateId, include: true }])).toMatchObject({ code: "refused", message: expect.stringMatching(/quadrant gate; name its quadrant/) });
    for (const quadrant of [0, 5, 2.5, "2", null]) {
      expect(await refusal([{ gateId, include: true, quadrant }])).toMatchObject({ code: "refused", message: expect.stringMatching(/quadrant must be 1, 2, 3 or 4/) });
    }
    expect(await refusal([{ gateId: rangeId, include: true, quadrant: 1 }])).toMatchObject({ code: "refused", message: expect.stringMatching(/not a quadrant gate/) });
    expect(Object.keys(getState().populations).length).toBe(before);
    // The quadrant ANDed with an ordinary gate: Q2 within FSC ≥ 1000 is D1's 1000 ≤ FSC ≤ 1490.
    const both = await call<AgentApplied>("apply", { command: { type: "definePopulation", name: "Q2 high", parentId: root, gates: [{ gateId, include: true, quadrant: 2 }, { gateId: rangeId, include: true }] }, rationale: "test" });
    expect(both.populations.find((p) => p.name === "Q2 high")!.counts.map((c) => c.n)).toEqual([50, 0]);
  });
});
