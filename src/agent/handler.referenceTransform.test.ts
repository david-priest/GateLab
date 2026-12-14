// The agent's display-space reads are on the transforms its commands are built on. A display-space
// command records the viewed file's transforms (transformsFor), so with per-file CyTOF cofactors
// an open range edge, a stats threshold and a distribution must read every file through those
// transforms too: otherwise an open edge stops short of another file's high events (HEAD-1), a
// threshold's "positive" is not the fraction the same cut selects, and a pooled histogram mixes
// two transforms under one label (HEAD-2).
//
// Synthetic CyTOF data, the real reducer and engine. D1 (viewed) at cofactor 5, D2 at cofactor 50.
// The threshold t = asinh(50 / 5) on the viewed file's transform is raw 50 on every file.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { coreReducer, initialCoreState, recomputeGating, type Action, type CoreState } from "../store";
import { createAgentHandler, type AgentAdapter, type AgentSampleView } from "./handler";
import type { AgentApplied, AgentDistribution, AgentPreview, AgentRequest, AgentResponse, AgentStats } from "./protocol";

function cytofSample(cd4: number[], cofactor: number): Sample {
  const fcs: FcsFile = {
    version: "FCS3.0", nEvents: cd4.length,
    channels: [
      { index: 0, name: "Nd145Di", marker: "CD3", bits: 32, range: 65536 },
      { index: 1, name: "Yb176Di", marker: "CD4", bits: 32, range: 65536 },
    ],
    keywords: {}, columns: [Float32Array.from(cd4, (_, i) => i), Float32Array.from(cd4)], spillover: null, instrument: "cytof",
  };
  return new Sample(fcs, { cytofCofactor: cofactor });
}

function fixture(d2cd4: number[]) {
  const d1 = cytofSample(Array.from({ length: 100 }, (_, i) => i), 5);
  const d2 = cytofSample(d2cd4, 50);
  let state: CoreState = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 100 });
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
    view: () => ({ populationId: state.root_population_id, sampleId: "D1", x: "CD4", y: "CD3", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {}, setAxisRange: () => {},
    render: async () => ({ png: "", width: 1, height: 1 }),
    workspaceJson: () => "{}", fit: () => {}, clearPan: () => {}, reload: () => {},
  };
  const handler = createAgentHandler(adapter);
  let n = 0;
  const call = async <T,>(method: AgentRequest["method"], params?: unknown): Promise<T> => {
    const response: AgentResponse = await handler.handle({ kind: "request", id: `r${++n}`, method, params });
    if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`);
    return response.result as T;
  };
  return { call, root: () => state.root_population_id!, d1, d2 };
}

const t = Math.asinh(50 / 5);

describe("an open range edge reaches every file's last event on the viewed file's transform", () => {
  it("CD4_positive [t, null] holds D1 raw 50..99 and every D2 event from raw 100 up", async () => {
    // D2: CD4 raw 0, 100, …, 9900 at cofactor 50. Its own display top, asinh(9900 / 50) = 5.98,
    // lies below where raw 9900 sits on cofactor 5, asinh(1980) = 8.28.
    const { call, root, d2 } = fixture(Array.from({ length: 100 }, (_, i) => i * 100));
    const applied = await call<AgentApplied>("apply", {
      command: { type: "createRange", name: "CD4_positive", parentId: root(), x: "CD4", y: "CD3", space: "display", xBounds: [t, null], yBounds: [null, null] },
      rationale: "CD4 above the valley.",
    });
    const gate = applied.gates.find((g) => g.name === "CD4_positive")!;
    expect(gate.transforms?.CD4).toMatchObject({ kind: "asinh", cofactor: 5 });
    expect(d2.transformSpec("CD4")).toMatchObject({ kind: "asinh", cofactor: 50 });
    expect(Math.max(...gate.vertices!.map((v) => v[0]))).toBeGreaterThanOrEqual(Math.asinh(9900 / 5));
    // Hand count: D1 raw 50..99 = 50 events; D2 raw 100..9900 = 99 events.
    const pop = applied.populations.find((p) => p.name === "CD4_positive")!;
    expect(pop.counts.map((c) => [c.sampleId, c.n])).toEqual([["D1", 50], ["D2", 99]]);
  });
});

describe("stats and distributions read every file on the viewed file's transform", () => {
  // D2: CD4 raw 0, 10, …, 990 at cofactor 50; raw >= 50 is 95 of its 100 events.
  const d2cd4 = Array.from({ length: 100 }, (_, i) => i * 10);

  it("a closed range from t holds 95 of D2's events", async () => {
    const { call, root } = fixture(d2cd4);
    const preview = await call<AgentPreview>("preview", {
      command: { type: "createRange", name: "CD4_positive", parentId: root(), x: "CD4", y: "CD3", space: "display", xBounds: [t, Math.asinh(2000 / 5)], yBounds: [-1, 10] },
    });
    expect(preview.populations.find((p) => p.name === "CD4_positive")!.counts.find((c) => c.sampleId === "D2")!.n).toBe(95);
  });

  it("stats on D2 at threshold t reports the fraction that range selects, and the median in the same units", async () => {
    const { call } = fixture(d2cd4);
    const stats = await call<AgentStats>("stats", { sampleIds: ["D2"], channels: ["CD4"], thresholds: { CD4: t } });
    const row = stats.populations[0];
    expect(row.n).toBe(100);
    expect(row.positive?.CD4).toBeCloseTo(0.95, 9);
    // The middle two of 100 events are raw 490 and 500.
    expect(row.medians.CD4).toBeCloseTo((Math.asinh(490 / 5) + Math.asinh(500 / 5)) / 2, 5);
  });

  it("a pooled CD4 distribution labelled cofactor 5 spans D2's top event at asinh(990 / 5)", async () => {
    const { call } = fixture(d2cd4);
    const d = await call<AgentDistribution>("distribution", { x: "CD4", pooled: true, sampleIds: ["D1", "D2"] });
    expect(d.series[0].n).toBe(200);
    expect(d.series[0].x.transform).toMatchObject({ kind: "asinh", cofactor: 5 });
    expect(d.series[0].x.min).toBeCloseTo(0, 9);
    expect(d.series[0].x.max).toBeCloseTo(Math.asinh(990 / 5), 4);
  });

  it("D2's own series is on the viewed file's transform too, so its valleys are thresholds a command can use", async () => {
    const { call } = fixture(d2cd4);
    const d = await call<AgentDistribution>("distribution", { x: "CD4", sampleIds: ["D2"] });
    expect(d.series[0].x.transform).toMatchObject({ kind: "asinh", cofactor: 5 });
    expect(d.series[0].x.max).toBeCloseTo(Math.asinh(990 / 5), 4);
  });
});
