// Position-join properties (proposal B2) of the pooled plots drawn from several files' events:
// the Layout tab's pooled plot (buildPooledPlotPayload) and the Strategy tab's pooled path and
// multi-population grid (computePooledGatingStrategy, computePooledMultiPopStrategy). Each shares
// one point cap out over its files in proportion to their populations, sums the counts and draws a
// gate where every file holds it alike. Checked here: the order of the files changes no count,
// percentage or file's points (beyond the one point a tied remainder moves); with no cap, leaving
// a file out or adding one changes no other file's points; and the cap holds (the first code
// review's E19: a file whose share rounds to nothing is drawn with one point all the same, so the
// pool exceeds its cap). Synthetic files f1 to f6 (D1.fcs to D6.fcs), each file's events in an
// FSC-A range of their own, so a drawn point names its file; nothing here is a real experiment.

import { describe, expect, it } from "vitest";
import { xfId } from "../expectedFailures/xfId";
import { initialCoreState } from "../store";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, prepareFigureSource } from "../engine/figure";
import { defaultIllustrationConfig, figureStyle } from "../engine/figureDefaults";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newPopulation, newRootPopulation } from "../engine/models";
import { buildPooledPlotPayload, type PooledMember } from "../engine/pooledPlot";
import { computePooledGatingStrategy, computePooledMultiPopStrategy, type StrategyMember } from "../engine/pooledStrategy";
import { Sample } from "../engine/sample";
import { forCases, type Rng } from "./prop";

const N = 60;

/**
 * The tree: All Events -> Lymphocytes (SSC-A 0..2500) -> CD4_positive (SSC-A 0..1200), both
 * rectangles on FSC-A x SSC-A, in raw units.
 */
