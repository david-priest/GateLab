// plotMoveSettle.ts -- gate moves made on the plot reach the store one by one, at once; the gating
// derived from the gates (every gate's and population's mask, the counts, the plot's payload) is
// computed once the moves stop, for the latest gates.
//
// Each move used to regate the whole file synchronously as React rendered the edit: about 1.3 s
// of main thread per move on a 3.2M-event, 99-population workspace, so five quick moves froze the
// page for 4-5 s, every queued move paying for a result the next move replaced at once.

import type { CoreState } from "./store";

/**
 * Quiet time after the last plot move before the gating is derived again: long enough that a
 * user moving on to the next gate or vertex usually presses again first (the regate, once begun,
 * cannot be interrupted), short beside the regate itself.
 */
export const PLOT_MOVE_SETTLE_MS = 300;
/** While a press on the plot is held the gating waits, at most this long since the press. */
export const PLOT_MOVE_HOLD_MAX_MS = 2000;
/** How often a held press is looked at again. */
export const PLOT_MOVE_RECHECK_MS = 40;

/**
 * Whether `next` differs from `settled` in gate geometry alone: the same tree (populations, root,
 * hierarchy), the same gates by id, type and channels. Only such a change waits for the moves to
 * stop; anything else (a gate added or deleted, a population, another tree) is derived at once.
 */
export function movesGatesOnly(settled: CoreState, next: CoreState): boolean {
  if (settled === next) return true;
  if (settled.populations !== next.populations) return false;
  if (settled.root_population_id !== next.root_population_id) return false;
  if (settled.active_hierarchy_id !== next.active_hierarchy_id) return false;
  const before = Object.keys(settled.gates);
  if (before.length !== Object.keys(next.gates).length) return false;
  for (const id of before) {
    const a = settled.gates[id];
    const b = next.gates[id];
    if (!b || a.gate_type !== b.gate_type || a.x_channel !== b.x_channel || a.y_channel !== b.y_channel) return false;
  }
  return true;
}
