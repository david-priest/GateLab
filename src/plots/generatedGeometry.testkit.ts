// generatedGeometry.testkit.ts — test support for the generatedGeometry.*.test.ts files (proposal
// B3: generated gate geometry checked against the engine's own membership). Imported by those
// tests only; nothing in the app imports it.
//
// A seeded generator (mulberry32) whose seed every failure message names, and synthetic samples on
// the axes GateLab draws on: flow channels FSC-A, SSC-A, CD3 (FITC-A), CD4 (PE-A) and mass
// cytometry channels CD3 (Nd142Di), CD4 (Nd144Di). The sample construction and the axis setups
// are the minimum copied from drawnCounted.test.ts (#1022), whose helpers are not exported.

import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import type { BiexParams } from "../engine/biex";

/** mulberry32: the same seed draws the same sequence in [0, 1). */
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

/** A seeded generator with the draws the tests use. */
export interface Rng {
  seed: number;
  u(): number;
  /** Uniform in [a, b). */
  range(a: number, b: number): number;
  /** Integer in [a, b]. */
  int(a: number, b: number): number;
  normal(): number;
  pick<T>(xs: readonly T[]): T;
}

export function rng(seed: number): Rng {
  const u = mulberry32(seed);
  return {
    seed,
    u,
    range: (a, b) => a + (b - a) * u(),
    int: (a, b) => a + Math.floor(u() * (b - a + 1)),
    normal: () => Math.sqrt(-2 * Math.log(Math.max(u(), 1e-12))) * Math.cos(2 * Math.PI * u()),
    pick: (xs) => xs[Math.floor(u() * xs.length)],
  };
}

/** The seeds a property runs over: fixed, so a failure names a seed that reproduces it. */
export const seeds = (n: number, from = 1): number[] => Array.from({ length: n }, (_, i) => from + i);

export const FLOWJO_BIEX: BiexParams = {
  maxValue: 262144, pos: 4.418539922, neg: 0, widthBasis: -100, channelRange: 256, tableChannels: 4096,
};

export type Kind = "scatter" | "fluor" | "mass";
export interface ChannelDef { name: string; marker: string | null; kind: Kind }
export const FSC: ChannelDef = { name: "FSC-A", marker: null, kind: "scatter" };
export const SSC: ChannelDef = { name: "SSC-A", marker: null, kind: "scatter" };
export const CD3: ChannelDef = { name: "FITC-A", marker: "CD3", kind: "fluor" };
export const CD4: ChannelDef = { name: "PE-A", marker: "CD4", kind: "fluor" };
export const M_CD3: ChannelDef = { name: "Nd142Di", marker: "CD3", kind: "mass" };
export const M_CD4: ChannelDef = { name: "Nd144Di", marker: "CD4", kind: "mass" };

/** $PnR of every synthetic flow channel: events at 262,143 are a pile at the scale's maximum. */
export const FLOW_RANGE = 262144;

export function makeSample(instrument: "flow" | "cytof", defs: ChannelDef[], cols: ArrayLike<number>[]): Sample {
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: cols[0].length, instrument, keywords: {}, spillover: null,
    channels: defs.map((d, index) => ({ index, name: d.name, marker: d.marker, bits: 32, range: FLOW_RANGE })),
    columns: cols.map((c) => Float32Array.from(c)),
  } as unknown as FcsFile;
  return new Sample(fcs);
}

export const idx = (s: Sample, d: ChannelDef): number => s.channels.findIndex((c) => c.pnn === d.name || c.key === d.name);
export const keyOf = (s: Sample, d: ChannelDef): string => s.channels[idx(s, d)].key;

export interface Setup {
  name: string;
  instrument: "flow" | "cytof";
  x: ChannelDef;
  y: ChannelDef;
  configure(s: Sample): void;
  /** The gate spaces a gate drawn on these axes can be held in ("legacy": a CyTOF gate with no space). */
  spaces: ("raw" | "display" | "legacy")[];
  /** Whether the y axis is a biex axis with a floor events below the table are drawn on. */
  floor?: boolean;
}

