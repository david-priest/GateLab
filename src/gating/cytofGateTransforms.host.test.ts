// What GateLabR reads for each sample after the migration of legacy CyTOF gates
// (gating/cytofGateTransforms.ts), on the GateLab side: the workspace record written to the SCE
// carries the file's own copy with its transform, and the memberships sent with a save (the
// GatingSet host records) are the ones each sample had. GateLabR itself is not run here.
// Synthetic files only (D1/D2/D3).

import { describe, expect, it } from "vitest";
import { fileHierarchyId } from "../engine/hierarchies";
import { buildHostedMemberships, gatingStateForTree, type HierarchyTree } from "../host/hostedMemberships";
import { coreReducer, initialCoreState, recomputeGating, type CoreState } from "../store";
import { workspaceGatingRecord } from "../workspaceRecords";
import { fileGateTransforms, recordLegacyCytofTransforms } from "./cytofGateTransforms";
import { cytofSample, oneTreeLoad } from "./cytofGateTransforms.fixture";

const loaded = [5, 10, 5].map((c, i) => ({ id: `file-D${i + 1}`, name: `D${i + 1}.fcs`, sample: cytofSample(i + 1, c) }));
const legacy = coreReducer(initialCoreState(), oneTreeLoad());
const migrated = coreReducer(initialCoreState(), recordLegacyCytofTransforms(oneTreeLoad(), loaded.map((f) => fileGateTransforms(f.id, f.name, f.sample))).load);

function memberships(state: CoreState) {
  return buildHostedMemberships(state, loaded.map((f) => ({
    sampleId: `sce-${f.name}`,
    eventCount: f.sample.fcs.nEvents,
    name: f.name,
    hierarchyId: fileHierarchyId(state.file_hierarchies[f.id], state.hierarchies),
    gatingFor: (tree: HierarchyTree) => recomputeGating(f.sample, gatingStateForTree(state, tree)),
  })));
}

describe("what the host is sent for each sample", () => {
  it("the workspace record carries the file's own copy, assigned to it, with its gates at its cofactor", () => {
    const record = JSON.parse(JSON.stringify(workspaceGatingRecord(migrated)));
    const copyId = migrated.file_hierarchies["file-D2"];
    expect(record.hierarchies.find((h: { id: string }) => h.id === copyId)).toMatchObject({ owner_sample_id: "file-D2", source_hierarchy_id: "main", structure_locked: true });
    const copy = record.stored_hierarchies.find((h: { id: string }) => h.id === copyId);
    const live = Object.values(copy.gates as Record<string, { name: string; space: string; transforms: unknown }>).find((g) => g.name === "Live")!;
    expect(live.space).toBe("display");
    expect(live.transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor: 10 }, Nd144Di: { kind: "asinh", cofactor: 10 } });
    // The tree's own gate records the cofactor of D1 and D3.
    expect(record.gates["g-live"].transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor: 5 }, Nd144Di: { kind: "asinh", cofactor: 5 } });
  });

  it("the memberships of the tree's populations are each sample's own, as before", () => {
    const was = memberships(legacy);
    const now = memberships(migrated);
    const main = (m: ReturnType<typeof memberships>) => m.populations.filter((p) => p.hierarchyId === "main");
    expect(main(now).map((p) => p.populationName)).toEqual(main(was).map((p) => p.populationName));
    main(was).forEach((p, i) => {
      expect(main(now)[i].sampleMasks, p.populationName).toEqual(p.sampleMasks);
    });
    // The copy is sent as a hierarchy of its own; D2's masks there are the ones it had.
    const copyId = migrated.file_hierarchies["file-D2"];
    const copyLive = now.populations.find((p) => p.hierarchyId === copyId && p.populationName === "Live")!;
    const mainLive = main(was).find((p) => p.populationName === "Live")!;
    expect(copyLive.sampleMasks[1]).toEqual(mainLive.sampleMasks[1]);
  });
});
