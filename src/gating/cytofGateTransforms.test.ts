// Legacy CyTOF gates record the transform their files read them in, and no membership changes
// (gating/cytofGateTransforms.ts; design note section 4, option b). Every comparison is of masks
// by event index, population by population, on synthetic files (donors D1/D2/D3).

import { describe, expect, it } from "vitest";
import type { Gate } from "../engine/models";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { captureGatingState, restoredGatingState, restoredGatingStateOn } from "../gatingStates";
import { workspaceGatingRecord } from "../workspaceRecords";
import { restoreStoredHierarchy } from "../workflows/workspaceSession";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import {
  editRecordFor,
  fileGateTransforms,
  recordLegacyCytofTransforms,
  withEditRecords,
  withTransformCopyReasons,
  type FileGateTransforms,
} from "./cytofGateTransforms";
import {
  cytofFcsFile,
  cytofSample,
  differingEvents,
  fileTree,
  installCytofLayer,
  legacyTree,
  masksByPath,
  oneTreeLoad,
  type LoadWorkspaceAction,
} from "./cytofGateTransforms.fixture";

interface Loaded { id: string; name: string; sample: Sample }

function files(cofactors: number[]): Loaded[] {
  return cofactors.map((c, i) => ({ id: `file-D${i + 1}`, name: `D${i + 1}.fcs`, sample: cytofSample(i + 1, c) }));
}
const transformsOf = (loaded: readonly Loaded[]): FileGateTransforms[] => loaded.map((f) => fileGateTransforms(f.id, f.name, f.sample));
const stateOf = (load: LoadWorkspaceAction): CoreState => coreReducer(initialCoreState(), load);

/** Every file's memberships under the tree it is gated under, before and after: identical, event by event. */
function expectSameMemberships(before: CoreState, after: CoreState, loaded: readonly Loaded[]): void {
  for (const f of loaded) {
    const was = masksByPath(f.sample, fileTree(before, f.id));
    const now = masksByPath(f.sample, fileTree(after, f.id));
    expect([...now.keys()], f.name).toEqual([...was.keys()]);
    for (const [path, mask] of was) expect(differingEvents(mask, now.get(path)), `${f.name} ${path}`).toEqual([]);
  }
}

/** Every gate of every tree in the state. */
function allGates(state: CoreState): Gate[] {
  return [...Object.values(state.gates), ...Object.values(state.stored_hierarchies).flatMap((h) => Object.values(h.gates))];
}
const legacyLeft = (state: CoreState) => allGates(state).filter((g) => g.space !== "raw" && [g.x_channel, g.y_channel].some((ch) => !g.transforms?.[ch]));

