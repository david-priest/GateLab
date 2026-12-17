// @vitest-environment jsdom
// The .cef export, counted: a GateLab gate is written, the file is read back as Chorus's gates,
// and the events each population holds are compared with the events GateLab's gate holds.
import { describe, expect, it } from "vitest";
import { cefBytes } from "./chorusExperiment.test";
import { chorusToGatingML, readChorusExperiment } from "./chorusExperiment";
import { exportChorusExperiment, type ChorusExportChannel } from "./chorusExport";
import { importGatingML, type GatingMLResult } from "./gatingml";
import { getGateMask } from "./gates";
import { transformFromSpec } from "./sample";
import { UNBOUNDED, newQuadrantGate, type Gate, type PolyRectGate, type PopulationMap, type TransformSpec } from "./models";

const CHANNELS = ["Time", "FSC-A", "FSC-H", "FSC-W", "SSC (Imaging)-A", "SSC (Imaging)-H", "BUV805-A", "BV421-A", "PE-A", "BV711-A", "Max Intensity (SSC (Imaging))"];
const channels: ChorusExportChannel[] = CHANNELS.map((c) => ({ key: c, pnn: c }));

/** The S8's display keywords for the colour channels, as chorusExport.test.ts gives them. */
function keywords(): Record<string, string> {
  const kw: Record<string, string> = { $PAR: String(CHANNELS.length) };
  const r: Record<string, string> = { "BUV805-A": "462662", "BV421-A": "54006", "PE-A": "42898", "BV711-A": "21475" };
  CHANNELS.forEach((name, i) => {
    kw[`$P${i + 1}N`] = name;
    kw[`$P${i + 1}R`] = "2147483648";
    if (r[name]) { kw[`P${i + 1}M`] = "7"; kw[`P${i + 1}MS`] = r[name]; }
  });
  return kw;
}

const importTree = (bytes: Uint8Array, kw: Record<string, string>): GatingMLResult =>
  importGatingML(chorusToGatingML(readChorusExperiment(bytes), 0, { keywords: kw }).gatingMl, CHANNELS, {}, "flow");

/** The events of `points` (raw x, y on the gate's own channels) a gate holds. */
function members(gate: Gate, points: [number, number][], quadrant?: number): number[] {
  const column = (channel: string) => {
    const axis = channel === gate.x_channel ? 0 : 1;
    const spec = gate.space === "display" ? gate.transforms?.[channel] : undefined;
    return Float64Array.from(points, (p) => (spec ? transformFromSpec(spec).forward(p[axis]) : p[axis]));
  };
  return Array.from(getGateMask(gate, { n: points.length, column } as never, quadrant));
}

/** A tree with `gate` and its populations added beneath the root. */
function withGate(tree: GatingMLResult, gate: Gate, pops: { id: string; name: string; quadrant?: number }[]) {
  const root = tree.populations[tree.root_population_id];
  const populations: PopulationMap = { ...tree.populations };
  for (const pop of pops) {
    populations[pop.id] = {
      population_id: pop.id, name: pop.name, gate_logic: "and", parent_id: root.population_id, children: [], event_count: null, percent_of_parent: null,
      gate_refs: [{ gate_id: gate.gate_id, include: true, ...(pop.quadrant ? { quadrant: pop.quadrant } : {}) }],
    };
  }
  populations[root.population_id] = { ...root, children: [...root.children, ...pops.map((pop) => pop.id)] };
  return { gates: { ...tree.gates, [gate.gate_id]: gate } as Record<string, Gate>, populations };
}

/** The gate of the population named `name` in a tree read back from a .cef. */
function gateOf(tree: GatingMLResult, name: string): Gate {
  const pop = Object.values(tree.populations).find((p) => p.name === name);
  expect(pop, `population "${name}" in the exported file`).toBeDefined();
  return tree.gates[pop!.gate_refs[0].gate_id];
}

