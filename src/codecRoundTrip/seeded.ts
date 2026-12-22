// A small seeded generator for the codec round-trip tests: no dependency, the same cases on every
// run, and a seed printed with every failure so a case can be replayed by itself.
//
//   GATELAB_CODEC_SEED=1234 npx vitest run src/codecRoundTrip
//
// replays the run that printed seed 1234.

/** mulberry32: a 32-bit seeded uniform in [0, 1). */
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

/** The base seed: GATELAB_CODEC_SEED when set, else a fixed one. */
export function baseSeed(): number {
  const env = typeof process !== "undefined" ? process.env.GATELAB_CODEC_SEED : undefined;
  const n = env ? Number(env) : NaN;
  return Number.isFinite(n) ? n >>> 0 : 20261220;
}

export interface Gen {
  readonly seed: number;
  next(): number;
  int(lo: number, hi: number): number;
  pick<T>(xs: readonly T[]): T;
  bool(p?: number): boolean;
  string(alphabet: readonly string[], min: number, max: number): string;
}

export function gen(seed: number): Gen {
  const r = mulberry32(seed);
  return {
    seed,
    next: r,
    int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
    pick: (xs) => xs[Math.floor(r() * xs.length)],
    bool: (p = 0.5) => r() < p,
    string(alphabet, min, max) {
      const n = min + Math.floor(r() * (max - min + 1));
      let s = "";
      for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)];
      return s;
    },
  };
}

/**
 * Run `cases` seeded cases. The seed of case i is the base seed plus i, and a failure names it,
 * so `GATELAB_CODEC_SEED=<seed>` with `cases` 1 replays that case alone.
 */
export function forSeeds(cases: number, body: (g: Gen, label: string) => void): void {
  const base = baseSeed();
  const n = process.env.GATELAB_CODEC_SEED ? 1 : cases;
  for (let i = 0; i < n; i++) {
    const seed = (base + i) >>> 0;
    const label = `seed=${seed} (replay: GATELAB_CODEC_SEED=${seed})`;
    try {
      body(gen(seed), label);
    } catch (cause) {
      if (cause instanceof Error && !cause.message.includes(label)) cause.message = `${label}: ${cause.message}`;
      throw cause;
    }
  }
}

/** ASCII letters and digits. */
export const ALNUM = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"];
/** Characters that a text codec must carry: delimiters, quotes, markup, spaces, non-ASCII. */
export const AWKWARD = [
  ..."|/\\,;:=<>&\"'`~!#%@_-+*.()[]{}? ",
  "\t", "\f", "\r", "\n",
  "é", "γ", "ż", "µ", "°", "–", "日", "本", "\u{1F9EA}",
];
