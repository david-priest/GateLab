// A read-only candidate (proposal) scored on some of the samples must build the gate apply builds,
// from every loaded sample with the viewed one as the reference. With per-file CyTOF cofactors (10
// on D1, 11 on D2) and D1 viewed, a candidate scored on D2 alone took D2's transform for a
// display-space threshold and counted events the applied gate excludes.
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { coreReducer, initialCoreState, recomputeGating, type Action, type CoreState } from "../store";
import { createAgentHandler, type AgentAdapter, type AgentSampleView } from "./handler";
import type { AgentApplied, AgentDescribe, AgentMemberships, AgentRequest, AgentResponse } from "./protocol";

function cytofSample(values: Record<string, number[]>, cofactor: number): Sample {
  const names = Object.keys(values);
  const fcs: FcsFile = {
    version: "FCS3.0", nEvents: values[names[0]].length,
    channels: names.map((name, index) => ({ index, name, marker: name === "Yb176Di" ? "CD4" : name === "Nd145Di" ? "CD3" : null, bits: 32, range: 65536 })),
    keywords: {}, columns: names.map((name) => Float32Array.from(values[name])), spillover: null, instrument: "cytof",
  };
  return new Sample(fcs, { cytofCofactor: cofactor });
}

function fixture() {
  // D1 (viewed, cofactor 10): CD4 0,10,…,1990. D2 (cofactor 11): CD4 1000…1099. CD3 a ramp on both.
  const d1 = cytofSample({ Nd145Di: Array.from({ length: 200 }, (_, i) => i), Yb176Di: Array.from({ length: 200 }, (_, i) => i * 10) }, 10);
  const d2 = cytofSample({ Nd145Di: Array.from({ length: 100 }, (_, i) => i), Yb176Di: Array.from({ length: 100 }, (_, i) => 1000 + i) }, 11);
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
    view: () => ({ populationId: state.root_population_id, sampleId: "D1", x: "CD4", y: "CD3", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {},
    setAxisRange: () => {},
    render: async () => ({ png: "", width: 1, height: 1 }),
    workspaceJson: () => "{}",
    fit: () => {}, clearPan: () => {}, reload: () => {},
  };
  const handler = createAgentHandler(adapter);
  let n = 0;
  const call = async <T,>(method: AgentRequest["method"], params?: unknown): Promise<T> => {
    const response: AgentResponse = await handler.handle({ kind: "request", id: `r${++n}`, method, params });
    if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`);
    return response.result as T;
  };
  return { call, getState: () => state };
}

type Proposed = { populationIds: string[]; describe: AgentDescribe; memberships: AgentMemberships };

/** A population's membership bits per sample, from a proposal's or the live memberships. */
const masksOf = (memberships: AgentMemberships, populationId: string) =>
  Object.fromEntries(memberships.populations.find((p) => p.id === populationId)!.sampleMasks.map((m) => [m.sampleId, m.membershipBitsBase64]));

describe("a candidate and its applied gate use the same transform", () => {
  it("a candidate scored on D2 alone selects the D2 events the applied gate selects", async () => {
    const { call, getState } = fixture();
    const root = getState().root_population_id!;
    expect((await call<AgentDescribe>("describe")).channels.map((c) => c.key)).toEqual(["CD3", "CD4"]);
    const t = Math.asinh(1050 / 11);
    const command = { type: "createRange", name: "CD4 low", parentId: root, x: "CD4", y: "CD3", space: "display", xBounds: [null, t], yBounds: [null, null] };
    const rev = (await call<AgentDescribe>("describe")).revision;
    const countIn = (p: Proposed, sampleId: string) => p.describe.populations.find((q) => q.id === p.populationIds[0])!.counts.find((c) => c.sampleId === sampleId)!.n;

    const onD2 = await call<Proposed>("proposal", { expectedRevision: rev, steps: [{ key: "g", command }], populationIds: ["@g.population"], sampleIds: ["D2"] });
    const onD1 = await call<Proposed>("proposal", { expectedRevision: rev, steps: [{ key: "g", command }], populationIds: ["@g.population"], sampleIds: ["D1"] });
    const onBoth = await call<Proposed>("proposal", { expectedRevision: rev, steps: [{ key: "g", command }], populationIds: ["@g.population"], sampleIds: ["D1", "D2"] });
    const applied = await call<AgentApplied>("apply", { command, rationale: "test", expectedRevision: rev });
    const appliedPopulation = applied.populations.find((p) => p.name === "CD4 low")!;

    // The applied gate is built against D1's cofactor 10: raw cut 10 * 1050 / 11 = 954.5, no D2 event.
    expect(appliedPopulation.counts.map((c) => c.n)).toEqual([96, 0]);
    expect(countIn(onD2, "D2")).toBe(0);
    expect(countIn(onD1, "D1")).toBe(96);
    expect(countIn(onBoth, "D1")).toBe(96);
    expect(countIn(onBoth, "D2")).toBe(0);
    // The same gate, so the training, held-out and applied candidates hold the same events.
    const geometry = (p: { describe: { gates: AgentDescribe["gates"] } } | AgentApplied) =>
      ("describe" in p ? p.describe.gates : p.gates).map(({ type, x, y, space, transforms, vertices, bounds }) => ({ type, x, y, space, transforms, vertices, bounds }));
    expect(geometry(onD2)).toEqual(geometry(applied));
    expect(geometry(onD1)).toEqual(geometry(applied));
    expect(geometry(onBoth)).toEqual(geometry(applied));
    const live = masksOf(await call<AgentMemberships>("memberships", { populationIds: [appliedPopulation.id] }), appliedPopulation.id);
    expect(masksOf(onD2.memberships, onD2.populationIds[0])).toEqual({ D2: live.D2 });
    expect(masksOf(onD1.memberships, onD1.populationIds[0])).toEqual({ D1: live.D1 });
    expect(masksOf(onBoth.memberships, onBoth.populationIds[0])).toEqual(live);
  });
});
