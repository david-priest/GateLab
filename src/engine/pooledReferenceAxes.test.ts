// E14: a pooled plot draws each file's events through that file's own display transform while
// keeping the first file's axes. Synthetic D1 and D2 are the same three CyTOF events, CD3 raw
// [10, 100, 200], displayed at arcsinh cofactor 5 (D1) and 50 (D2). Both pass the pool's
// compatibility check, so the same raw value must land on the same coordinate in the pooled
// cloud (or D2 must be refused with a reason).
import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "./hierarchies";
import type { FcsFile } from "./fcs";
import { figureHierarchies, prepareFigureSource, resolvePopulationInTree } from "./figure";
import { defaultIllustrationConfig, figureStyle } from "./figureDefaults";
import { newGate, newPopulation, newRootPopulation } from "./models";
import { buildPooledPlotPayload, poolCompatibility, type PooledMember } from "./pooledPlot";
import { computePooledGatingStrategy, computePooledMultiPopStrategy, type StrategyMember } from "./pooledStrategy";
import { Sample } from "./sample";
import { initialCoreState } from "../store";

const RAW = [10, 100, 200];

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 3,
  instrument: "cytof",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "Nd142Di", marker: "CD3", bits: 32, range: 1e6 },
    { index: 1, name: "Nd144Di", marker: "CD4", bits: 32, range: 1e6 },
  ],
  columns: [Float32Array.from(RAW), Float32Array.from(RAW)],
});

function fixture() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const sample0 = new Sample(fcs());
  const [x, y] = sample0.channels.map((c) => c.key);
  // A gate every event passes, raw 0..1000 on both axes, so every step keeps all three events.
  const gate = { ...newGate("All_gate", "rectangle", x, y, [[0, 0], [1000, 1000]]), space: "raw" as const };
  const pop = newPopulation("Cells", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  root.children = [pop.population_id];
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations: { [root.population_id]: root, [pop.population_id]: pop },
    root_population_id: root.population_id,
    active_population_id: pop.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  const trees = figureHierarchies(state);
  const prepared = (id: string, cofactor: number) => {
    const sample = new Sample(fcs(), { cytofCofactor: cofactor });
    return prepareFigureSource({ id, name: `${id}.fcs`, sample, hierarchyId: DEFAULT_HIERARCHY_ID }, trees[DEFAULT_HIERARCHY_ID], state);
  };
  return { state, trees, root, pop, x, y, prepared };
}

/** The display coordinate the first file gives each raw value. */
function referenceCoordinates(sample: Sample, channel: string): number[] {
  return Array.from(sample.displayColumn(sample.index(channel)!));
}

describe("E14: pooled panels put tied raw values on one coordinate", () => {
  it("the two files differ only in display cofactor, and the pool accepts both", () => {
    const f = fixture();
    const d1 = f.prepared("D1", 5).sample;
    const d2 = f.prepared("D2", 50).sample;
    expect(poolCompatibility(d1, d2, f.x, f.y)).toBeNull();
    expect(d1.transformSpec(f.x)).toEqual({ kind: "asinh", cofactor: 5 });
    expect(d2.transformSpec(f.x)).toEqual({ kind: "asinh", cofactor: 50 });
  });

  it("Layout/Illustration pooled plot: D2's raw 100 is drawn where D1's raw 100 is", () => {
    const f = fixture();
    const member = (id: string, cofactor: number): PooledMember => {
      const source = f.prepared(id, cofactor);
      const populationId = resolvePopulationInTree(f.root.population_id, source.tree, f.trees, DEFAULT_HIERARCHY_ID).id;
      return { id, name: `${id}.fcs`, sample: source.sample, tree: source.tree, gating: source.gating, populationId };
    };
    const members = [member("D1", 5), member("D2", 50)];
    const payload = buildPooledPlotPayload(members, f.x, f.y, {}, { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 }, f.trees)!;
    expect(payload.count).toBe(6);
    const xs = payload.config.x as number[];
    expect(xs).toHaveLength(6);
    const ref = referenceCoordinates(members[0].sample, f.x).sort((a, b) => a - b);
    const d1 = xs.slice(0, 3).sort((a, b) => a - b);
    const d2 = xs.slice(3).sort((a, b) => a - b);
    expect(d1).toEqual(ref);
    // Identical raw events must coincide on the shared (D1) axis.
    expect(d2).toEqual(d1);
  });

  it("pooled Strategy: D2's points sit at D1's coordinates for the same raw values", () => {
    const f = fixture();
    const member = (id: string, cofactor: number): StrategyMember => {
      const source = f.prepared(id, cofactor);
      return { id, name: source.name, sample: source.sample, tree: source.tree, gating: source.gating, populationId: f.pop.population_id };
    };
    const members = [member("D1", 5), member("D2", 50)];
    const pooled = computePooledGatingStrategy(members, f.trees, { fullPath: true, maxEvents: 0 });
    expect(pooled.leftOut).toEqual([]);
    expect(pooled.steps).toHaveLength(1);
    const xs = pooled.steps[0].x;
    expect(xs).toHaveLength(6);
    expect(xs.slice(3)).toEqual(xs.slice(0, 3));
  });
});

