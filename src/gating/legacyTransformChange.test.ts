// A legacy CyTOF gate keeps the transform it is read in across a cofactor or instrument change
// (TI-1, TI-2; gating/legacyTransformChange.ts). Memberships are compared by event index,
// population by population, on synthetic files (donors D1/D2/D3), before the change and after it.

import { describe, expect, it } from "vitest";
import type { Gate } from "../engine/models";
import type { Sample } from "../engine/sample";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { captureGatingState, restoredGatingState } from "../gatingStates";
import { fileGateTransforms, type FileGateTransforms } from "./cytofGateTransforms";
import { keepLegacyTransforms } from "./legacyTransformChange";
import {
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
const ids = (loaded: readonly Loaded[]) => loaded.map((f) => f.id);

/** Each file's memberships under the tree it is gated under in `state`, by population path. */
function memberships(state: CoreState, loaded: readonly Loaded[]): Map<string, Map<string, Uint8Array>> {
  return new Map(loaded.map((f) => [f.id, masksByPath(f.sample, fileTree(state, f.id))]));
}

function expectSame(was: Map<string, Map<string, Uint8Array>>, now: Map<string, Map<string, Uint8Array>>): void {
  for (const [fileId, masks] of was) {
    const after = now.get(fileId)!;
    expect([...after.keys()], fileId).toEqual([...masks.keys()]);
    for (const [path, mask] of masks) expect(differingEvents(mask, after.get(path)), `${fileId} ${path}`).toEqual([]);
  }
}

function allGates(state: CoreState): Gate[] {
  return [...Object.values(state.gates), ...Object.values(state.stored_hierarchies).flatMap((h) => Object.values(h.gates))];
}
const legacyLeft = (state: CoreState) => allGates(state).filter((g) => g.space !== "raw" && [g.x_channel, g.y_channel].some((ch) => !g.transforms?.[ch]));

/** One tree, "Main", live; a second, "Parked", stored; D1 and D2 on Main, D3 on Parked. */
function twoTreeLoad(): LoadWorkspaceAction {
  const parked = legacyTree("p-");
  return {
    ...oneTreeLoad(),
    hierarchies: [{ id: "main", name: "Main" }, { id: "parked", name: "Parked" }],
    stored_hierarchies: [{ id: "parked", name: "Parked", ...parked, active_population_id: parked.root_population_id, selected_pop_ids: [] }],
    file_hierarchies: { "file-D3": "parked" },
  };
}

describe("keepLegacyTransforms", () => {
  it("TI-1: a cofactor change moves no event of a legacy gate, on the live tree and a stored one (original and compensated layers)", () => {
    for (const compensated of [false, true]) {
      const loaded = files([5, 5, 5]);
      if (compensated) for (const f of loaded) installCytofLayer(f.sample, 5, true);
      const state = stateOf(twoTreeLoad());
      const was = memberships(state, loaded);
      const kept = keepLegacyTransforms(state, [], ids(loaded), transformsOf(loaded), "setting D1.fcs to cofactor 10");
      expect(legacyLeft(kept.state)).toEqual([]);
      expect(kept.gates).toEqual(["Cells", "Live", "Blob", "Quad", "Mixed"]);
      expect(kept.tailored).toEqual([]);
      expect(kept.note).toBe("Before setting D1.fcs to cofactor 10, Cells, Live, Blob, Quad and Mixed were given the transform they are read in, so their events stay as they were.");
      // Recording changes nothing before the change…
      expectSame(was, memberships(kept.state, loaded));
      // A compensated layer is bound to the cofactor it was solved at, and a change of cofactor
      // drops it (sample.ts transformBinding); what the gates read after that is another layer.
      if (compensated) continue;
      // …and the change moves nothing after it, where the legacy gates would have moved.
      for (const f of loaded) f.sample.setCytofCofactor(10);
      expectSame(was, memberships(kept.state, loaded));
      const legacyAfter = memberships(state, loaded);
      expect([...was.get("file-D1")!].some(([path, mask]) => differingEvents(mask, legacyAfter.get("file-D1")!.get(path)).length > 0)).toBe(true);
    }
  });

  it("TI-2: an instrument override moves no event (original and compensated layers); Time and Event_length stay identity", () => {
    for (const compensated of [false, true]) {
      const loaded = files([5, 5]);
      if (compensated) for (const f of loaded) installCytofLayer(f.sample, 5, true);
      const state = stateOf(oneTreeLoad());
      const was = memberships(state, loaded);
      const kept = keepLegacyTransforms(state, [], ids(loaded), transformsOf(loaded), "switching D1.fcs to Flow");
      expect(kept.state.gates["g-cells"]).toMatchObject({ space: "display", transforms: { Time: { kind: "identity" }, Event_length: { kind: "identity" } } });
      expect(kept.state.gates["g-mixed"]).toMatchObject({ space: "display", transforms: { Time: { kind: "identity" }, Sm147Di: { kind: "asinh", cofactor: 5 } } });
      expectSame(was, memberships(kept.state, loaded));
      const layer = loaded[0].sample.activeLayer;
      loaded[0].sample.setInstrumentMode("flow");
      // Only where the switch keeps the layer it was read on; a dropped layer is compensation's.
      if (loaded[0].sample.activeLayer === layer) expectSame(was, memberships(kept.state, loaded));
    }
  });

  it("gives a file read at another cofactor its own copy, as on open, and names it", () => {
    const loaded = files([5, 10, 5]);
    const state = stateOf(oneTreeLoad());
    const was = memberships(state, loaded);
    const kept = keepLegacyTransforms(state, [], ids(loaded), transformsOf(loaded), "switching D2.fcs to Flow");
    expect(kept.tailored.map((t) => t.fileName)).toEqual(["D2.fcs"]);
    expect(kept.note).toMatch(/^Before switching D2\.fcs to Flow, .* were given the transform they are read in, so their events stay as they were\. D2\.fcs is shown at another arcsinh cofactor/);
    expect(legacyLeft(kept.state)).toEqual([]);
    loaded[1].sample.setInstrumentMode("flow");
    expectSame(was, memberships(kept.state, loaded));
  });

  it("records the gates of a saved gating state, which restored after the change counts as before", () => {
    const loaded = files([5, 5]);
    const legacy = stateOf(oneTreeLoad());
    const saved = captureGatingState(legacy, ids(loaded), "State 1");
    // The live gating is something else, already recorded.
    const current = stateOf({ ...oneTreeLoad(), gates: {}, gate_order: [], populations: { root: legacy.populations.root }, root_population_id: "root" });
    const asSaved = memberships(restoredGatingState(current, saved, ids(loaded)), loaded);
    const kept = keepLegacyTransforms(current, [saved], ids(loaded), transformsOf(loaded), "setting D1.fcs to cofactor 10");
    expect(kept.state).toBe(current);
    expect(kept.gatingStates[0]).not.toBe(saved);
    expect(kept.gatingStates[0]).toMatchObject({ id: saved.id, name: "State 1", savedAt: saved.savedAt });
    expect(kept.gates).toEqual(["Cells", "Live", "Blob", "Quad", "Mixed"]);
    for (const f of loaded) f.sample.setCytofCofactor(10);
    // Restored the way the app restores it, with the files' transforms at restore time.
    const restored = restoredGatingState(current, kept.gatingStates[0], ids(loaded));
    expect(legacyLeft(restored)).toEqual([]);
    expectSame(asSaved, memberships(restored, loaded));
  });

  it("changes nothing and says nothing where no gate lacks a transform, and a second run is a no-op", () => {
    const loaded = files([5, 5]);
    const first = keepLegacyTransforms(stateOf(oneTreeLoad()), [], ids(loaded), transformsOf(loaded), "switching D1.fcs to Flow");
    const saved = captureGatingState(first.state, ids(loaded), "State 1");
    const again = keepLegacyTransforms(first.state, [saved], ids(loaded), transformsOf(loaded), "switching D1.fcs to Flow");
    expect(again.state).toBe(first.state);
    expect(again.gatingStates[0]).toBe(saved);
    expect(again.gates).toEqual([]);
    expect(again.note).toBeNull();
  });

  it("leaves a tree read on flow files alone (a gate with no space is raw there)", () => {
    const loaded = files([5, 5]);
    for (const f of loaded) f.sample.setInstrumentMode("flow");
    const state = stateOf(oneTreeLoad());
    const kept = keepLegacyTransforms(state, [], ids(loaded), transformsOf(loaded), "switching D1.fcs to CyTOF");
    expect(kept.state).toBe(state);
    expect(kept.note).toBeNull();
  });

  it("keeps the selection", () => {
    const loaded = files([5]);
    const base = stateOf(oneTreeLoad());
    const state: CoreState = { ...base, selected_pop_ids: ["live"], selected_gate_ids: ["g-live"] };
    const kept = keepLegacyTransforms(state, [], ids(loaded), transformsOf(loaded), "switching D1.fcs to Flow");
    expect(kept.state.selected_pop_ids).toEqual(["live"]);
    expect(kept.state.selected_gate_ids).toEqual(["g-live"]);
  });
});