describe("the .cef export, counted", () => {
  it("writes a rectangle held as four corners with its height", () => {
    const source = cefBytes();
    const kw = keywords();
    const tree = importTree(source, kw);
    const singlets = Object.values(tree.gates).find((g) => g.name === "Singlets") as PolyRectGate;
    expect(singlets.vertices).toHaveLength(4);
    // FSC-W from 1000 to 3000: one event inside, one below and one above.
    const xs = singlets.vertices.map((v) => v[0]);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const events: [number, number][] = [[x, 2000], [x, 500], [x, 3500]];
    expect(members(singlets, events)).toEqual([1, 0, 0]);
    const result = exportChorusExperiment({ source, channels, keywords: kw, gates: tree.gates, populations: tree.populations, root_population_id: tree.root_population_id });
    expect(members(gateOf(importTree(result.bytes, kw), "Singlets"), events)).toEqual([1, 0, 0]);
  });

  it("writes each quadrant population as its own quadrant", () => {
    const source = cefBytes();
    const kw = keywords();
    const tree = importTree(source, kw);
    const quad = newQuadrantGate("CD4_CD8", "FSC-A", "SSC (Imaging)-A", [100000, 100000]);
    const added = withGate(tree, quad, [1, 2, 3, 4].map((q) => ({ id: `pop-q${q}`, name: `Q${q}_cells`, quadrant: q })));
    // One event in each quadrant: Q1 x- y+, Q2 x+ y+, Q3 x+ y-, Q4 x- y-.
    const events: [number, number][] = [[50000, 150000], [150000, 150000], [150000, 50000], [50000, 50000]];
    const result = exportChorusExperiment({ source, channels, keywords: kw, ...added, root_population_id: tree.root_population_id });
    expect(result.skipped).toEqual([]);
    const back = importTree(result.bytes, kw);
    for (const q of [1, 2, 3, 4]) {
      const held = members(quad, events, q);
      expect(held).toEqual(events.map((_, i) => (i === q - 1 ? 1 : 0)));
      expect(members(gateOf(back, `Q${q}_cells`), events), `Q${q}`).toEqual(held);
    }
  });

  it("traces a polygon drawn in GateLab's own logicle into Chorus's display", () => {
    const source = cefBytes();
    const kw = keywords();
    const tree = importTree(source, kw);
    const logicle = { kind: "logicle" as const, T: 262144, W: 0.5, M: 4.5, A: 0 };
    const forward = transformFromSpec(logicle).forward;
    const corners: [number, number][] = [[-200, -200], [100000, -200], [-200, 100000]];
    const gate: PolyRectGate = {
      gate_id: "drawn-1", name: "CD8_low", gate_type: "polygon", x_channel: "PE-A", y_channel: "BV711-A", space: "display",
      vertices: corners.map(([x, y]) => [forward(x), forward(y)] as [number, number]), transforms: { "PE-A": logicle, "BV711-A": logicle }, color: "#000000", label_offset: null,
    };
    const added = withGate(tree, gate, [{ id: "pop-drawn", name: "CD8_low" }]);
    const result = exportChorusExperiment({ source, channels, keywords: kw, ...added, root_population_id: tree.root_population_id });
    const back = gateOf(importTree(result.bytes, kw), "CD8_low") as PolyRectGate;
    // The two axis-aligned edges are straight in any display; the third is traced.
    expect(back.vertices.length).toBeGreaterThan(3);
    // 40,401 events on a log-spaced grid from 0 to 100,000 on both channels.
    const events: [number, number][] = [];
    for (let i = 0; i <= 200; i++) for (let j = 0; j <= 200; j++) events.push([10 ** (i / 40) - 1, 10 ** (j / 40) - 1]);
    const held = members(gate, events), read = members(back, events);
    const count = held.reduce((n, v) => n + v, 0);
    const differing = held.filter((v, i) => v !== read[i]).length;
    expect(count).toBe(22767);
    // Written as its three corners, 15,952 of these events changed side; traced, 7 do.
    expect(differing).toBeLessThanOrEqual(10);
  });
});

// A rectangle with an open side (+-UNBOUNDED, as Gating-ML import and the bisector give it) held
// in display space went through the display's inverse, which takes UNBOUNDED to Infinity, and
// formatDouble writes Infinity as 0.0: the open side was written at 0 and Chorus's gate held other
// events. The open side is now written as a raw-space one is, unbounded.
describe("the .cef export of a rectangle with an open side, counted", () => {
  const cases: { label: string; channel: string; spec: TransformSpec | null; low: number; events: number[] }[] = [
    // asinh(x/5) from 2 (raw 18.13) up: raw 10 is below, 1,000 and 100,000 inside.
    { label: "on an arcsinh axis", channel: "FSC-A", spec: { kind: "asinh", cofactor: 5 }, low: 2, events: [10, 1000, 100000] },
    // logicle from raw 1,000 up: raw 500 below, 5,000 and 1,000,000 inside.
    { label: "on a logicle axis", channel: "PE-A", spec: { kind: "logicle", T: 262144, W: 0.5, M: 4.5, A: 0 }, low: 1000, events: [500, 5000, 1000000] },
    // raw from 1,000 up, which was already written unbounded.
    { label: "in raw values", channel: "FSC-A", spec: null, low: 1000, events: [500, 5000, 1000000] },
  ];
  for (const c of cases) {
    it(`keeps the open side open ${c.label}`, () => {
      const source = cefBytes();
      const kw = keywords();
      const tree = importTree(source, kw);
      const y = "SSC (Imaging)-A";
      const low = c.spec && c.spec.kind === "logicle" ? transformFromSpec(c.spec).forward(c.low) : c.low;
      const gate: PolyRectGate = {
        gate_id: "open-1", name: "Large", gate_type: "rectangle", x_channel: c.channel, y_channel: y,
        vertices: [[low, -UNBOUNDED], [UNBOUNDED, -UNBOUNDED], [UNBOUNDED, UNBOUNDED], [low, UNBOUNDED]],
        bounds: "half-open", color: "#000000", label_offset: null,
        ...(c.spec ? { space: "display" as const, transforms: { [c.channel]: c.spec, [y]: c.spec } } : { space: "raw" as const }),
      };
      const added = withGate(tree, gate, [{ id: "pop-open", name: "Large" }]);
      const events: [number, number][] = c.events.map((v) => [v, 1000]);
      expect(members(gate, events)).toEqual([0, 1, 1]);
      const result = exportChorusExperiment({ source, channels, keywords: kw, ...added, root_population_id: tree.root_population_id });
      expect(result.skipped).toEqual([]);
      const back = gateOf(importTree(result.bytes, kw), "Large") as PolyRectGate;
      expect(members(back, events), JSON.stringify(back.vertices)).toEqual([0, 1, 1]);
    });
  }
});

