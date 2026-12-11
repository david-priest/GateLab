// @vitest-environment jsdom
//
// A FlowJo 11 workbench names a Boolean operand by population UUID. Two root populations both
// named "Cells" (rectangles drawn around event 0 and around event 2) share one path, and the
// reader used to hand the importer that path alone: a NOT of the FIRST negated the second after
// GateLab wrote the .flowjo and read it back ([0, 1] in place of [1, 2]), and an AND with the first
// took the second. Each population is counted before and after the round trip. A FlowJo 10
// document, which names an operand by path alone, cannot say which of the two it means: such an
// operand is refused by name rather than taken as either. Same harness as flowjo11Export.test.ts.
// Synthetic names.

import { describe, expect, it } from "vitest";
import { parseFcs } from "./fcs";
import { writeFcs } from "./fcsExport";
import { Sample } from "./sample";
import { exportFlowJo11Workbench } from "./flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "./flowjo11Workbench";
import { applyGatingStrategy } from "./populations";
import { WSP_POPULATION_ID_ATTR } from "./flowjoWorkspace";
import { linkChildToParent, newGate, newGateRef, newPopulation, newRootPopulation, type Gate, type PopulationMap } from "./models";
import { importGatingOnto, memberships, treePopulations } from "../headless/headless";

const RANGE = 262144;
const CHANNELS = ["FSC-A", "SSC-A"];
const EVENTS: [number, number][] = [[10000, 50000], [50000, 50000], [100000, 50000]];

function fcsBytes(events: [number, number][]): Uint8Array {
  const columns = CHANNELS.map((_, c) => Float32Array.from(events.map((e) => e[c])));
  return writeFcs(columns, CHANNELS.map((name) => ({ name, desc: "", range: RANGE })), { keywords: [["$CYT", "Synthetic cytometer"]] });
}
const openSample = (b: Uint8Array) => new Sample(parseFcs(b.slice().buffer as ArrayBuffer));
const rect = (name: string, x0: number, x1: number) =>
  newGate(name, "rectangle", "FSC-A", "SSC-A", [[x0, 0], [x1, 0], [x1, 100000], [x0, 100000]]);
const ids = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
};
const indices = (m: Uint8Array) => Array.from(m).flatMap((v, i) => (v ? [i] : []));

function build(secondName: string) {
  const gates: Record<string, Gate> = {};
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const first = rect("First", 0, 20000); // event 0
  const second = rect("Second", 80000, 120000); // event 2
  const wide = rect("Wide", 0, 60000); // events 0 and 1
  for (const g of [first, second, wide]) gates[g.gate_id] = g;
  const add = (name: string, refs: ReturnType<typeof newGateRef>[]) => {
    const p = newPopulation(name, refs, root.population_id, "and");
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, root.population_id);
    return p.population_id;
  };
  const named = {
    cells: add("Cells", [newGateRef(first.gate_id, true)]),
    second: add(secondName, [newGateRef(second.gate_id, true)]),
    wide: add("Wide", [newGateRef(wide.gate_id, true)]),
    outside: add("Outside first", [newGateRef(first.gate_id, false)]),
    both: add("First and wide", [newGateRef(first.gate_id, true), newGateRef(wide.gate_id, true)]),
  };
  return { gates, gate_order: [first.gate_id, second.gate_id, wide.gate_id], populations, root_population_id: root.population_id, named };
}

/** The tree counted on the file, the workbench's FlowJo 10 form, and that form read back by path. */
function roundTrip(secondName: string, strip = false) {
  const bytes = fcsBytes(EVENTS);
  const t = build(secondName);
  const sample = openSample(bytes);
  const masks = applyGatingStrategy(t.gates, t.populations, t.root_population_id, sample.gateAssayData()).masks;
  const before = Object.fromEntries(Object.entries(t.named).map(([k, id]) => [k, indices(masks[id])]));
  const result = exportFlowJo11Workbench({
    samples: [{ sample, fileName: "D1.fcs", gates: t.gates, gate_order: t.gate_order, populations: t.populations, root_population_id: t.root_population_id }],
    fcsFolder: "/Users/D1/data", name: "synthetic", uuid: ids(),
  });
  let text = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(result.bytes));
  // A FlowJo 10 document names an operand by its path alone.
  if (strip) text = text.replace(new RegExp(` ${WSP_POPULATION_ID_ATTR}="[^"]*"`, "g"), "");
  const g = importGatingOnto(openSample(bytes), "D1.fcs", text, "synthetic.flowjo");
  const got = memberships(g);
  const after: Record<string, number[]> = {};
  for (const p of treePopulations(g.tree)) after[p.path.join("/")] = indices(got[p.id]);
  return { before, after, text, refusals: g.refusals.map((r) => r.message) };
}

describe("FlowJo 11 Boolean operands among same-named siblings", () => {
  it("names each operand by its population UUID", () => {
    const { text } = roundTrip("Cells");
    const dependents = [...text.matchAll(/<Dependent [^>]*\/>/g)].map((m) => m[0]);
    expect(dependents.length).toBeGreaterThan(0);
    for (const d of dependents) expect(d).toMatch(new RegExp(`${WSP_POPULATION_ID_ATTR}="[0-9a-f-]+"`));
  });

  it("a NOT and an AND keep the sibling they named before the round trip", () => {
    const { before, after } = roundTrip("Cells");
    expect(before).toEqual({ cells: [0], second: [2], wide: [0, 1], outside: [1, 2], both: [0] });
    expect(after["Outside first"]).toEqual([1, 2]);
    expect(after["First and wide"]).toEqual([0]);
  });

  it("control: with distinct sibling names both survive", () => {
    const { before, after } = roundTrip("Other cells");
    expect(before.outside).toEqual([1, 2]);
    expect(after["Outside first"]).toEqual([1, 2]);
    expect(after["First and wide"]).toEqual([0]);
  });

  it("an operand named by a path two siblings share, with no UUID, is refused by name, not guessed", () => {
    const { after, refusals } = roundTrip("Cells", true);
    expect(after["Outside first"]).toBeUndefined();
    expect(after["First and wide"]).toBeUndefined();
    expect(refusals.join("\n")).toContain(`"Outside first" is a complement that was skipped: more than one population is named "Cells" there`);
    expect(refusals.join("\n")).toContain(`"First and wide" is an intersection that was skipped: more than one population is named "Cells" there`);
    // With distinct names, the path alone is enough.
    const plain = roundTrip("Other cells", true);
    expect(plain.after["Outside first"]).toEqual([1, 2]);
    expect(plain.after["First and wide"]).toEqual([0]);
  });
});
