// useStagedCoefficients.ts — the Compensation tab's staged coefficients and a revision of them.
//
// The staged values are what Apply writes: pair key ("source→receiver") to coefficient. Every
// change of them (a value staged, a pair put back to the installed value, Apply, Discard, another
// profile) goes through the setter, which raises `revision` when the values differ from those
// held. A cache or effect derived from the staged values (the working matrix, the Check view's
// reading, the candidate preview) keys on the revision, so staging a value already staged reads
// nothing again. The values object is new on every set, as a plain state setter gives, for the
// few readers that follow each set rather than the values.

import { useCallback, useState } from "react";

export type StagedCoefficients = Readonly<Record<string, number>>;

export type StagedCoefficientsUpdate = StagedCoefficients | ((current: StagedCoefficients) => StagedCoefficients);

interface Held {
  readonly values: StagedCoefficients;
  readonly revision: number;
}

const NONE: Held = Object.freeze({ values: Object.freeze({}), revision: 0 });

/** True when both hold the same pairs at the same values (NaN equal to NaN). */
export function sameStagedCoefficients(left: StagedCoefficients, right: StagedCoefficients): boolean {
  if (left === right) return true;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && Object.is(left[key], right[key]));
}

/** The next state: new values always, a new revision only when they differ from those held. */
export function nextStagedCoefficients(held: Held, update: StagedCoefficientsUpdate): Held {
  const values = typeof update === "function" ? update(held.values) : update;
  return {
    values,
    revision: sameStagedCoefficients(held.values, values) ? held.revision : held.revision + 1,
  };
}

export function useStagedCoefficients(): Readonly<{
  stagedCoefficients: StagedCoefficients;
  /** Increases whenever the staged values change; not on a set that leaves them as they were. */
  stagedRevision: number;
  setStagedCoefficients: (update: StagedCoefficientsUpdate) => void;
}> {
  const [held, setHeld] = useState<Held>(NONE);
  const setStagedCoefficients = useCallback((update: StagedCoefficientsUpdate) => {
    setHeld((current) => nextStagedCoefficients(current, update));
  }, []);
  return { stagedCoefficients: held.values, stagedRevision: held.revision, setStagedCoefficients };
}
