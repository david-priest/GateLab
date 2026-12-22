// prop.ts — a small seeded property-test helper for the position-join tests (proposal B2): a
// mulberry32 generator, a few draws on it, and the cases a property runs over. Every case has its
// own seed, derived from a base seed, so a failure names `seed=<n> case=<i>` and can be rerun
// alone. The base seed is fixed; GATELAB_PROP_SEED overrides it. Test code only: nothing in the
// app imports this file.

/** The base seed: GATELAB_PROP_SEED when it is a whole number, else a fixed one. */
export const BASE_SEED: number = (() => {
  const text = typeof process !== "undefined" ? process.env?.GATELAB_PROP_SEED : undefined;
  const parsed = text !== undefined && text.trim() !== "" ? Number(text) : NaN;
  return Number.isInteger(parsed) ? parsed >>> 0 : 0x6a7e1ab;
})();

/** mulberry32: a 32-bit generator, uniform on [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Draws on one generator. */
export class Rng {
  readonly next: () => number;
  constructor(readonly seed: number) {
    this.next = mulberry32(seed);
  }
  /** A whole number in [lo, hi], both included. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  pick<T>(values: readonly T[]): T {
    return values[Math.floor(this.next() * values.length)];
  }
  /** A shuffled copy (Fisher–Yates). */
  shuffle<T>(values: readonly T[]): T[] {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  /** A shuffled copy that differs from the input's order whenever the input has two or more distinct entries. */
  permute<T>(values: readonly T[]): T[] {
    if (values.length < 2) return [...values];
    for (let attempt = 0; attempt < 8; attempt++) {
      const out = this.shuffle(values);
      if (out.some((value, i) => value !== values[i])) return out;
    }
    return [...values.slice(1), values[0]];
  }
  /** A random subset of at least `min` members, in the input's order. */
  subset<T>(values: readonly T[], min = 0): T[] {
    for (let attempt = 0; attempt < 32; attempt++) {
      const out = values.filter(() => this.bool());
      if (out.length >= min) return out;
    }
    return values.slice(0, Math.max(min, 0));
  }
}

/** One case of a property: its index, its seed, its generator and the tag a failure prints. */
export interface PropCase {
  i: number;
  seed: number;
  rng: Rng;
  tag: string;
}

/** The seed of case `i` under the base seed: a well-mixed 32-bit value. */
export function caseSeed(i: number, base = BASE_SEED): number {
  let h = (base ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** `n` cases of a property, each with its own generator; `salt` keeps two properties' cases apart. */
export function propCases(n: number, salt = 0): PropCase[] {
  return Array.from({ length: n }, (_, i) => {
    const seed = caseSeed(i, (BASE_SEED + Math.imul(salt, 0x27d4eb2d)) >>> 0);
    return { i, seed, rng: new Rng(seed), tag: `seed=${seed} case=${i} (base ${BASE_SEED})` };
  });
}

/** Runs `body` over `n` cases, stopping at the first failure, whose message is led by the case's tag. */
export function forCases(n: number, salt: number, body: (c: PropCase) => void): void {
  for (const c of propCases(n, salt)) {
    try {
      body(c);
    } catch (error) {
      if (error instanceof Error) error.message = `${c.tag}: ${error.message}`;
      throw error;
    }
  }
}

/** As forCases, for an asynchronous body. */
export async function forCasesAsync(n: number, salt: number, body: (c: PropCase) => Promise<void>): Promise<void> {
  for (const c of propCases(n, salt)) {
    try {
      await body(c);
    } catch (error) {
      if (error instanceof Error) error.message = `${c.tag}: ${error.message}`;
      throw error;
    }
  }
}
