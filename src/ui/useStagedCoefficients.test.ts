// The Compensation tab's staged coefficients carry a revision that increases on every change of
// the staged values (stage, a pair put back, Apply, Discard, another profile) and on nothing else.
import { describe, expect, it } from "vitest";
import { nextStagedCoefficients, sameStagedCoefficients, type StagedCoefficients } from "./useStagedCoefficients";

const PAIR = "FL1-A→FL2-A";
const OTHER = "FL2-A→FL1-A";

function held(values: StagedCoefficients, revision: number) {
  return { values, revision };
}

describe("nextStagedCoefficients", () => {
  it("raises the revision when a value is staged, changed, put back or discarded", () => {
    let state = held({}, 0);
    state = nextStagedCoefficients(state, (current) => ({ ...current, [PAIR]: 0.065 }));
    expect(state.revision).toBe(1);
    state = nextStagedCoefficients(state, (current) => ({ ...current, [PAIR]: 0.07 }));
    expect(state.revision).toBe(2);
    state = nextStagedCoefficients(state, (current) => ({ ...current, [OTHER]: 0.01 }));
    expect(state.revision).toBe(3);
    // Put back to the installed value: the pair leaves the staged set.
    state = nextStagedCoefficients(state, (current) => {
      const next = { ...current };
      delete next[OTHER];
      return next;
    });
    expect(state.revision).toBe(4);
    // Apply and Discard clear what is staged.
    state = nextStagedCoefficients(state, {});
    expect(state.revision).toBe(5);
    expect(state.values).toEqual({});
  });

  it("keeps the revision when the staged values are as they were, though the object is new", () => {
    const first = nextStagedCoefficients(held({}, 0), { [PAIR]: 0.065 });
    const again = nextStagedCoefficients(first, (current) => ({ ...current, [PAIR]: 0.065 }));
    expect(again.revision).toBe(first.revision);
    // Readers that follow each set, rather than the values, still see one.
    expect(again.values).not.toBe(first.values);
    expect(again.values).toEqual(first.values);

    const cleared = nextStagedCoefficients(held({}, 7), {});
    expect(cleared.revision).toBe(7);
  });
});

describe("sameStagedCoefficients", () => {
  it("compares pairs and values, not objects", () => {
    expect(sameStagedCoefficients({ [PAIR]: 0.05 }, { [PAIR]: 0.05 })).toBe(true);
    expect(sameStagedCoefficients({ [PAIR]: 0.05 }, { [PAIR]: 0.051 })).toBe(false);
    expect(sameStagedCoefficients({ [PAIR]: 0.05 }, { [OTHER]: 0.05 })).toBe(false);
    expect(sameStagedCoefficients({ [PAIR]: 0.05 }, { [PAIR]: 0.05, [OTHER]: 0.01 })).toBe(false);
    expect(sameStagedCoefficients({ [PAIR]: Number.NaN }, { [PAIR]: Number.NaN })).toBe(true);
  });
});