describe("recordLegacyCytofTransforms", () => {
  it("records each file's cofactor where the files share one, and no membership changes", () => {
    const loaded = files([5, 5, 5]);
    const load = oneTreeLoad();
    const result = recordLegacyCytofTransforms(load, transformsOf(loaded));
    expect(result.recorded).toBe(5);
    expect(result.tailored).toEqual([]);
    expect(result.note).toBeNull();
    const after = stateOf(result.load);
    expect(legacyLeft(after)).toEqual([]);
    expect(after.hierarchies.map((h) => h.id)).toEqual(["main"]);
    const g = after.gates;
    expect(g["g-live"].space).toBe("display");
    expect(g["g-live"].transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor: 5 }, Nd144Di: { kind: "asinh", cofactor: 5 } });
    // Time and Event_length are read raw on mass cytometry: identity.
    expect(g["g-cells"].transforms).toEqual({ Time: { kind: "identity" }, Event_length: { kind: "identity" } });
    expect(g["g-mixed"].transforms).toEqual({ Time: { kind: "identity" }, Sm147Di: { kind: "asinh", cofactor: 5 } });
    expectSameMemberships(stateOf(load), after, loaded);
  });

  it("records another shared cofactor as it is", () => {
    const loaded = files([10, 10]);
    const result = recordLegacyCytofTransforms(oneTreeLoad(), transformsOf(loaded));
    expect(stateOf(result.load).gates["g-blob"].transforms).toEqual({ Sm147Di: { kind: "asinh", cofactor: 10 }, Nd142Di: { kind: "asinh", cofactor: 10 } });
    expectSameMemberships(stateOf(oneTreeLoad()), stateOf(result.load), loaded);
  });

  it("gives a file at another cofactor its own copy of the gates it reads differently, and no membership changes", () => {
    const loaded = files([5, 10, 5]);
    const load = oneTreeLoad();
    const before = stateOf(load);
    // The test means something: the shared legacy gates count other events at cofactor 10.
    const at10 = masksByPath(loaded[1].sample, fileTree(before, "file-D2"));
    const asIfAt5 = masksByPath(cytofSample(2, 5), fileTree(before, "file-D2"));
    expect(differingEvents(at10.get("Cells > Live"), asIfAt5.get("Cells > Live")).length).toBeGreaterThan(0);

    const result = recordLegacyCytofTransforms(load, transformsOf(loaded));
    const after = stateOf(result.load);
    expect(legacyLeft(after)).toEqual([]);
    // The tree takes the cofactor most of its files read it at.
    expect(after.gates["g-live"].transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 5 });
    expect(result.tailored.map((t) => [t.fileName, t.gates])).toEqual([["D2.fcs", ["Live", "Blob", "Quad", "Mixed"]]]);
    const copyId = result.tailored[0].copyId;
    expect(after.file_hierarchies).toEqual({ "file-D2": copyId });
    const copyRef = after.hierarchies.find((h) => h.id === copyId)!;
    expect(copyRef).toMatchObject({ owner_sample_id: "file-D2", structure_locked: true, source_hierarchy_id: "main", name: "D2.fcs · Main" });
    const copy = after.stored_hierarchies[copyId];
    const byName = (name: string) => Object.values(copy.gates).find((g) => g.name === name)!;
    expect(byName("Live").transforms?.Nd144Di).toEqual({ kind: "asinh", cofactor: 10 });
    // The raw-only gate reads the same on every file: it follows the tree, and is not switched on.
    expect(byName("Cells").transforms).toEqual(after.gates["g-cells"].transforms);
    expect((copyRef as { tailored_gate_ids?: string[] }).tailored_gate_ids?.sort()).toEqual(
      ["Live", "Blob", "Quad", "Mixed"].map((n) => byName(n).gate_id).sort());
    expect(result.note).toBe("D2.fcs is shown at another arcsinh cofactor than the other files, so it now has its own copy of Live, Blob, Quad and Mixed, read at its own cofactor; no count changes.");
    expectSameMemberships(before, after, loaded);
  });

  it("gives each gate of a copy a tailoring reason naming the cofactors, under any reason already saved", () => {
    const loaded = files([5, 10, 5]);
    const result = recordLegacyCytofTransforms(oneTreeLoad(), transformsOf(loaded));
    const after = stateOf(result.load);
    const [copied] = result.tailored;
    const copy = after.stored_hierarchies[copied.copyId];
    const idOf = (name: string) => Object.values(copy.gates).find((g) => g.name === name)!.gate_id;
    // One reason per gate the copy holds as its own, by its id in the copy.
    expect(Object.keys(copied.reasons).sort()).toEqual(["Live", "Blob", "Quad", "Mixed"].map(idOf).sort());
    expect(copied.reasons[idOf("Live")]).toMatch(/^Given its own copy when the workspace was opened, so that its count stays as it was: this file reads .*Nd1\d\dDi at arcsinh cofactor 10 \(the tree: arcsinh cofactor 5\)/);
    const merged = withTransformCopyReasons({ [copied.copyId]: { [idOf("Live")]: "Shifted after stimulation" }, other: { g: "kept" } }, result.tailored);
    expect(merged[copied.copyId][idOf("Live")]).toBe("Shifted after stimulation");
    expect(merged[copied.copyId][idOf("Blob")]).toBe(copied.reasons[idOf("Blob")]);
    expect(merged.other).toEqual({ g: "kept" });
    expect(withTransformCopyReasons({}, [])).toEqual({});
  });

  it("takes the first file's cofactor on a tie, and names every file given a copy", () => {
    const loaded = files([10, 5]);
    const result = recordLegacyCytofTransforms(oneTreeLoad(), transformsOf(loaded));
    const after = stateOf(result.load);
    expect(after.gates["g-live"].transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 10 });
    expect(result.tailored.map((t) => t.fileName)).toEqual(["D2.fcs"]);
    expectSameMemberships(stateOf(oneTreeLoad()), after, loaded);

    const three = files([5, 10, 20]);
    const more = recordLegacyCytofTransforms(oneTreeLoad(), transformsOf(three));
    expect(more.tailored.map((t) => t.fileName)).toEqual(["D2.fcs", "D3.fcs"]);
    expect(more.note).toMatch(/^D2\.fcs and D3\.fcs are shown at another arcsinh cofactor than the other files, so each now has its own copy of /);
    expectSameMemberships(stateOf(oneTreeLoad()), stateOf(more.load), three);
  });

  it("keeps every membership on the compensated and the original layer", () => {
    const loaded = files([5, 10, 5]);
    loaded.forEach((f, i) => installCytofLayer(f.sample, f.sample.arcsinhCofactor, i !== 2));
    expect(loaded.map((f) => f.sample.activeLayer)).toEqual(["compensated", "compensated", "original"]);
    const load = oneTreeLoad();
    const after = stateOf(recordLegacyCytofTransforms(load, transformsOf(loaded)).load);
    expectSameMemberships(stateOf(load), after, loaded);
    for (const f of loaded) f.sample.setActiveLayer(f.sample.activeLayer === "compensated" ? "original" : "compensated");
    expectSameMemberships(stateOf(load), after, loaded);
  });

  it("migrates the files' own copies, a group's tree and parked trees, each by the files that read it", () => {
    // D1 in group "treated" on the group's tree; D2 on its own copy, with one gate of its own; D3
    // on the tree. D3 is at cofactor 10, the others at 5.
    const main = legacyTree();
    const grp = legacyTree("grp-");
    const own = legacyTree("own-");
    (own.gates["own-g-live"] as { vertices: [number, number][] }).vertices = [[1.2, 1], [6, 1.6], [6.5, 6], [1.5, 5.2]];
    const ids = (prefix: string, t: ReturnType<typeof legacyTree>) => ({
      gates: Object.fromEntries(Object.keys(t.gates).map((id) => [id, id.slice(prefix.length)])),
      pops: Object.fromEntries(Object.keys(t.populations).map((id) => [id, id.slice(prefix.length)])),
    });
    const parked = legacyTree("parked-");
    const load: LoadWorkspaceAction = {
      type: "loadWorkspace",
      ...main,
      active_population_id: main.root_population_id,
      selected_gate_id: null,
      hierarchies: [
        { id: "main", name: "Main" },
        { id: "grp-tree", name: "treated", owner_group_id: "treated", structure_locked: true, source_hierarchy_id: "main", source_gate_ids: ids("grp-", grp).gates, source_population_ids: ids("grp-", grp).pops },
        { id: "own-copy", name: "D2.fcs · Main", owner_sample_id: "file-D2", structure_locked: true, source_hierarchy_id: "main", source_gate_ids: ids("own-", own).gates, source_population_ids: ids("own-", own).pops, tailored_gate_ids: ["own-g-live"] } as never,
        { id: "parked", name: "Parked" },
      ],
      active_hierarchy_id: "main",
      stored_hierarchies: [
        { id: "grp-tree", name: "treated", ...grp, active_population_id: null, selected_pop_ids: [] },
        { id: "own-copy", name: "D2.fcs · Main", ...own, active_population_id: null, selected_pop_ids: [] },
        { id: "parked", name: "Parked", ...parked, active_population_id: null, selected_pop_ids: [] },
      ],
      file_hierarchies: { "file-D1": "grp-tree", "file-D2": "own-copy", "file-D3": "main" },
      groups: [{ id: "treated", name: "treated" }],
      file_groups: { "file-D1": "treated" },
    };
    const loaded = files([5, 5, 10]);
    const before = stateOf(load);
    const result = recordLegacyCytofTransforms(load, transformsOf(loaded));
    const after = stateOf(result.load);
    expect(legacyLeft(after)).toEqual([]);
    // Each tree is read by one file here: nobody needs a copy.
    expect(result.tailored).toEqual([]);
    expect(after.gates["g-live"].transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 10 });
    expect(after.stored_hierarchies["grp-tree"].gates["grp-g-live"].transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 5 });
    expect(after.stored_hierarchies["own-copy"].gates["own-g-live"].transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 5 });
    // A tree no file is gated under takes the cofactor most files have.
    expect(after.stored_hierarchies.parked.gates["parked-g-live"].transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 5 });
    expectSameMemberships(before, after, loaded);
    expect(after.file_hierarchies).toEqual(before.file_hierarchies);
    expect(after.file_groups).toEqual(before.file_groups);
  });

  it("gives a group's file at another cofactor its own copy of the group's tree", () => {
    const main = legacyTree();
    const grp = legacyTree("grp-");
    const map = (t: ReturnType<typeof legacyTree>, prefix: string, key: "gates" | "populations") =>
      Object.fromEntries(Object.keys(t[key]).map((id) => [id, id.slice(prefix.length)]));
    const load: LoadWorkspaceAction = {
      ...oneTreeLoad(),
      hierarchies: [
        { id: "main", name: "Main" },
        { id: "grp-tree", name: "control", owner_group_id: "control", structure_locked: true, source_hierarchy_id: "main", source_gate_ids: map(grp, "grp-", "gates"), source_population_ids: map(grp, "grp-", "populations") },
      ],
      stored_hierarchies: [{ id: "grp-tree", name: "control", ...grp, active_population_id: null, selected_pop_ids: [] }],
      file_hierarchies: { "file-D1": "grp-tree", "file-D2": "grp-tree", "file-D3": "main" },
      groups: [{ id: "control", name: "control" }],
      file_groups: { "file-D1": "control", "file-D2": "control" },
    };
    void main;
    const loaded = files([5, 20, 5]);
    const result = recordLegacyCytofTransforms(load, transformsOf(loaded));
    const after = stateOf(result.load);
    expect(result.tailored.map((t) => [t.fileName, t.treeId])).toEqual([["D2.fcs", "grp-tree"]]);
    expect(after.hierarchies.find((h) => h.id === result.tailored[0].copyId)).toMatchObject({ source_hierarchy_id: "grp-tree", name: "D2.fcs · copy of control", owner_sample_id: "file-D2" });
    expect(after.file_groups).toEqual({ "file-D1": "control", "file-D2": "control" });
    expectSameMemberships(stateOf(load), after, loaded);
  });

  it("leaves a tree read on flow files as it is", () => {
    const flow = { id: "file-F", name: "F.fcs", instrument: "flow" as const, transformOf: () => ({ kind: "identity" as const }) };
    const loaded = files([5]);
    const result = recordLegacyCytofTransforms(oneTreeLoad(), [...transformsOf(loaded), flow]);
    expect(result.recorded).toBe(0);
    expect(result.note).toBeNull();
    expect(stateOf(result.load).gates["g-live"].transforms).toBeUndefined();
  });

  it("changes nothing on a second open, nor on opening the workspace saved after the first", () => {
    const loaded = files([5, 10, 5]);
    const first = recordLegacyCytofTransforms(oneTreeLoad(), transformsOf(loaded));
    const second = recordLegacyCytofTransforms(first.load, transformsOf(loaded));
    expect(second.load).toBe(first.load);
    expect(second.recorded).toBe(0);
    expect(second.note).toBeNull();
    // Saved as the app saves the gating, and read back as a workspace file is.
    const record = JSON.parse(JSON.stringify(workspaceGatingRecord(stateOf(first.load))));
    const reopened: LoadWorkspaceAction = {
      type: "loadWorkspace",
      gates: record.gates, gate_order: record.gate_order, populations: record.populations,
      root_population_id: record.root_population_id, active_population_id: record.active_population_id, selected_gate_id: null,
      hierarchies: record.hierarchies, active_hierarchy_id: record.active_hierarchy_id,
      stored_hierarchies: record.stored_hierarchies?.map((h: never) => restoreStoredHierarchy(h, record.gates)),
      file_hierarchies: stateOf(first.load).file_hierarchies, groups: [], file_groups: {},
    };
    const third = recordLegacyCytofTransforms(reopened, transformsOf(loaded));
    expect(third.load).toBe(reopened);
    expect(third.tailored).toEqual([]);
    expectSameMemberships(stateOf(oneTreeLoad()), stateOf(reopened), loaded);
  });
});

