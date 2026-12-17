// sessionFromWorkspace feeds the file open, Revert (which opens the checkpoint as a file) and the
// hosted restore. Each gives a workspace of legacy CyTOF gates their files' transforms, with a copy
// for each file at another cofactor, and no membership changes (gating/cytofGateTransforms.ts).
// Synthetic files only: donors D1/D2/D3, groups treated/control.

import { describe, expect, it } from "vitest";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import {
  cytofSample,
  differingEvents,
  fileTree,
  legacyTree,
  masksByPath,
} from "../gating/cytofGateTransforms.fixture";
import { sessionFromWorkspace, type OpenedWorkspace, type SessionSource } from "./workspaceSession";

function workspace(): OpenedWorkspace {
  const t = legacyTree();
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "ws-cytof",
    activeSample: 0,
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    samples: [1, 2, 3].map((d, i) => ({
      sampleId: `file-D${d}`, fileName: `D${d}.fcs`, dataPath: `data/${i}_D${d}.fcs`, logicleW: {}, compensationOn: false,
      instrumentMode: "cytof", cytofCofactor: d === 2 ? 10 : 5, metadata: { condition: d === 1 ? "treated" : "control" },
    })),
    scales: { globalScales: {}, lockBetweenFiles: true },
    display: { xChannel: "Nd142Di", yChannel: "Nd144Di", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
    gating: {
      ...t,
      active_population_id: t.root_population_id,
      selected_gate_id: null,
      hierarchies: [{ id: "main", name: "Main" }],
      active_hierarchy_id: "main",
      stored_hierarchies: [],
      perFileHierarchies: true,
    },
    populationMetadata: { live: { note: "kept" } },
  } as unknown as OpenedWorkspace;
}

const entries = () => [1, 2, 3].map((d) => ({ id: `file-D${d}`, name: `D${d}.fcs`, sample: cytofSample(d, d === 2 ? 10 : 5) }));
const IDENTITY = { workspaceId: "ws-cytof", wsHandle: null, driveTarget: null, wsName: "D.gatelab", wsStorage: "reference" as const };
const SOURCES: [string, SessionSource][] = [
  ["file open and Revert", { kind: "file", metadata: {}, divisionProfiles: {}, fileHierarchies: {}, fileGroups: {}, currentKey: (key) => key }],
  ["hosted restore", { kind: "hosted", hostMetadata: {}, hostColumns: [] }],
];

describe("sessionFromWorkspace on a workspace of legacy CyTOF gates", () => {
  for (const [label, from] of SOURCES) {
    it(`${label}: records the transforms, copies the tree for the file at another cofactor, and counts as before`, () => {
      const loaded = entries();
      const ws = workspace();
      const legacy: CoreState = coreReducer(initialCoreState(), {
        type: "loadWorkspace", ...ws.gating, stored_hierarchies: [], file_hierarchies: {}, groups: [], file_groups: {},
      } as never);
      const { session, load } = sessionFromWorkspace(ws, loaded, { activeIdx: 0, identity: IDENTITY, from });
      const opened = coreReducer(initialCoreState(), load);
      const copy = opened.hierarchies.find((h) => h.owner_sample_id === "file-D2")!;
      expect(copy).toMatchObject({ name: "D2.fcs · Main", source_hierarchy_id: "main" });
      expect(opened.file_hierarchies).toEqual({ "file-D2": copy.id });
      expect(session.transformCopiesNote).toBe("D2.fcs is shown at another arcsinh cofactor than the other files, so it now has its own copy of Live, Blob, Quad and Mixed, read at its own cofactor; no count changes.");
      // The copy's populations carry the tree's population metadata.
      const copiedLive = Object.values(opened.stored_hierarchies[copy.id].populations).find((p) => p.name === "Live")!;
      expect(session.populationMetadata[copiedLive.population_id]).toEqual({ note: "kept" });
      expect(session.populationMetadata.live).toEqual({ note: "kept" });
      for (const { id, name, sample } of loaded) {
        const was = masksByPath(sample, fileTree(legacy, id));
        const now = masksByPath(sample, fileTree(opened, id));
        for (const [path, mask] of was) expect(differingEvents(mask, now.get(path)), `${name} ${path}`).toEqual([]);
      }
    });
  }

  it("says nothing and changes nothing on a workspace saved after the migration", () => {
    const loaded = entries();
    const first = sessionFromWorkspace(workspace(), loaded, { activeIdx: 0, identity: IDENTITY, from: SOURCES[0][1] });
    const state = coreReducer(initialCoreState(), first.load);
    const ws = workspace() as unknown as { gating: Record<string, unknown>; samples: { hierarchyId?: string }[] };
    ws.gating = { ...ws.gating, gates: state.gates, hierarchies: state.hierarchies, stored_hierarchies: Object.values(state.stored_hierarchies) };
    ws.samples[1].hierarchyId = state.file_hierarchies["file-D2"];
    const again = sessionFromWorkspace(ws as unknown as OpenedWorkspace, loaded, {
      activeIdx: 0, identity: IDENTITY,
      from: { ...(SOURCES[0][1] as Extract<SessionSource, { kind: "file" }>), fileHierarchies: { "file-D2": state.file_hierarchies["file-D2"] } },
    });
    expect(again.session.transformCopiesNote).toBeNull();
    expect(again.load.hierarchies).toHaveLength(2);
    expect(again.load.gates).toBe(ws.gating.gates);
  });
});
