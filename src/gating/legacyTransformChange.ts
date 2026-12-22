// legacyTransformChange.ts — a legacy CyTOF gate keeps the transform it is read in when a file's
// arcsinh cofactor or instrument changes (TI-1, TI-2; David, 2026-12-16: "Yes, all of it").
//
// A legacy CyTOF gate records no space and no transforms, and is read in its file's current
// display (sample.ts gatingDataFor). A cofactor change, or an instrument override, therefore moved
// its events. Before such a change, each legacy CyTOF gate is given the transform its files read it
// in now, by the open's own migration (recordLegacyCytofTransforms): in the live gating, every
// stored tree and tailored copy, and every saved gating state. Its membership does not move. A file
// read at another cofactor than the other files of its tree gets its own copy, as on open.
//
// Outside src/engine on purpose: it composes exported functions and changes none of them.

import type { CoreState } from "../store";
import {
  captureGatingState,
  gatingStateWithLegacyTransforms,
  restoredGatingStateOn,
  type SavedGatingState,
} from "../gatingStates";
import type { FileGateTransforms, TailoredForTransform } from "./cytofGateTransforms";

export interface LegacyTransformsKept {
  /** The gating with the transforms recorded; the same object when no gate took one. */
  state: CoreState;
  /** The saved gating states, each with its transforms recorded; the same array when none changed. */
  gatingStates: SavedGatingState[];
  /** The names of the gates given a transform, each once. */
  gates: string[];
  /** Files given their own copy of a tree in the live gating. */
  tailored: TailoredForTransform[];
  /** The one line that names the gates; null when no gate took a transform. */
  note: string | null;
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Before `change` (a phrase such as "switching D1.fcs to Flow"), every legacy CyTOF gate of the
 * gating and of the saved gating states records the transform the loaded `files` read it in now.
 * `files` must describe the files as they are before the change. Counts do not change, and do not
 * change after it either: the gate is read through its recorded transform from then on.
 */
export function keepLegacyTransforms(
  state: CoreState,
  gatingStates: readonly SavedGatingState[],
  loadedFileIds: readonly string[],
  files: readonly FileGateTransforms[],
  change: string,
): LegacyTransformsKept {
  // The live gating, installed as a gating-state restore installs one (restoredGatingStateOn).
  const current = captureGatingState(state, loadedFileIds, "current", new Date(0), "current");
  const live = restoredGatingStateOn(state, current, loadedFileIds, files);
  const savedResults = gatingStates.map((saved) => gatingStateWithLegacyTransforms(saved, files));
  const gates = [...new Set([...live.recordedGates, ...savedResults.flatMap((r) => r.recordedGates)])];
  if (!gates.length) return { state, gatingStates: [...gatingStates], gates, tailored: [], note: null };
  const next: CoreState = live.recordedGates.length
    ? {
      ...live.state,
      // What the user had selected stays selected, where it still exists.
      selected_pop_ids: state.selected_pop_ids.filter((id) => live.state.populations[id]),
      selected_gate_ids: state.selected_gate_ids.filter((id) => live.state.gates[id]),
    }
    : state;
  const one = gates.length === 1;
  const note = `Before ${change}, ${listed(gates)} ${one ? "was" : "were"} given the transform ${one ? "it is" : "they are"} read in, ` +
    `so ${one ? "its" : "their"} events stay as they were.${live.note ? ` ${live.note}` : ""}`;
  return {
    state: next,
    gatingStates: savedResults.some((r) => r.recordedGates.length) ? savedResults.map((r) => r.saved) : [...gatingStates],
    gates,
    tailored: live.recordedGates.length ? live.tailored : [],
    note,
  };
}