/** The points of a cloud inside a display-space rectangle given by its corners. */
function inside(xs: number[], ys: number[], corners: [number, number][]): number {
  const [x0, x1] = [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))];
  const [y0, y1] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
  return xs.filter((x, i) => x >= x0 && x <= x1 && ys[i] >= y0 && ys[i] <= y1).length;
}

describe("pooled panels: a gate drawn around raw 100 holds, on screen, the events it counts", () => {
  // Cells (every event) → Mid, a raw gate around 100 on both axes: event 1 of each file.
  function gated() {
    const f = fixture();
    const mid = { ...newGate("Mid_gate", "rectangle", f.x, f.y, [[50, 50], [150, 150]]), space: "raw" as const };
    const midPop = newPopulation("Mid", [{ gate_id: mid.gate_id, include: true }], f.pop.population_id);
    f.state.gates[mid.gate_id] = mid;
    f.state.gate_order = [...f.state.gate_order, mid.gate_id];
    f.state.populations[midPop.population_id] = midPop;
    f.state.populations[f.pop.population_id] = { ...f.state.populations[f.pop.population_id], children: [midPop.population_id] };
    const trees = figureHierarchies(f.state);
    const prepared = (id: string, cofactor: number) =>
      prepareFigureSource({ id, name: `${id}.fcs`, sample: new Sample(fcs(), { cytofCofactor: cofactor }), hierarchyId: DEFAULT_HIERARCHY_ID }, trees[DEFAULT_HIERARCHY_ID], f.state);
    return { ...f, trees, mid, midPop, prepared };
  }

  it("Layout/Illustration pooled plot: Mid counts 2 of 6 and both are inside its drawn boundary", () => {
    const g = gated();
    const members: PooledMember[] = [["D1", 5], ["D2", 50]].map(([id, cofactor]) => {
      const source = g.prepared(id as string, cofactor as number);
      return { id: id as string, name: `${id}.fcs`, sample: source.sample, tree: source.tree, gating: source.gating, populationId: g.pop.population_id };
    });
    const payload = buildPooledPlotPayload(members, g.x, g.y, {}, { ...figureStyle(defaultIllustrationConfig()), maxEvents: 0 }, g.trees)!;
    expect(payload.count).toBe(6);
    const overlay = payload.gates.find((gate) => gate.name === "Mid_gate")!;
    expect([overlay.event_count, overlay.percent_of_parent]).toEqual([2, 33.33]);
    expect(inside(payload.config.x as number[], payload.config.y as number[], overlay.vertices!)).toBe(2);
  });

  it("pooled Strategy: the Mid step counts 2 of 6 and both are inside its drawn boundary", () => {
    const g = gated();
    const members: StrategyMember[] = [["D1", 5], ["D2", 50]].map(([id, cofactor]) => {
      const source = g.prepared(id as string, cofactor as number);
      return { id: id as string, name: source.name, sample: source.sample, tree: source.tree, gating: source.gating, populationId: g.midPop.population_id };
    });
    const pooled = computePooledGatingStrategy(members, g.trees, { fullPath: true, maxEvents: 0 });
    expect(pooled.leftOut).toEqual([]);
    const step = pooled.steps.find((s) => s.gate_name === "Mid_gate")!;
    expect([step.n_before, step.n_after, step.pct_pass]).toEqual([6, 2, 33.3]);
    expect(inside(step.x, step.y, step.displayVertices)).toBe(2);
    // The drawn files hand the reference's axes on, so the back-gated overlay is on them too.
    const midOf = (m: StrategyMember) => m.sample.displayColumn(m.sample.index(g.x)!)[1];
    expect(midOf(pooled.drawn[1])).toBe(midOf(pooled.drawn[0]));
  });

  it("pooled multi-population Strategy: Mid is 2 of 6 and both are inside its drawn boundary", () => {
    const g = gated();
    const members: StrategyMember[] = [["D1", 5], ["D2", 50]].map(([id, cofactor]) => {
      const source = g.prepared(id as string, cofactor as number);
      return { id: id as string, name: source.name, sample: source.sample, tree: source.tree, gating: source.gating, populationId: g.midPop.population_id };
    });
    const pooled = computePooledMultiPopStrategy(members, [g.midPop.population_id], DEFAULT_HIERARCHY_ID, g.trees, { maxEvents: 0, globalScales: {} });
    expect(pooled.leftOut).toEqual([]);
    const node = pooled.nodes.find((n) => n.parent_pop_id === g.pop.population_id)!;
    expect(node.n_events).toBe(6);
    const gate = node.gates.find((entry) => entry.name === "Mid")!;
    expect(gate.percent_of_parent).toBe(33.3);
    expect(inside(node.x, node.y, gate.vertices)).toBe(2);
  });
});
