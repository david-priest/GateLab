// gateExportResult.ts — what an interchange writer gives for one gate: the form it writes, or a
// refusal naming the gate and the reason (design note "GateLab architecture changes against
// recurring defects", pattern 1). Each writer's dispatch over gate kinds ends in `unhandledGate`,
// which takes `never`: a gate kind added to models.ts does not compile until every writer has a
// case for it, so no writer can drop a new kind without a word.

/** Why a writer did not write a gate. */
export type GateRefusalReason =
  /** The reference names no gate in the tree. */
  | "no-gate"
  /** The gate is drawn on a channel the file does not have. */
  | "missing-channel"
  /** The gate holds a channel to a Gating-ML boundMin or boundMax, which the format cannot carry. */
  | "bound"
  /** The format has no form for gates of this kind. */
  | "kind"
  /** The format has no form for this gate: its arms, curve, transform, axis, vertices or name. */
  | "form";

export interface GateRefusal {
  gate_id: string;
  /** The gate's name, or the name it is referred to by where the tree holds no such gate. */
  name: string;
  reason: GateRefusalReason;
  /**
   * What the export tells the user about it, word for word, or null where it says nothing of its
   * own about this gate (one message names several, or, as before this type, nothing is said).
   */
  message: string | null;
}

/** One gate as a writer gives it: written, or refused. */
export type GateResult<T> = { written: T } | { refused: GateRefusal };

export const gateWritten = <T>(written: T): { written: T } => ({ written });

export function gateRefused(
  gate: { gate_id: string; name: string },
  reason: GateRefusalReason,
  message: string | null,
): { refused: GateRefusal } {
  return { refused: { gate_id: gate.gate_id, name: gate.name, reason, message } };
}

/**
 * The default of a writer's switch over `gate_type`: it compiles only where every kind has a case.
 * At run time (a gate read from a file that names another kind) it gives the kind, for the refusal.
 */
export function unhandledGate(gate: never): string {
  return String((gate as { gate_type?: unknown }).gate_type);
}