describe("a legacy gate on a mass cytometry linear channel keyed by its $PnS (T-D2)", () => {
  it("records the arcsinh it was drawn and counted in, so its events stay; the file shows the channel linear", () => {
    const fcs = cytofFcsFile(1);
    const file: FcsFile = { ...fcs, channels: fcs.channels.map((c) => (c.name === "Time" ? { ...c, marker: "acq_time" } : c)) };
    const sample = new Sample(file);
    expect(sample.channels[0].key).toBe("acq_time");
    expect(sample.transformSpec("acq_time")).toEqual({ kind: "identity" });
    const f = fileGateTransforms("file-D1", "D1.fcs", sample);
    expect(f.transformOf("acq_time")).toEqual({ kind: "asinh", cofactor: 5 });
    expect(f.transformOf("Event_length")).toEqual({ kind: "identity" });
    expect(f.transformOf("Nd142Di")).toEqual({ kind: "asinh", cofactor: 5 });
    // A gate drawn before the fix, on asinh(Time / 5), recorded as the migration records it.
    const x: [number, number] = [Math.asinh(200 / 5), Math.asinh(600 / 5)];
    const gate = {
      gate_id: "g-early", name: "Early", gate_type: "rectangle", x_channel: "acq_time", y_channel: "Event_length",
      vertices: [[x[0], 20], [x[1], 20], [x[1], 40], [x[0], 40]], bounds: "closed", color: "#111111", label_offset: null,
      space: "display", transforms: { acq_time: f.transformOf("acq_time")!, Event_length: f.transformOf("Event_length")! },
    } as Gate;
    const time = file.columns[0], length = file.columns[1];
    const want: number[] = [];
    for (let i = 0; i < time.length; i++) {
      const t = Math.fround(Math.asinh(time[i] / 5));
      if (t >= x[0] && t <= x[1] && length[i] >= 20 && length[i] <= 40) want.push(i);
    }
    expect(want.length).toBeGreaterThan(0);
    const mask = getGateMask(gate, sample.gateAssayData().forGate(gate));
    expect(mask.reduce<number[]>((acc, v, i) => (v ? [...acc, i] : acc), [])).toEqual(want);
  });
});

