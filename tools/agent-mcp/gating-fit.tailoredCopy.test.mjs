// A gating search ends when an edit to a training file's own copy of the tree (a tailored gate,
// editGateIn, as a drag on that file's version does) changes what its candidates are scored on.
// describe lists only the live tree's gates, so the fit also compares every population's count on
// every file. Synthetic flow data, the real reducer.
//
// D1 (viewed) and D2: FSC-A 0..9. Tree: "Parent" = rectangle FSC-A [0, 10), all 10 events of each
// file. D2 gets its own copy of the tree; its Parent is then moved to FSC-A [5, 10), 5 events. The
// candidate is a child of Parent holding FSC-A >= 2.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sample } from "../../src/engine/sample.ts";
import { cloneHierarchyTree } from "../../src/engine/hierarchies.ts";
import { coreReducer, initialCoreState, recomputeGating } from "../../src/store.ts";
import { gatingStateForTree, workspaceHierarchyTrees } from "../../src/host/hostedMemberships.ts";
import { createAgentHandler } from "../../src/agent/handler.ts";
import { createGatingFit } from "./gating-fit.mjs";

function flowSample(fsc) {
  return new Sample({
    version: "FCS3.1", nEvents: fsc.length, instrument: "flow", keywords: {}, spillover: null,
    channels: ["FSC-A", "SSC-A"].map((name, index) => ({ index, name, marker: null, bits: 32, range: 1024 })),
    columns: [Float32Array.from(fsc), Float32Array.from(fsc, () => 1)],
  });
}

async function setUp() {
  const entries = [
    { id: "D1", sample: flowSample(Array.from({ length: 10 }, (_, i) => i)) },
    { id: "D2", sample: flowSample(Array.from({ length: 10 }, (_, i) => i)) },
  ];
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 10 });
  let task = null;
  const handler = createAgentHandler({
    info: () => ({ app: "GateLab", version: "test", host: "browser", workspaceName: null }),
    state: () => state,
    samples: () => entries.map((entry) => {
      const hierarchyId = state.file_hierarchies[entry.id] ?? state.hierarchies[0].id;
      const tree = workspaceHierarchyTrees(state).find((h) => h.id === hierarchyId);
      return {
        id: entry.id, name: `${entry.id}.fcs`, sample: entry.sample, viewed: entry.id === "D1", checked: true, metadata: {}, hierarchyId,
        gating: () => recomputeGating(entry.sample, tree.active ? state : gatingStateForTree(state, tree)),
      };
    }),
    dispatch: (action) => { state = coreReducer(state, action); },
    settled: async () => {},
    view: () => ({ populationId: state.active_population_id, sampleId: "D1", x: "FSC-A", y: "SSC-A", tab: "gating", ranges: { x: null, y: null } }),
    setView: async () => {}, render: async () => ({ png: "", width: 0, height: 0 }),
    workspaceJson: () => null, fit: () => {}, setAxisRange: () => {}, clearPan: () => {}, reload: () => {},
    gatingTask: () => task, setGatingTask: async (next) => { task = next; },
  });
  let seq = 0;
  const relay = {
    call: async (method, params) => {
      const response = await handler.handle({ kind: "request", id: String(++seq), method, params });
      if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`);
      return response.result;
    },
  };
  const applied = await relay.call("apply", { command: {
    type: "createGate", shape: "rectangle", name: "Parent", parentId: state.root_population_id,
    x: "FSC-A", y: "SSC-A", space: "raw", vertices: [[0, 0], [10, 10]],
  }, rationale: "the user's parent" });
  const parentId = applied.created.populationIds[0];
  // D2 gets its own, structure-locked copy of the tree; the shared tree stays live.
  const source = state.active_hierarchy_id;
  const cloned = cloneHierarchyTree(state.populations, state.root_population_id, state.gates, state.gate_order);
  const reverse = (map) => Object.fromEntries(Object.entries(map).map(([a, b]) => [b, a]));
  state = coreReducer(state, { type: "addHierarchyCopies", activeHierarchyId: source, silent: true, assignments: { D2: "D2-copy" }, copies: [{
    id: "D2-copy", name: "D2 only", owner_sample_id: "D2", structure_locked: true, source_hierarchy_id: source,
    source_gate_ids: reverse(cloned.gateIdMap), source_population_ids: reverse(cloned.idMap),
    gates: cloned.gates, gate_order: cloned.gate_order, populations: cloned.populations,
    root_population_id: cloned.root_population_id, active_population_id: cloned.root_population_id, selected_pop_ids: [],
  }] });
  const d2ParentGate = cloned.gateIdMap[applied.created.gateIds[0]];
  const fit = createGatingFit(relay);
  const tool = (name) => fit.tools.find((t) => t.name === name);
  await tool("gatelab_fit_start").run({
    mode: "population", target: "FSC-A at least 2 within Parent", budget: 5, trainingSampleIds: ["D1", "D2"],
    historyPath: join(mkdtempSync(join(tmpdir(), "fit-tailored-")), "fit.jsonl"),
  });
  const candidate = () => tool("gatelab_fit_candidate").run({
    rationale: "FSC-A from 2 within Parent",
    steps: [{ key: "hi", command: { type: "createRange", name: "FSC_high", parentId, x: "FSC-A", y: "SSC-A", space: "raw", xBounds: [2, null], yBounds: [null, null] } }],
    targets: { target: "@hi.population" },
  });
  const parentCounts = async () => (await relay.call("describe")).populations.find((p) => p.id === parentId).counts.map((c) => c.n);
  const d2Count = (result) => result.populations[0].counts.find((c) => c.sampleId === "D2").n;
  const editD2 = () => { state = coreReducer(state, { type: "editGateIn", hierarchyId: "D2-copy", edit: { type: "editGate", gateId: d2ParentGate, vertices: [[5, 0], [10, 10]] } }); };
  return { candidate, parentCounts, d2Count, editD2 };
}

describe("a gating search and a training file's own copy of the tree", () => {
  it("the same candidate twice, with no edit between, is scored on the same gating", async () => {
    const { candidate, d2Count } = await setUp();
    const first = await candidate();
    const second = await candidate();
    // Hand count: D2 FSC-A 2..9 within Parent [0, 10) = 8 events.
    expect([d2Count(first), d2Count(second)]).toEqual([8, 8]);
  });

  it("moving D2's own Parent from 10 to 5 events ends the search", async () => {
    const { candidate, parentCounts, editD2 } = await setUp();
    await candidate();
    expect(await parentCounts()).toEqual([10, 10]);
    editD2();
    // Hand count: D2's Parent is FSC-A 5..9 = 5 events; D1's is unchanged.
    expect(await parentCounts()).toEqual([10, 5]);
    await expect(candidate()).rejects.toThrow(/a file's own copy of it\) changed/);
  });
});
