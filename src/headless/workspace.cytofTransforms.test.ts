// @vitest-environment jsdom
// The headless reader gives a workspace's legacy CyTOF gates their files' transforms as the app's
// open does (gating/cytofGateTransforms.ts), with a copy for a file at another cofactor, and every
// file counts as before, event by event. One file's cofactor is the one a Gating-ML import at
// another cofactor set before COMP-2's fix, the case that mixed cofactors in one tree. Synthetic
// files only (D1/D2/D3).

import { describe, expect, it } from "vitest";
import { packWorkspace, type WorkspaceFile } from "../engine/workspace";
import { exportGatingML } from "../engine/gatingmlExport";
import type { Gate } from "../engine/models";
import { coreReducer, initialCoreState } from "../store";
import { restoreStoredHierarchy } from "../workflows/workspaceSession";
import { cytofFcsBytes, cytofSample, differingEvents, fileTree, legacyTree, masksByPath } from "../gating/cytofGateTransforms.fixture";
import { importGatingOnto, openFcs } from "./headless";
import { openWorkspace, openWorkspaceState } from "./workspace";

/** The legacy tree as a Gating-ML file written from a file shown at `cofactor`. */
function gatingMlAt(cofactor: number): string {
  const t = legacyTree("gml-");
  return exportGatingML({ ...t, sample: cytofSample(3, cofactor), timestamp: "2026-12-15T00:00:00Z" });
}

function workspace(cofactors: number[], imported?: { gates: Record<string, Gate>; gate_order: string[]; populations: WorkspaceFile["gating"]["populations"]; root_population_id: string }): WorkspaceFile {
  const t = legacyTree();
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "ws-headless-cytof",
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    samples: cofactors.map((cofactor, i) => ({
      sampleId: `file-D${i + 1}`, fileName: `D${i + 1}.fcs`, dataPath: `data/${i}_D${i + 1}.fcs`, logicleW: {}, compensationOn: false,
      instrumentMode: "cytof", cytofCofactor: cofactor, hierarchyId: "main",
    })),
    activeSample: 0,
    gating: {
      ...t,
      active_population_id: t.root_population_id,
      selected_gate_id: null,
      hierarchies: [{ id: "main", name: "Main" }, ...(imported ? [{ id: "imported", name: "Imported" }] : [])],
      active_hierarchy_id: "main",
      stored_hierarchies: imported ? [{ id: "imported", name: "Imported", ...imported, active_population_id: null }] : [],
      perFileHierarchies: true,
    },
    scales: { globalScales: {} },
    display: { xChannel: "Nd142Di", yChannel: "Nd144Di", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
  } as WorkspaceFile;
}

const bundle = (ws: WorkspaceFile) => packWorkspace(ws, Object.fromEntries(ws.samples.map((s, i) => [s.dataPath, cytofFcsBytes(i + 1)])));

/** What each file counted before: the saved gating loaded with no migration, on the opened samples. */
async function compareWithLegacy(ws: WorkspaceFile) {
  const opened = await openWorkspaceState(bundle(ws), "D.gatelab", []);
  const legacy = coreReducer(initialCoreState(), {
    type: "loadWorkspace", ...ws.gating,
    stored_hierarchies: ws.gating.stored_hierarchies?.map((h) => restoreStoredHierarchy(h, ws.gating.gates)),
    file_hierarchies: Object.fromEntries(ws.samples.map((s) => [s.sampleId!, s.hierarchyId!])),
    groups: [], file_groups: {},
  });
  opened.samples.forEach((sample, index) => {
    const id = opened.fileIds[index];
    const was = masksByPath(sample, fileTree(legacy, id));
    const now = masksByPath(sample, fileTree(opened.state, id));
    expect([...now.keys()]).toEqual([...was.keys()]);
    for (const [path, mask] of was) expect(differingEvents(mask, now.get(path)), `${id} ${path}`).toEqual([]);
  });
  return opened;
}