describe("gating states", () => {
  it("restore a saved legacy state with each file's transform recorded, counting as before", () => {
    const loaded = files([5, 10, 5]);
    const legacy = stateOf(oneTreeLoad());
    const saved = captureGatingState(legacy, loaded.map((f) => f.id), "State 1");
    // The current gating is something else; the state brings the legacy tree back.
    const current = stateOf({ ...oneTreeLoad(), gates: {}, gate_order: [], populations: { root: legacy.populations.root }, root_population_id: "root" });
    const asBefore = restoredGatingState(current, saved, loaded.map((f) => f.id));
    const restored = restoredGatingStateOn(current, saved, loaded.map((f) => f.id), transformsOf(loaded));
    expect(legacyLeft(restored.state)).toEqual([]);
    expect(restored.tailored.map((t) => t.fileName)).toEqual(["D2.fcs"]);
    expect(restored.note).toMatch(/^D2\.fcs is shown at another arcsinh cofactor/);
    expectSameMemberships(asBefore, restored.state, loaded);
  });
});

describe("editing a legacy CyTOF gate", () => {
  it("records the viewed file's transform with the edit, which keeps its region on that file; undo takes both back", () => {
    const [d1, d2] = files([5, 10]);
    const state = stateOf(oneTreeLoad());
    const gate = state.gates["g-live"];
    expect(editRecordFor(d2.sample, gate)).toEqual({ Nd142Di: { kind: "asinh", cofactor: 10 }, Nd144Di: { kind: "asinh", cofactor: 10 } });
    expect(editRecordFor(d2.sample, { ...gate, space: "raw" })).toBeUndefined();
    // An edit computes its coordinates as before: the legacy gate is read in the file's display.
    const vertices = (gate as { vertices: [number, number][] }).vertices.map(([x, y]) => [
      d2.sample.displayToGate(gate, "Nd142Di", x), d2.sample.displayToGate(gate, "Nd144Di", y)] as [number, number]);
    const edit = withEditRecords({ type: "editGate", gateId: "g-live", vertices }, (id) => editRecordFor(d2.sample, state.gates[id]));
    const edited = coreReducer(state, edit);
    expect(edited.gates["g-live"].transforms).toEqual(editRecordFor(d2.sample, gate));
    // On the viewed file the edit (at the same coordinates) holds what the gate held.
    const was = masksByPath(d2.sample, fileTree(state, "file-D2"));
    const now = masksByPath(d2.sample, fileTree(edited, "file-D2"));
    for (const [path, mask] of was) expect(differingEvents(mask, now.get(path)), path).toEqual([]);
    // On D1 (cofactor 5) the gate is now read at 10, the cofactor it was edited at.
    const pinned = masksByPath(d1.sample, fileTree(edited, "file-D1")).get("Cells > Live");
    const atOwn = masksByPath(cytofSample(1, 10), fileTree(state, "file-D1")).get("Cells > Live");
    expect(differingEvents(pinned, atOwn)).toEqual([]);
    const undone = coreReducer(edited, { type: "undo" });
    expect(undone.gates["g-live"].transforms).toBeUndefined();
    // A gate with its transforms is edited as before, with no record.
    expect(withEditRecords({ type: "editGate", gateId: "g-live", vertices }, (id) => editRecordFor(d2.sample, edited.gates[id]))).not.toHaveProperty("record");
    expect(withEditRecords({ type: "editGates", edits: [{ gateId: "g-live", vertices }] }, (id) => editRecordFor(d2.sample, state.gates[id])).edits[0]).toHaveProperty("record");
  });

  it("records the transform on every kind of edit", () => {
    const [d1] = files([20]);
    const state = stateOf(oneTreeLoad());
    const recordOf = (id: string) => editRecordFor(d1.sample, state.gates[id]);
    const cases = [
      withEditRecords({ type: "moveEllipse", gateId: "g-blob", mean: [3, 3] }, recordOf),
      withEditRecords({ type: "reshapeEllipse", gateId: "g-blob", mean: [3, 3], covariance: [[1, 0], [0, 1]] }, recordOf),
      withEditRecords({ type: "moveQuadrantCenter", gateId: "g-quad", center: [2, 2] }, recordOf),
      withEditRecords({ type: "setQuadrantCurl", gateId: "g-quad", curl: { kx: 0.1, ky: 0.1, power: 2 } }, recordOf),
    ];
    for (const action of cases) {
      const next = coreReducer(state, action);
      const id = (action as { gateId: string }).gateId;
      expect(next.gates[id].space, action.type).toBe("display");
      expect(Object.values(next.gates[id].transforms ?? {}), action.type).toEqual([{ kind: "asinh", cofactor: 20 }, { kind: "asinh", cofactor: 20 }]);
    }
  });
});
