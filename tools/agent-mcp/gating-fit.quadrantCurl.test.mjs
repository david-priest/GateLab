// A gating fit stops accepting candidates once a native edit changes the membership of the live
// tree. Bending a quadrant's arm (setQuadrantCurl) changes Q2's events, so the gate description the
// fit compares against its baseline has to carry the bend. Synthetic data, the real reducer.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sample } from "../../src/engine/sample.ts";
import { coreReducer, initialCoreState, recomputeGating } from "../../src/store.ts";
import { createAgentHandler } from "../../src/agent/handler.ts";
import { createGatingFit } from "./gating-fit.mjs";

function flowSample(values) {
  const names = Object.keys(values);
  const sample = new Sample({
    version: "FCS3.1", nEvents: values[names[0]].length,
    channels: names.map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    keywords: {}, columns: names.map((name) => Float32Array.from(values[name])), spillover: null, instrument: "flow",
  });
  for (let idx = 0; idx < sample.channels.length; idx++) if (sample.isScatterAxis(idx)) sample.setScatterScale(idx, "linear");
  return sample;
}

async function setUp() {
  // D1: FSC-A 0,10,…,1990; SSC-A reversed. D2: FSC-A 0…99, SSC-A 500.
  const d1 = flowSample({ "FSC-A": Array.from({ length: 200 }, (_, i) => i * 10), "SSC-A": Array.from({ length: 200 }, (_, i) => (199 - i) * 10) });
  const d2 = flowSample({ "FSC-A": Array.from({ length: 100 }, (_, i) => i), "SSC-A": Array.from({ length: 100 }, () => 500) });
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 200 });
  let task = null;
  const entries = [
    { id: "D1", name: "D1.fcs", sample: d1, viewed: true, checked: true, metadata: {} },
    { id: "D2", name: "D2.fcs", sample: d2, viewed: false, checked: true, metadata: {} },
  ];
  const dispatch = (action) => { state = coreReducer(state, action); };
  const handler = createAgentHandler({
    info: () => ({ app: "GateLab", version: "test", host: "browser", workspaceName: null }),
    state: () => state,
    samples: () => entries.map((e) => ({ ...e, hierarchyId: state.active_hierarchy_id, gating: () => recomputeGating(e.sample, state) })),
    dispatch, settled: async () => {},
    view: () => ({ populationId: state.active_population_id, sampleId: "D1", x: "FSC-A", y: "SSC-A", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {}, setAxisRange: () => {}, render: async () => ({ png: "", width: 1, height: 1 }),
    workspaceJson: () => "{}", fit: () => {}, clearPan: () => {}, reload: () => {},
    gatingTask: () => task, setGatingTask: async (next) => { task = next; },
  });
  let n = 0;
  const relay = {
    call: async (method, params) => {
      const response = await handler.handle({ kind: "request", id: `r${++n}`, method, params });
      if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`);
      return response.result;
    },
  };
  const root = state.root_population_id;
  const applied = await relay.call("apply", {
    command: { type: "createQuadrant", name: "Q", names: ["Q1", "Q2", "Q3", "Q4"], parentId: root, x: "FSC-A", y: "SSC-A", space: "display", center: [500, 500] },
    rationale: "the user's quadrant",
  });
  const gateId = applied.created.gateIds[0];
  const q2 = applied.populations.find((p) => p.name === "Q2");
  const fit = createGatingFit(relay);
  const tool = (name) => fit.tools.find((t) => t.name === name);
  await tool("gatelab_fit_start").run({
    mode: "population", target: "cells above SSC 1000 in Q2", budget: 5, trainingSampleIds: ["D1"],
    historyPath: join(mkdtempSync(join(tmpdir(), "gatelab-fit-curl-")), "fit.jsonl"),
  });
  const candidate = () => tool("gatelab_fit_candidate").run({
    rationale: "SSC high within Q2",
    steps: [{ key: "hi", command: { type: "createRange", name: "SSC high", parentId: q2.id, x: "FSC-A", y: "SSC-A", space: "display", xBounds: [null, null], yBounds: [1000, null] } }],
    targets: { target: "@hi.population" },
  });
  const described = () => relay.call("describe");
  const q2Count = async () => (await described()).populations.find((p) => p.id === q2.id).counts.map((c) => c.n);
  return { candidate, dispatch, gateId, q2, q2Count, described };
}

describe("a quadrant bend ends a gating fit", () => {
  it("selecting a population leaves the fit open", async () => {
    const { candidate, dispatch, q2 } = await setUp();
    await candidate();
    dispatch({ type: "setActivePopulation", popId: q2.id });
    await expect(candidate()).resolves.toBeTruthy();
  });

  it("moving the quadrant centre refuses the next candidate", async () => {
    const { candidate, dispatch, gateId } = await setUp();
    await candidate();
    dispatch({ type: "moveQuadrantCenter", gateId, center: [600, 600] });
    await expect(candidate()).rejects.toThrow(/changed/);
  });

  it("bending Q2's horizontal arm changes Q2, shows in describe and refuses the next candidate", async () => {
    const { candidate, dispatch, gateId, q2Count, described } = await setUp();
    await candidate();
    expect(await q2Count()).toEqual([100, 0]);
    expect((await described()).gates.find((g) => g.id === gateId).curl).toBeUndefined();
    // A native arm edit: slope 1 on the horizontal arm.
    dispatch({ type: "setQuadrantCurl", gateId, curl: { power: 1, kx: 1, ky: 0 } });
    expect(await q2Count()).toEqual([50, 0]);
    expect((await described()).gates.find((g) => g.id === gateId).curl).toEqual({ power: 1, kx: 1, ky: 0 });
    await expect(candidate()).rejects.toThrow(/changed/);
  });
});
