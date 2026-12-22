// seeded.ts — the property tests' own seeded generator (mulberry32, no dependency) and a runner
// that names the seed of a failing case. Synthetic values only.

export type Rng = () => number;

/** mulberry32: a small, fast 32-bit generator; the same seed gives the same sequence. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A whole number in [lo, hi]. */
export const int = (rng: Rng, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));
/** A number in [lo, hi). */
export const real = (rng: Rng, lo: number, hi: number): number => lo + rng() * (hi - lo);
/** One of the items. */
export const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)];

/** The value an event holds where it was not measured, or measured beyond any number. */
export const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] as const;

/**
 * Runs `check` once per seed from `first` on, `count` times. A failure is rethrown with the seed
 * in its message, so the case can be run again alone: `forSeeds(1, check, <seed>)`.
 */
export function forSeeds(count: number, check: (rng: Rng, seed: number) => void, first = 1): void {
  for (let seed = first; seed < first + count; seed++) {
    try {
      check(mulberry32(seed), seed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`seed ${seed}: ${message}`, { cause: error });
    }
  }
}