const onBiex = (s: Sample, d: ChannelDef) => {
  const i = idx(s, d);
  s.setFluorScale(i, "biex");
  if (!s.setFluorBiexParams(i, FLOWJO_BIEX)) throw new Error("biex refused");
};

export const SETUPS: Setup[] = [
  {
    name: "linear scatter", instrument: "flow", x: FSC, y: SSC, spaces: ["raw", "display"],
    configure: (s) => { s.setScatterScale(idx(s, FSC), "linear"); s.setScatterScale(idx(s, SSC), "linear"); },
  },
  {
    name: "arcsinh scatter", instrument: "flow", x: FSC, y: SSC, spaces: ["raw", "display"],
    configure: (s) => { s.setScatterScale(idx(s, FSC), "arcsinh"); s.setScatterScale(idx(s, SSC), "arcsinh"); },
  },
  {
    name: "logicle", instrument: "flow", x: CD3, y: CD4, spaces: ["raw", "display"],
    configure: (s) => { s.setFluorScale(idx(s, CD3), "logicle"); s.setFluorScale(idx(s, CD4), "logicle"); },
  },
  {
    name: "arcsinh", instrument: "flow", x: CD3, y: CD4, spaces: ["raw", "display"],
    configure: (s) => { s.setFluorScale(idx(s, CD3), "arcsinh"); s.setFluorScale(idx(s, CD4), "arcsinh"); },
  },
  {
    name: "biex", instrument: "flow", x: CD3, y: CD4, spaces: ["raw", "display"], floor: true,
    configure: (s) => { onBiex(s, CD3); onBiex(s, CD4); },
  },
  {
    name: "CyTOF arcsinh", instrument: "cytof", x: M_CD3, y: M_CD4, spaces: ["legacy", "display"],
    configure: () => {},
  },
];

export const defsOf = (setup: Setup): ChannelDef[] => (setup.instrument === "cytof" ? [M_CD3, M_CD4] : [FSC, SSC, CD3, CD4]);

/** A frame per axis the coarse sample spans: [lo, hi] in display units. */
export type Frame = [number, number];

/**
 * The display frame of each axis of a setup, read off a coarse sample spanning the values a
 * channel of that kind takes: negatives on fluorescence, zeros on mass, up to $PnR on flow.
 */
export function setupFrames(setup: Setup): { s0: Sample; xCh: string; yCh: string; fx: Frame; fy: Frame } {
  const span = (k: Kind): number[] => (k === "scatter" ? [0, 1000, 50000, 150000, 250000]
    : k === "fluor" ? [-2000, -200, 0, 200, 2000, 20000, 200000]
    : [0, 1, 10, 100, 1000, 10000]);
  const xs = span(setup.x.kind), ys = span(setup.y.kind);
  const pts: [number, number][] = [];
  for (const x of xs) for (const y of ys) pts.push([x, y]);
  const s0 = buildSample(setup, pts);
  const xCh = keyOf(s0, setup.x), yCh = keyOf(s0, setup.y);
  const frame = (ch: string): Frame => {
    const col = s0.displayColumn(s0.index(ch)!);
    let lo = Infinity, hi = -Infinity;
    for (const v of col) { if (v < lo) lo = v; if (v > hi) hi = v; }
    return [lo, hi];
  };
  return { s0, xCh, yCh, fx: frame(xCh), fy: frame(yCh) };
}

/** A sample of the setup holding the given (x, y) raw events; the other channels hold a constant. */
export function buildSample(setup: Setup, pts: readonly (readonly [number, number])[]): Sample {
  const defs = defsOf(setup);
  const xi = defs.indexOf(setup.x), yi = defs.indexOf(setup.y);
  const cols = defs.map((d, k) => (k === xi ? pts.map((p) => p[0]) : k === yi ? pts.map((p) => p[1]) : pts.map(() => (d.kind === "scatter" ? 50000 : 100))));
  const s = makeSample(setup.instrument, defs, cols);
  setup.configure(s);
  return s;
}

/** Events in a mask, counted. */
export const countOf = (m: ArrayLike<number>): number => { let n = 0; for (let i = 0; i < m.length; i++) if (m[i]) n++; return n; };