describe("the .cef export of a gate in display space with no recorded transform (T-D4), counted", () => {
  // A legacy mass cytometry gate: its vertices are asinh(x / 5) values, read through the file's
  // gating column. On two channels Chorus shows linear, the written vertices are raw, 5 sinh(v).
  const asinh5: TransformSpec = { kind: "asinh", cofactor: 5 };
  const legacy = (gate_type: "rectangle" | "polygon", vertices: [number, number][]): Gate =>
    ({ gate_id: `legacy-${gate_type}`, name: `Legacy ${gate_type}`, gate_type, x_channel: "FSC-A", y_channel: "SSC (Imaging)-A", vertices, color: "#377eb8", label_offset: null, space: "display" }) as Gate;
  /** Events at raw values, held by the legacy gate as GateLab counts it: through asinh(x / 5). */
  const counted = (gate: Gate, points: [number, number][]) => members({ ...gate, transforms: { "FSC-A": asinh5, "SSC (Imaging)-A": asinh5 } } as Gate, points);

  it("writes such a gate as before where the file reads its axes raw (flow)", () => {
    const source = cefBytes();
    const kw = keywords();
    const base = importTree(source, kw);
    const gate = legacy("rectangle", [[200, 100], [500, 100], [500, 400], [200, 400]]);
    const tree = withGate(base, gate, [{ id: "pop-legacy", name: "Legacy" }]);
    const input = { source, channels, keywords: kw, gates: tree.gates, populations: tree.populations, root_population_id: base.root_population_id };
    const result = exportChorusExperiment({ ...input, unrecordedTransform: () => ({ kind: "identity" }) });
    const points: [number, number][] = [[300, 200], [100, 200], [300, 450], [499, 399]];
    expect(members(gateOf(importTree(result.bytes, kw), "Legacy"), points)).toEqual([1, 0, 0, 1]);
  });

  for (const [kind, vertices] of [
    ["rectangle", [[2, 1], [5, 1], [5, 4], [2, 4]]],
    ["polygon", [[2, 1], [6, 1.5], [5, 4], [2.5, 3.5]]],
  ] as const) {
    it(`holds the events GateLab counts in a legacy ${kind}, and is left out, named, without the file's reading`, () => {
      const source = cefBytes();
      const kw = keywords();
      const gate = legacy(kind, vertices.map((v) => [v[0], v[1]] as [number, number]));
      const base = importTree(source, kw);
      const tree = withGate(base, gate, [{ id: "pop-legacy", name: "Legacy" }]);
      const input = { source, channels, keywords: kw, gates: tree.gates, populations: tree.populations, root_population_id: base.root_population_id };
      const refused = exportChorusExperiment(input);
      expect(refused.skipped).toContainEqual({ name: "Legacy", why: expect.stringMatching(/Legacy \w+.*records no transform/) });
      const result = exportChorusExperiment({ ...input, unrecordedTransform: (channel) => (channel === "FSC-A" || channel === "SSC (Imaging)-A" ? asinh5 : { kind: "identity" }) });
      expect(result.skipped.map((k) => k.name)).not.toContain("Legacy");
      // Raw events spread over the gate and around it, away from its edges.
      const points: [number, number][] = [];
      for (let i = 0; i <= 16; i++) for (let j = 0; j <= 16; j++) points.push([5 * Math.sinh(1.25 + i * 0.3125 + 0.07), 5 * Math.sinh(0.5 + j * 0.25 + 0.05)]);
      const want = counted(gate, points);
      expect(want.filter(Boolean).length).toBeGreaterThan(10);
      expect(want.filter((v) => !v).length).toBeGreaterThan(10);
      expect(members(gateOf(importTree(result.bytes, kw), "Legacy"), points)).toEqual(want);
    });
  }
});