function tree() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const lymphGate = { ...newGate("Lymph_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [1e6, 2500]]), space: "raw" as const };
  const cd4Gate = { ...newGate("CD4_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [1e6, 1200]]), space: "raw" as const };
  const lymph = newPopulation("Lymphocytes", [{ gate_id: lymphGate.gate_id, include: true }], root.population_id);
  const cd4 = newPopulation("CD4_positive", [{ gate_id: cd4Gate.gate_id, include: true }], lymph.population_id);
  root.children = [lymph.population_id];
  lymph.children = [cd4.population_id];
  Object.assign(state, {
    gates: { [lymphGate.gate_id]: lymphGate, [cd4Gate.gate_id]: cd4Gate },
    gate_order: [lymphGate.gate_id, cd4Gate.gate_id],
    populations: { [root.population_id]: root, [lymph.population_id]: lymph, [cd4.population_id]: cd4 },
    root_population_id: root.population_id,
    active_population_id: cd4.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  return { state, trees: figureHierarchies(state), root, lymph, cd4 };
}
type Tree = ReturnType<typeof tree>;

/** File f<k>: `n` events at FSC-A 1000k + 10i (+0..9), SSC-A anywhere in 0..3000 (or as given). */
function fcs(rng: Rng, k: number, n: number, ssc?: number[]): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: n,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from({ length: n }, (_, i) => 1000 * k + 10 * i + rng.int(0, 9)), Float32Array.from({ length: n }, (_, i) => ssc?.[i] ?? rng.int(0, 3000))],
  };
}

interface Member {
  id: string;
  name: string;
  pooled: PooledMember;
  strategy: StrategyMember;
}

function member(t: Tree, rng: Rng, k: number, n: number, ssc?: number[]): Member {
  const sample = new Sample(fcs(rng, k, n, ssc));
  const source = prepareFigureSource({ id: `f${k}`, name: `D${k}.fcs`, sample, hierarchyId: DEFAULT_HIERARCHY_ID }, t.trees[DEFAULT_HIERARCHY_ID], t.state);
  const base = { id: source.id, name: source.name, sample: source.sample, tree: source.tree, gating: source.gating };
  return { id: base.id, name: base.name, pooled: { ...base, populationId: t.cd4.population_id }, strategy: { ...base, populationId: t.cd4.population_id } };
}

/**
 * Files f1..fn of 1 to 8 events. Each file's first event is in CD4_positive (so in every population
 * of the path): the grid's nodes are the first file's (see the reference-node property below),
 * and the other properties are kept apart from that.
 */
function members(t: Tree, rng: Rng, min = 1): Member[] {
  return Array.from({ length: rng.int(min, 6) }, (_, j) => member(t, rng, j + 1, rng.int(1, 8), [rng.int(0, 1000)]));
}

/** Which file each drawn x value is from: each file's events are in an FSC-A range of their own. */
function fileOfX(ms: readonly Member[]): (x: number) => string {
  const ranges = ms.map((m) => {
    const column = m.pooled.sample.displayColumn(m.pooled.sample.index("FSC-A")!);
    return { id: m.id, lo: Math.min(...column), hi: Math.max(...column) };
  });
  return (x) => ranges.find((r) => x >= r.lo && x <= r.hi)?.id ?? "?";
}

/** Each file's drawn x values, sorted, by file id. */
function perFile(xs: readonly number[], ms: readonly Member[]): Record<string, number[]> {
  const of = fileOfX(ms);
  const out: Record<string, number[]> = Object.fromEntries(ms.map((m) => [m.id, [] as number[]]));
  for (const x of xs) (out[of(x)] ??= []).push(x);
  for (const values of Object.values(out)) values.sort((a, b) => a - b);
  return out;
}

/** The three pooled builders, each as: its drawn x values per panel, its counts and gate percentages per panel. */
interface Drawn {
  panels: { key: string; x: number[]; counts: number[]; percents: (number | null)[] }[];
}

const style = figureStyle(defaultIllustrationConfig());

const BUILDERS: Record<string, (t: Tree, ms: readonly Member[], cap: number) => Drawn> = {
  "Layout pooled plot": (t, ms, cap) => {
    const payload = buildPooledPlotPayload(ms.map((m) => m.pooled), "FSC-A", "SSC-A", {}, { ...style, maxEvents: cap }, t.trees);
    if (!payload) return { panels: [] };
    return { panels: [{ key: "plot", x: payload.config.x as number[], counts: [payload.count, Number(payload.config.n_events)], percents: payload.gates.map((g) => g.percent_of_parent ?? null) }] };
  },
  "Strategy path": (t, ms, cap) => {
    const pooled = computePooledGatingStrategy(ms.map((m) => m.strategy), t.trees, { fullPath: true, maxEvents: cap });
    return { panels: pooled.steps.map((step) => ({ key: step.gate_name, x: step.x, counts: [step.n_before, step.n_after, step.n_total], percents: [step.pct_pass, step.pct_total] })) };
  },
  "Strategy grid": (t, ms, cap) => {
    const pooled = computePooledMultiPopStrategy(ms.map((m) => m.strategy), [t.lymph.population_id, t.cd4.population_id], DEFAULT_HIERARCHY_ID, t.trees, { maxEvents: cap, globalScales: {} });
    return { panels: pooled.nodes.map((node) => ({ key: node.node_id, x: node.x, counts: [node.n_events], percents: node.gates.map((g) => g.percent_of_parent ?? null) })) };
  },
};

describe.each(Object.keys(BUILDERS))("%s: pooled by file identity", (name) => {
  const build = BUILDERS[name];

  it("gives every file the same points, and the pool the same counts and percentages, in any order of the files", () => {
    forCases(N, 11, ({ rng, tag }) => {
      const t = tree();
      const ms = members(t, rng, 2);
      const cap = rng.pick([0, Infinity, rng.int(1, 12), rng.int(1, 40)]);
      const shuffled = rng.permute(ms);
      const a = build(t, ms, cap);
      const b = build(t, shuffled, cap);
      expect(b.panels.map((p) => p.key), tag).toEqual(a.panels.map((p) => p.key));
      a.panels.forEach((pa, j) => {
        const pb = b.panels[j];
        expect(pb.counts, `${tag} ${pa.key} counts`).toEqual(pa.counts);
        expect(pb.percents, `${tag} ${pa.key} percentages`).toEqual(pa.percents);
        // The total is the same with no cap. With a cap it is too, but for E19 (below): a file whose
        // share rounds to nothing is drawn with one point, and which files those are can follow a
        // tie broken by the order, so the total is left to the E19 property.
        if (!Number.isFinite(cap) || cap === 0) expect(pb.x.length, `${tag} ${pa.key} points`).toBe(pa.x.length);
        const fa = perFile(pa.x, ms);
        const fb = perFile(pb.x, ms);
        for (const m of ms) {
          if (!Number.isFinite(cap) || cap === 0) {
            expect(fb[m.id], `${tag} ${pa.key}: ${m.id}'s points`).toEqual(fa[m.id]);
          } else {
            // Largest remainders, ties to the file first in the list: a file's share can move by
            // one point with the order (by design), and with the same share its points are the same.
            expect(Math.abs(fb[m.id].length - fa[m.id].length), `${tag} ${pa.key}: ${m.id}'s share`).toBeLessThanOrEqual(1);
            if (fb[m.id].length === fa[m.id].length) expect(fb[m.id], `${tag} ${pa.key}: ${m.id}'s points`).toEqual(fa[m.id]);
          }
        }
        expect(fa["?"] ?? [], `${tag} every point is a file's`).toEqual([]);
      });
    });
  });

  it("changes no other file's points when a file is left out or added, with no cap", () => {
    forCases(N, 12, ({ rng, tag }) => {
      const t = tree();
      const ms = members(t, rng, 2);
      const whole = build(t, ms, 0);
      const out = rng.int(0, ms.length - 1);
      const kept = ms.filter((_, j) => j !== out);
      const dropped = build(t, kept, 0);
      const extra = member(t, rng, 9, rng.int(1, 8));
      const at = rng.int(0, ms.length);
      const added = build(t, [...ms.slice(0, at), extra, ...ms.slice(at)], 0);
      for (const [label, variant, present] of [[`drop ${ms[out].id}`, dropped, kept], [`add f9 at ${at}`, added, [...ms, extra]]] as const) {
        for (const panel of variant.panels) {
          const before = whole.panels.find((p) => p.key === panel.key);
          if (!before) continue;
          const fw = perFile(before.x, [...ms, extra]);
          const fv = perFile(panel.x, present);
          for (const m of kept) expect(fv[m.id], `${tag} ${label}: ${panel.key}: ${m.id}'s points`).toEqual(fw[m.id]);
        }
      }
    });
  });

  // E19 (first code review, 2026-12-10): a file whose share of the cap rounds to nothing is still
  // drawn with one point (Math.max(1, caps[i])), so a cap below the number of files is exceeded.
  // Case 0 is the review's: two files of three events each, cap 1, two points drawn.
  it.fails(`${xfId("E19", name)} E19: ${name} draws more points than its cap when a file's share of the cap rounds to nothing`, () => {
    const t0 = tree();
    const fixed = [member(t0, { int: () => 0 } as unknown as Rng, 1, 3, [10, 20, 30]), member(t0, { int: () => 0 } as unknown as Rng, 2, 3, [10, 20, 30])];
    for (const panel of build(t0, fixed, 1).panels) expect(panel.x.length, `fixed case: files [f1,f2] of 3 events each, cap 1: ${panel.key}`).toBeLessThanOrEqual(1);
    forCases(N, 13, ({ rng, tag }) => {
      const t = tree();
      const ms = members(t, rng, 2);
      const cap = rng.int(1, ms.length + 2);
      for (const panel of build(t, ms, cap).panels) expect(panel.x.length, `${tag} cap ${cap}: ${panel.key}`).toBeLessThanOrEqual(cap);
    });
  });
});

describe("Strategy grid: the pooled grid's nodes", () => {
  // Found by the order property above (not in either review's register): the pooled grid's nodes
  // are the first file's layout (computePooledMultiPopStrategy, referenceNodes), and a file's
  // layout leaves out a node whose parent population is empty in that file (multiStrategyLayout,
  // `if (nTotal === 0) continue`). So when the first file in the list has no events in a parent,
  // that parent's node, its events from every other file and its gate's pooled percentage are not
  // drawn; with another file first they are. Case 0: f1 with no event in Lymphocytes (SSC-A above
  // 2500), f2 with all three in CD4_positive.
  it.fails("[XF:PJ.pooled-node-file-order] draws the same nodes in any order of the files, though the first file has no events in a node's parent", () => {
    const zero = { int: () => 0 } as unknown as Rng;
    const t0 = tree();
    const f1 = member(t0, zero, 1, 3, [2600, 2700, 2800]);
    const f2 = member(t0, zero, 2, 3, [10, 20, 30]);
    const keys = (ms: Member[]) => BUILDERS["Strategy grid"](t0, ms, 0).panels.map((p) => [p.key, p.counts[0], p.x.length]);
    expect(keys([f1, f2]), "fixed case: files [f1 (no Lymphocytes), f2], against [f2, f1]").toEqual(keys([f2, f1]));
    forCases(N, 14, ({ rng, tag }) => {
      const t = tree();
      // Files whose events may all fall outside Lymphocytes.
      const ms = Array.from({ length: rng.int(2, 5) }, (_, j) => member(t, rng, j + 1, rng.int(1, 6)));
      const sorted = (d: Drawn) => d.panels.map((p) => [p.key, p.counts[0], p.x.length]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      expect(sorted(BUILDERS["Strategy grid"](t, rng.permute(ms), 0)), tag).toEqual(sorted(BUILDERS["Strategy grid"](t, ms, 0)));
    });
  });
});
