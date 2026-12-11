// @vitest-environment jsdom
//
// A negative population with no positive sibling makes the FlowJo 11 exporter add a helper
// population for its gate. For every file after the first, the helper's gate was looked up by
// name, kind and axes anywhere in the tree. Two parents each hold "Outside cut", a NOT of their own
// rectangle named "Cut": under "First parent" Cut is drawn around event 0, under "Second parent"
// around event 2. Two identical files under one tree, and the same with the second file's second
// Cut tailored to hold events 1 and 2: each file's populations, counted before export, must come
// back the same from the .flowjo. Synthetic names.

import { describe, expect, it } from "vitest";
import { parseFcs } from "./fcs";
import { writeFcs } from "./fcsExport";
import { Sample } from "./sample";
import { exportFlowJo11Workbench, type FlowJo11ExportSample } from "./flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "./flowjo11Workbench";
import { applyGatingStrategy } from "./populations";
import { linkChildToParent, newGate, newGateRef, newPopulation, newRootPopulation, type Gate, type PolyRectGate, type PopulationMap } from "./models";
import { importGatingOnto, memberships, treePopulations } from "../headless/headless";

const RANGE = 262144;
const CHANNELS = ["FSC-A", "SSC-A"];
const EVENTS: [number, number][] = [[10000, 50000], [50000, 50000], [100000, 50000]];

function fcsBytes(events: [number, number][]): Uint8Array {
  const columns = CHANNELS.map((_, c) => Float32Array.from(events.map((e) => e[c])));
  return writeFcs(columns, CHANNELS.map((name) => ({ name, desc: "", range: RANGE })), { keywords: [["$CYT", "Synthetic cytometer"]] });
}
const openSample = (b: Uint8Array) => new Sample(parseFcs(b.slice().buffer as ArrayBuffer));
const box = (x0: number, x1: number): [number, number][] => [[x0, 0], [x1, 0], [x1, 100000], [x0, 100000]];
const rect = (name: string, x0: number, x1: number) => newGate(name, "rectangle", "FSC-A", "SSC-A", box(x0, x1));
const ids = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
};
const indices = (m: Uint8Array) => Array.from(m).flatMap((v, i) => (v ? [i] : []));

function tree(secondCutName: string) {
  const gates: Record<string, Gate> = {};
  const order: string[] = [];
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const gate = (g: Gate) => { gates[g.gate_id] = g; order.push(g.gate_id); return g; };
  const pop = (name: string, g: Gate, include: boolean, parent: string) => {
    const p = newPopulation(name, [newGateRef(g.gate_id, include)], parent, "and");
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, parent);
    return p.population_id;
  };
  const p1 = pop("First parent", gate(rect("First parent", 0, 200000)), true, root.population_id);
  const p2 = pop("Second parent", gate(rect("Second parent", 0, 200000)), true, root.population_id);
  pop("Outside cut", gate(rect("Cut", 0, 20000)), false, p1); // NOT event 0
  const secondCut = gate(rect(secondCutName, 80000, 120000));
  pop("Outside cut", secondCut, false, p2); // NOT event 2
  return { gates, gate_order: order, populations, root_population_id: root.population_id, secondCut: secondCut.gate_id };
}

/** Each population's events by path, root left out. */
function byPath(t: { populations: PopulationMap; root_population_id: string }, masks: Record<string, Uint8Array>) {
  const out: Record<string, number[]> = {};
  const visit = (id: string, path: string) => {
    if (path) out[path] = indices(masks[id]);
    for (const c of t.populations[id].children) visit(c, `${path}/${t.populations[c].name}`);
  };
  visit(t.root_population_id, "");
  return out;
}

/** `tailorSecond`: the second file's second Cut is drawn around events 1 and 2 instead. */
function roundTrip(secondCutName: string, tailorSecond = false) {
  const files = ["D1.fcs", "D2.fcs"].map(() => fcsBytes(EVENTS));
  const t = tree(secondCutName);
  const entries: FlowJo11ExportSample[] = files.map((b, i) => ({
    sample: openSample(b), fileName: `D${i + 1}.fcs`,
    gates: structuredClone(t.gates), gate_order: [...t.gate_order], populations: structuredClone(t.populations), root_population_id: t.root_population_id,
  }));
  if (tailorSecond) (entries[1].gates[t.secondCut] as PolyRectGate).vertices = box(40000, 120000);
  const result = exportFlowJo11Workbench({ samples: entries, fcsFolder: "/Users/D1/data", name: "synthetic", uuid: ids() });
  const text = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(result.bytes));
  return entries.map((e, i) => {
    const before = byPath(e, applyGatingStrategy(e.gates, e.populations, e.root_population_id, e.sample.gateAssayData()).masks);
    const g = importGatingOnto(openSample(files[i]), e.fileName, text, "synthetic.flowjo");
    const masks = memberships(g);
    const after: Record<string, number[]> = {};
    for (const p of treePopulations(g.tree)) after[`/${p.path.join("/")}`] = indices(masks[p.id]);
    return { before, after };
  });
}

/**
 * The re-imported population under a parent with the given name. The import labels a population
 * whose name recurs in the tree with its parent's name ("First parent/Outside cut"), so match on
 * the branch and the name's end rather than one exact path.
 */
const under = (after: Record<string, number[]>, parent: string, name: string) => {
  const hits = Object.keys(after).filter((k) => k.startsWith(`/${parent}/`) && k.endsWith(name));
  if (hits.length !== 1) throw new Error(`${hits.length} populations "${name}" under "${parent}": ${Object.keys(after).join(", ")}`);
  return after[hits[0]];
};

describe("a FlowJo 11 helper gate with a same-named gate in another branch", () => {
  it("each file's negative populations keep their own events", () => {
    const out = roundTrip("Cut");
    for (const f of out) {
      expect(f.before["/First parent/Outside cut"]).toEqual([1, 2]);
      expect(f.before["/Second parent/Outside cut"]).toEqual([0, 1]);
    }
    expect(out.map((f) => under(f.after, "First parent", "Outside cut"))).toEqual([[1, 2], [1, 2]]);
    expect(out.map((f) => under(f.after, "Second parent", "Outside cut"))).toEqual([[0, 1], [0, 1]]);
  });

  it("a file's tailoring of the helper's gate goes with that file", () => {
    const out = roundTrip("Cut", true);
    expect(out.map((f) => f.before["/Second parent/Outside cut"])).toEqual([[0, 1], [0]]);
    expect(out.map((f) => under(f.after, "First parent", "Outside cut"))).toEqual([[1, 2], [1, 2]]);
    expect(out.map((f) => under(f.after, "Second parent", "Outside cut"))).toEqual([[0, 1], [0]]);
  });

  it("control: a distinct gate name keeps both files right", () => {
    const out = roundTrip("Late cut");
    expect(out.map((f) => under(f.after, "First parent", "Outside cut"))).toEqual([[1, 2], [1, 2]]);
    expect(out.map((f) => under(f.after, "Second parent", "Outside cut"))).toEqual([[0, 1], [0, 1]]);
  });
});
