// chorusRecordingCompensation.ts — the compensation step of the FACSChorus recordings import
// (App.tsx importChorusRecordings). Each recording's gates say whether they are drawn on
// compensated values (resolveGatingMLCompensation); the files are set to match, all or nothing.
// A file on a Compensation-tab profile layer is never taken off it here, and every file whose
// compensation changes is named (C-D2).

import type { Sample } from "./engine/sample";

/** One file of the import: its sample, the name the messages use, and what its recording's gates need. */
export interface RecordingCompensationStep {
  readonly sample: Sample;
  readonly name: string;
  /** True: compensated; false: uncompensated; null: the gates do not say (CyTOF). */
  readonly target: boolean | null;
}

/** A file whose compensation the import changed, and what it is now. */
export interface RecordingCompensationChange {
  readonly name: string;
  readonly compensated: boolean;
}

/**
 * Why the import cannot set the files' compensation as the recordings need, or null. A file that
 * holds a matrix applied in the Compensation tab is refused when its recording needs another
 * compensation state: whether to give up that layer is the user's decision, not the import's.
 */
export function chorusRecordingCompensationRefusal(steps: readonly RecordingCompensationStep[]): string | null {
  for (const { sample, name, target } of steps) {
    if (target === null || sample.compensationEnabled === target) continue;
    const status = sample.compensatedLayerStatus();
    if (status.state === "missing" || status.metadata.runtimeIdentity !== "profile") continue;
    return target
      ? `${name} holds a compensation matrix applied in the Compensation tab, and its FACSChorus recording's gates are drawn on the FCS file's spillover matrix. The import does not replace one compensation with the other, so no recording was imported. Remove the matrix in the Compensation tab to import these gates.`
      : `${name} is compensated with a matrix applied in the Compensation tab, and its FACSChorus recording's gates are drawn on uncompensated values. The import does not take the file off that compensation, so no recording was imported. Turn compensation off for ${name} to import these gates on its uncompensated values.`;
  }
  return null;
}

/**
 * Sets every file's compensation to what its recording needs, checking each afterwards. Refused
 * (chorusRecordingCompensationRefusal) before anything changes; a file that does not take the
 * change puts every file back and throws. `rollback` puts every file back after a later failure.
 */
export function applyChorusRecordingCompensation(steps: readonly RecordingCompensationStep[]): {
  changed: RecordingCompensationChange[];
  rollback: () => void;
} {
  const refusal = chorusRecordingCompensationRefusal(steps);
  if (refusal) throw new Error(refusal);
  const touched: { sample: Sample; snapshot: ReturnType<Sample["spilloverSnapshot"]> }[] = [];
  const rollback = () => {
    for (const { sample, snapshot } of [...touched].reverse()) sample.restoreSpillover(snapshot);
  };
  const changed: RecordingCompensationChange[] = [];
  try {
    for (const { sample, name, target } of steps) {
      if (target === null || sample.compensationEnabled === target) continue;
      touched.push({ sample, snapshot: sample.spilloverSnapshot() });
      sample.setCompensation(target);
      if (sample.compensationEnabled !== target) {
        throw new Error(
          target
            ? `${name} could not be compensated as its FACSChorus recording's gates are, so no recording was imported.`
            : `The compensation of ${name} could not be turned off as its FACSChorus recording's gates need, so no recording was imported.`,
        );
      }
      changed.push({ name, compensated: target });
    }
  } catch (e) {
    rollback();
    throw e;
  }
  return { changed, rollback };
}

/** One sentence naming the files whose compensation the import changed, or "" when none did. */
export function chorusRecordingCompensationNote(changed: readonly RecordingCompensationChange[]): string {
  const off = changed.filter((c) => !c.compensated).map((c) => c.name);
  const on = changed.filter((c) => c.compensated).map((c) => c.name);
  const parts: string[] = [];
  if (off.length) {
    parts.push(`${off.join(", ")} ${off.length === 1 ? "was" : "were"} compensated and now ${off.length === 1 ? "shows its" : "show their"} uncompensated values, as the recordings' gates are drawn on uncompensated values.`);
  }
  if (on.length) {
    parts.push(`${on.join(", ")} ${on.length === 1 ? "is" : "are"} now compensated with the FCS file's spillover matrix, as the recordings' gates are.`);
  }
  return parts.join(" ");
}