describe("headless reader, legacy CyTOF gates", () => {
  it("records the shared cofactor and counts as before", async () => {
    const opened = await compareWithLegacy(workspace([5, 5, 5]));
    expect(opened.state.hierarchies.map((h) => h.id)).toEqual(["main"]);
    expect(opened.state.gates["g-live"].transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor: 5 }, Nd144Di: { kind: "asinh", cofactor: 5 } });
    expect(opened.notes).toEqual([]);
  });

  it("after a Gating-ML import at another cofactor, gives that file its own copy and counts as before", async () => {
    // A Gating-ML import set D3's cofactor to the one the file was written at (10) until COMP-2's
    // fix, and workspaces saved then record it; the import now leaves the file's own.
    const d3 = openFcs(cytofFcsBytes(3), "D3.fcs", { instrument: "cytof" });
    const imported = importGatingOnto(d3, "D3.fcs", gatingMlAt(10), "gates.xml");
    expect(d3.arcsinhCofactor).toBe(5);
    const ws = workspace([5, 5, 10], imported.tree);
    const opened = await compareWithLegacy(ws);
    expect(opened.samples.map((s) => s.arcsinhCofactor)).toEqual([5, 5, 10]);
    const copy = opened.state.hierarchies.find((h) => h.owner_sample_id === "file-D3")!;
    expect(copy).toMatchObject({ name: "D3.fcs · Main", source_hierarchy_id: "main" });
    expect(opened.state.file_hierarchies["file-D3"]).toBe(copy.id);
    expect(opened.notes).toContain("D3.fcs is shown at another arcsinh cofactor than the other files, so it now has its own copy of Live, Blob, Quad and Mixed, read at its own cofactor; no count changes.");
    // The imported gates carried their transforms already, and are left as they were.
    expect(opened.state.stored_hierarchies.imported.gates).toEqual(imported.tree.gates);
    // openWorkspace gates D3 under its copy.
    const gated = await openWorkspace(bundle(ws), "D.gatelab", []);
    expect(gated.map((g) => g.hierarchy)).toEqual(["Main", "Main", "D3.fcs · Main"]);
  });

  it("gives the copy the same tree, population and gate ids on every open of the same workspace", async () => {
    // A host keeps what an open counted by id (GateLabR's memberships) and opens the workspace
    // again after writing it: random ids put the copy's populations under other ids each time.
    const d3 = openFcs(cytofFcsBytes(3), "D3.fcs", { instrument: "cytof" });
    const imported = importGatingOnto(d3, "D3.fcs", gatingMlAt(10), "gates.xml");
    // The import leaves D3's own cofactor (COMP-2); the workspace records the 10 saved before that fix.
    const ws = workspace([5, 5, 10], imported.tree);
    const ids = async (opened: WorkspaceFile = ws, d3 = "file-D3") => {
      const { state } = await openWorkspaceState(bundle(opened), "D.gatelab", []);
      const copy = state.hierarchies.find((h) => h.owner_sample_id === d3)!;
      const stored = state.stored_hierarchies[copy.id];
      return { copy: copy.id, populations: Object.keys(stored.populations).sort(), gates: Object.keys(stored.gates).sort(), root: stored.root_population_id };
    };
    const first = await ids();
    expect(await ids()).toEqual(first);
    // The same with sample ids of another writer's own, the files in the same order (as GateLabR
    // writes a workspace it read).
    const renamed = { ...ws, samples: ws.samples.map((s, i) => ({ ...s, sampleId: `r-${i}` })) } as WorkspaceFile;
    expect(await ids(renamed, "r-2")).toEqual(first);
    // Fresh ids all the same: none is one of the tree it copies.
    expect(first.copy).not.toBe("main");
    for (const id of first.populations) expect(ws.gating.populations[id]).toBeUndefined();
    for (const id of first.gates) expect(ws.gating.gates[id]).toBeUndefined();
    expect(first.copy).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
