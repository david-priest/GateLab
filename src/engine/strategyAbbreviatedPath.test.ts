// E12: the Strategy tab with "Full path from root" off (its default) traces a nested population
// from every event of the file instead of from its parent's events.
// Synthetic D1/D2: four events with X = [1, 2, 8, 9]; Parent accepts X 0..3 (events 0, 1);
// Child, under Parent, accepts X 1.5..10, so Child is event 1 alone: 1 of Parent's 2 (50%).
import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "./hierarchies";
import type { FcsFile } from "./fcs";
import { figureHierarchies, prepareFigureSource } from "./figure";
import { newGate, newPopulation, newRootPopulation } from "./models";
import { applyGatingStrategy } from "./populations";
import { Sample } from "./sample";
import { initialCoreState } from "../store";
import { computeGatingStrategy } from "./strategy";
import { computePooledGatingStrategy, type StrategyMember } from "./pooledStrategy";

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 4,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "X", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "Y", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([1, 2, 8, 9]), Float32Array.from([5, 5, 5, 5])],
});

function fixture() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const parentGate = newGate("Parent_gate", "rectangle", "X", "Y", [[0, 0], [3, 10]]);
  const childGate = newGate("Child_gate", "rectangle", "X", "Y", [[1.5, 0], [10, 10]]);
  const parent = newPopulation("Parent", [{ gate_id: parentGate.gate_id, include: true }], root.population_id);
  const child = newPopulation("Child", [{ gate_id: childGate.gate_id, include: true }], parent.population_id);
  root.children = [parent.population_id];
  parent.children = [child.population_id];
  Object.assign(state, {
    gates: { [parentGate.gate_id]: parentGate, [childGate.gate_id]: childGate },
    gate_order: [parentGate.gate_id, childGate.gate_id],
    populations: { [root.population_id]: root, [parent.population_id]: parent, [child.population_id]: child },
    root_population_id: root.population_id,
    active_population_id: child.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  return { state, root, parent, child };
}

describe("E12: abbreviated Strategy path starts from the parent's events", () => {
  it("the engine puts event 1 alone in Child, 1 of Parent's 2", () => {
    const { state, root, parent, child } = fixture();
    const pops = structuredClone(state.populations);
    const { masks } = applyGatingStrategy(state.gates, pops, root.population_id, new Sample(fcs()).gateAssayData());
    expect(Array.from(masks[parent.population_id])).toEqual([1, 1, 0, 0]);
    expect(Array.from(masks[child.population_id])).toEqual([0, 1, 0, 0]);
  });

  it("single file: the last step counts 1 of 2 and plots Parent's events whether or not the full path is shown", () => {
    const { state, root, child } = fixture();
    const sample = new Sample(fcs());
    const full = computeGatingStrategy(sample, state.gates, state.populations, root.population_id, child.population_id, { fullPath: true, maxEvents: 0 });
    const last = full[full.length - 1];
    expect([last.n_before, last.n_after, last.pct_pass]).toEqual([2, 1, 50]);
    // Parent's events, events 0 and 1, in display units.
    const disp = sample.displayColumn(sample.index("X")!);
    expect(last.x).toEqual([disp[0], disp[1]]);

    const short = computeGatingStrategy(sample, state.gates, state.populations, root.population_id, child.population_id, { fullPath: false, maxEvents: 0 });
    expect(short).toHaveLength(1);
    expect([short[0].n_before, short[0].n_after, short[0].pct_pass]).toEqual([2, 1, 50]);
    // Only Parent's events (X = 1, 2) are drawn, not the two outside it.
    expect(short[0].x).toEqual([disp[0], disp[1]]);
  });

  it("pooled D1 + D2: the abbreviated path sums 2 of 4, as the full path does", () => {
    const { state, child } = fixture();
    const trees = figureHierarchies(state);
    const member = (id: string): StrategyMember => {
      const source = prepareFigureSource({ id, name: `${id}.fcs`, sample: new Sample(fcs()), hierarchyId: DEFAULT_HIERARCHY_ID }, trees[DEFAULT_HIERARCHY_ID], state);
      return { id, name: source.name, sample: source.sample, tree: source.tree, gating: source.gating, populationId: child.population_id };
    };
    const members = [member("D1"), member("D2")];
    const full = computePooledGatingStrategy(members, trees, { fullPath: true, maxEvents: 0 });
    const fullLast = full.steps[full.steps.length - 1];
    expect([fullLast.n_before, fullLast.n_after]).toEqual([4, 2]);

    const short = computePooledGatingStrategy(members, trees, { fullPath: false, maxEvents: 0 });
    expect(short.leftOut).toEqual([]);
    expect(short.steps).toHaveLength(1);
    expect([short.steps[0].n_before, short.steps[0].n_after, short.steps[0].pct_pass]).toEqual([4, 2, 50]);
  });
});
