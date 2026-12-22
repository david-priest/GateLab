// @vitest-environment jsdom
// Every field of every gate kind, for every writer: written, or not written for a stated reason
// (design note "GateLab architecture changes against recurring defects", pattern 1). #1027 made a
// new gate KIND fail to compile in each writer; this does the same for a new FIELD on an existing
// kind. The tables below are typed over each kind's keys, so a field added to PolyRectGate,
// QuadrantGate or EllipseGate does not compile here until it has a pair of gates that differ in it
// and a use for each of the six writers. Each use is then checked: two gates that differ only in
// the field give different output where the use says "written", and the same output where it says
// why not. Synthetic file D1 (harness.ts); nothing here is a real experiment.
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { FILES, openForCase, treeFor, type GateKind } from "./harness";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { exportChorusExperiment } from "../engine/chorusExport";
import { exportHierarchyCsv } from "../engine/barcodeScheme";
import { exportGatingML } from "../engine/gatingmlExport";
import { FLOWJO11_CURLY_QUAD_CURL } from "../engine/flowjo11Workbench";
import { UNBOUNDED, type EllipseGate, type Gate, type PolyRectGate, type QuadrantGate } from "../engine/models";
import type { GateRefusal } from "../engine/gateExportResult";
import { importGatingOnto, type GatingTree } from "../headless/headless";

const WRITERS = ["flowjo10", "flowjo11", "chorus", "hierarchyCsv", "gatingml", "gatingmlCytobank"] as const;
type Writer = (typeof WRITERS)[number];

/**
 * Written; not written, for the reason given; or refused: the gate with the field set is not written
 * at all, named in the writer's refusals or stopped with an error.
 */
type Use = "written" | { not: string } | { refused: string };
type Uses = Readonly<Record<Writer, Use>>;
/** Two gates of the base tree's kind that differ only in the field (and what it needs to be read). */
interface FieldCase<G extends Gate> {
  base: GateKind;
  vary: (g: G) => [G, G];
  uses: Uses;
}
/** One case per key of the gate kind: a field added to the kind does not compile until it has one. */
type FieldTable<G extends Gate> = { readonly [K in keyof G]-?: FieldCase<G> };

const sample = () => openForCase(FILES[0], "none");
const key = (pnn: string) => sample().channels.find((ch) => ch.pnn === pnn)!.key;
const uuids = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
};
const chorusSource = () => zipSync({
  "manifest.json": strToU8(JSON.stringify({ chorusVersion: "6.3.0" })),
  "experiment.json": strToU8(JSON.stringify({ experiment: { name: "synthetic", panels: [{ name: "Panel 1", analysis: { gates: [] } }] } })),
}, { mtime: new Date("2026-01-01T00:00:00Z") });

interface Output {
  /** The file's content, not what the writer says about it. */
  text: string;
  /** The gates the writer refused, by id, and the error that stopped it, if one did. */
  refused: string[];
  thrown: string | null;
}

/** What each writer writes for the tree. */
function written(writer: Writer, t: GatingTree): Output {
  try {
    const refused: GateRefusal[] = [];
    const text = writtenText(writer, t, refused);
    return { text, refused: refused.map((r) => r.gate_id), thrown: null };
  } catch (cause) {
    return { text: "", refused: [], thrown: cause instanceof Error ? cause.message : String(cause) };
  }
}

function writtenText(writer: Writer, t: GatingTree, refused: GateRefusal[]): string {
  const s = sample();
  switch (writer) {
    case "flowjo10": {
      const r = exportFlowJoWorkspace({ samples: [{ sample: s, fileName: FILES[0].name, ...t }], now: new Date(0) });
      refused.push(...r.gateRefusals);
      return r.xml;
    }
    case "flowjo11": {
      const r = exportFlowJo11Workbench({ samples: [{ sample: s, fileName: FILES[0].name, ...t }], fcsFolder: "/data", name: "fields", uuid: uuids() });
      refused.push(...r.gateRefusals);
      const files = unzipSync(r.bytes);
      return Object.keys(files).sort().map((name) => `${name}\n${strFromU8(files[name])}`).join("\n");
    }
    case "chorus": {
      const r = exportChorusExperiment({
        source: chorusSource(), channels: s.channels.map((ch) => ({ key: ch.key, pnn: ch.pnn })), keywords: s.fcs.keywords,
        gates: t.gates, populations: t.populations, root_population_id: t.root_population_id,
      });
      refused.push(...r.gateRefusals);
      const files = unzipSync(r.bytes);
      return Object.keys(files).sort().map((name) => `${name}\n${strFromU8(files[name])}`).join("\n");
    }
    case "hierarchyCsv": {
      const out = exportHierarchyCsv(Object.values(t.gates), t.populations, t.root_population_id, "fields", { context: s, cofactor: s.arcsinhCofactor });
      refused.push(...out.gateRefusals);
      return out.csv;
    }
    case "gatingml":
    case "gatingmlCytobank":
      return exportGatingML({ ...t, sample: s, format: writer === "gatingml" ? "standard" : "cytobank", timestamp: "2026-12-15T00:00:00", warnings: [], gateRefusals: refused });
  }
}

/** The base tree with its own gate replaced; a new gate id is followed by the populations' references. */
function withGate(base: GateKind, gate: Gate): GatingTree {
  const t = treeFor(base, "linear", key);
  const old = `g_${base}`;
  const gates = Object.fromEntries(Object.entries(t.gates).map(([id, g]) => (id === old ? [gate.gate_id, gate] : [id, g])));
  const populations = Object.fromEntries(Object.entries(t.populations).map(([id, p]) => [id, {
    ...p, gate_refs: p.gate_refs.map((r) => (r.gate_id === old ? { ...r, gate_id: gate.gate_id } : r)),
  }]));
  return { ...t, gates, populations, gate_order: t.gate_order.map((id) => (id === old ? gate.gate_id : id)) };
}

const baseGate = <G extends Gate>(base: GateKind): G => treeFor(base, "linear", key).gates[`g_${base}`] as G;

/** Every writer writes the field, except those given, which do not or refuse, each with its reason. */
const uses = (others: Partial<Record<Writer, Use>> = {}): Uses =>
  Object.fromEntries(WRITERS.map((w) => [w, others[w] ?? "written"])) as unknown as Uses;
/** No writer writes the field, for the one reason; `refusing` writers refuse the gate instead. */
const none = (why: string, refusing: Partial<Record<Writer, Use>> = {}): Uses =>
  Object.fromEntries(WRITERS.map((w) => [w, refusing[w] ?? { not: why }])) as unknown as Uses;
const not = (why: string): Use => ({ not: why });
const DISPLAY_ONLY = "how the gate is drawn in GateLab; the format has no field for it";
const PROVENANCE = "who made the gate and why, kept in the GateLab workspace only";
/** The hierarchy CSV refuses a quadrant and an ellipse: it has no line for either (gateRefusals). */
const CSV_REFUSES: Partial<Record<Writer, Use>> = { hierarchyCsv: { refused: "the hierarchy CSV has no line for this kind" } };
const assigned = (format: string): Use => not(`${format} names a gate by an id it assigns`);
const FJ_ONLY = not("FlowJo's own value, kept for FlowJo 10 and GateLab's Gating-ML extension; this format is written from the gate's own region");

type Shared = "gate_id" | "name" | "x_channel" | "y_channel" | "space" | "transforms" | "color" | "label_offset" | "provenance";
/**
 * The fields every kind shares, on the kind's base gate. `csv` is the CSV's use for the kind (its
 * refusal of a quadrant or an ellipse); `own` overrides an entry where a kind is written otherwise.
 */
function shared<G extends Gate>(base: GateKind, csv: Partial<Record<Writer, Use>>, own: Partial<Record<Shared, Partial<Record<Writer, Use>>>>): Pick<FieldTable<G>, Shared> {
  const at = (field: Shared, others: Partial<Record<Writer, Use>>): Uses => uses({ ...others, ...own[field], ...csv });
  const all = (use: Use): Partial<Record<Writer, Use>> => Object.fromEntries(WRITERS.map((w) => [w, use]));
  return {
    gate_id: { base, vary: (g) => [g, { ...g, gate_id: "g_other" }], uses: at("gate_id", {
      flowjo10: assigned("FlowJo 10"), flowjo11: assigned("FlowJo 11"), chorus: assigned("FACSChorus"),
      hierarchyCsv: not("the CSV names gates and populations, not ids"),
      gatingml: not("Gating-ML's ids are numbered by the gate's place and named from its name"),
      gatingmlCytobank: not("Gating-ML's ids are numbered by the gate's place and named from its name"),
    }) },
    name: { base, vary: (g) => [g, { ...g, name: "G_renamed" }], uses: at("name", {
      flowjo10: not("FlowJo 10 names the population, not the gate"),
      flowjo11: not("FlowJo 11 names the population, not the gate"),
    }) },
    x_channel: { base, vary: (g) => [g, { ...g, x_channel: key("FL3-A") }], uses: at("x_channel", {}) },
    y_channel: { base, vary: (g) => [g, { ...g, y_channel: key("FL3-A") }], uses: at("y_channel", {}) },
    // Raw, and a display space whose transforms are the identity: the same region.
    space: {
      base,
      vary: (g) => [{ ...g, space: "raw" }, { ...g, space: "display", transforms: { [g.x_channel]: { kind: "identity" }, [g.y_channel]: { kind: "identity" } } }],
      uses: at("space", all(not("an identity display space is the raw space, and is written as it"))),
    },
    // The harness's gate drawn on arcsinh (cofactor 150), and the same display vertices at cofactor 165.
    transforms: { base, vary: () => {
      const a = treeFor(base, "arcsinh", key).gates[`g_${base}`] as G;
      const at165 = Object.fromEntries(Object.entries(a.transforms ?? {}).map(([k, spec]) => [k, spec.kind === "asinh" ? { ...spec, cofactor: 165 } : spec]));
      return [a, { ...a, transforms: at165 }];
    }, uses: at("transforms", {}) },
    color: { base, vary: (g) => [g, { ...g, color: "#e41a1c" }], uses: at("color", { ...all(not(DISPLAY_ONLY)), chorus: "written" }) },
    label_offset: { base, vary: (g) => [g, { ...g, label_offset: [5, 5] }], uses: none(DISPLAY_ONLY, csv) },
    provenance: { base, vary: (g) => [g, { ...g, provenance: { by: "D1 review", rationale: "synthetic", at: "2026-12-15T00:00:00Z" } }], uses: none(PROVENANCE, csv) },
  };
}

/** A polygon on FlowJo's grid, read from a synthetic FlowJo 10 workspace onto D1: FSC-A (linear) by FL1-A (biex). */
function flowJoGridPolygon(): PolyRectGate {
  const ns = 'xmlns:transforms="http://www.isac-net.org/std/Gating-ML/v2.0/transformations" xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes" xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"';
  const vertex = ([x, y]: [number, number]) => `<gating:vertex><gating:coordinate data-type:value="${x}"/><gating:coordinate data-type:value="${y}"/></gating:vertex>`;
  const wsp = `<Workspace ${ns}><SampleList><Sample><DataSet uri="file:D1.fcs"/><Transformations>
    <transforms:linear transforms:minRange="0" transforms:maxRange="262144" transforms:gain="1"><data-type:parameter data-type:name="FSC-A"/></transforms:linear>
    <transforms:biex transforms:length="256" transforms:maxRange="262144" transforms:neg="0" transforms:width="-10" transforms:pos="4.41854"><data-type:parameter data-type:name="FL1-A"/></transforms:biex>
  </Transformations><SampleNode name="D1.fcs" count="10"><Subpopulations><Population name="Grid" count="5"><Gate>
    <gating:PolygonGate eventsInside="1" quadId="-1" gateResolution="256" gating:id="g1">
      <gating:dimension><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
      <gating:dimension><data-type:fcs-dimension data-type:name="FL1-A"/></gating:dimension>
      ${([[20000, -150], [200000, 40], [180000, 150000], [40000, 90000]] as [number, number][]).map(vertex).join("")}
    </gating:PolygonGate></Gate></Population></Subpopulations></SampleNode></Sample></SampleList></Workspace>`;
  const gate = Object.values(importGatingOnto(sample(), FILES[0].name, wsp, "grid.wsp").tree.gates)[0] as PolyRectGate;
  return { ...gate, gate_id: "g_polygon" };
}

/**
 * A FlowJo rectangle on FL1-A by FSC-A, raw and closed, with the axis FlowJo saved it on and, when
 * `open`, opened below by FlowJo's rule with the bound FlowJo saved. The open bound is -UNBOUNDED, as
 * the importer holds one: since #1128 (E15) a bound of -1e9 is counted, and written, as a bound.
 */
function flowJoRectangle(open = true): PolyRectGate {
  const x = key("FL1-A"), y = key("FSC-A");
  const x0 = open ? -UNBOUNDED : 100;
  return {
    gate_id: "g_rectangle", name: "G_rectangle", gate_type: "rectangle", x_channel: x, y_channel: y, space: "raw", bounds: "closed",
    vertices: [[x0, 0], [1000, 0], [1000, 50000], [x0, 50000]], color: "#377eb8", label_offset: null,
    flowjo_axes: { [x]: { kind: "biex", maxValue: 262144, pos: 4.41854, neg: 0, widthBasis: -10, channelRange: 256 } },
    flowjo_bounds: { [x]: [-1e6, null] },
  };
}

const POLY_RECT: FieldTable<PolyRectGate> = {
  ...shared<PolyRectGate>("polygon", {}, {
    // A raw polygon declares no transforms; an identity display space declares them.
    space: { flowjo10: "written", hierarchyCsv: "written" },
  }),
  gate_type: { base: "rectangle", vary: (g) => [g, { ...g, gate_type: "polygon" }], uses: uses({
    chorus: not("FACSChorus draws every gate as a polygon; a rectangle goes as its four corners"),
  }) },
  vertices: { base: "polygon", vary: (g) => [g, { ...g, vertices: g.vertices.map(([x, y], i) => (i === 0 ? [x + 100, y] : [x, y])) }], uses: uses() },
  bounds: { base: "rectangle", vary: (g) => [{ ...g, bounds: "closed" }, { ...g, bounds: "half-open" }], uses: uses({
    chorus: not("FACSChorus polygons take in their edges, so the half-open rectangle is written as the closed one (RT-2; #1065 refuses it)"),
  }) },
  // FlowJo's own values, kept on gates read from a FlowJo workspace: the variants start from such gates.
  flowjo_vertices: {
    base: "polygon",
    vary: () => {
      const g = flowJoGridPolygon();
      // FlowJo's raw value moved within the same grid cell, so the gate's own vertices do not move.
      return [g, { ...g, flowjo_vertices: g.flowjo_vertices!.map(([x, y], i) => (i === 1 ? [x + 0.5, y] : [x, y])) }];
    },
    uses: uses({ flowjo11: FJ_ONLY, chorus: FJ_ONLY, hierarchyCsv: { refused: "the CSV cannot name the FlowJo grid the polygon is drawn on" } }),
  },
  flowjo_axes: {
    base: "rectangle",
    vary: () => {
      const g = flowJoRectangle(false);
      const x = g.x_channel;
      return [g, { ...g, flowjo_axes: { [x]: { ...(g.flowjo_axes![x] as { kind: "biex"; maxValue: number; pos: number; neg: number; widthBasis: number; channelRange: number }), pos: 4.5 } } }];
    },
    uses: uses({ chorus: not("FACSChorus has no saved FlowJo axis; the rectangle is written from its own region"), hierarchyCsv: not("the CSV has no saved FlowJo axis; the rectangle is written from its own region") }),
  },
  flowjo_bounds: {
    base: "rectangle",
    vary: () => {
      const g = flowJoRectangle();
      return [g, { ...g, flowjo_bounds: { [g.x_channel]: [-2e6, null] } }];
    },
    uses: uses({ flowjo11: FJ_ONLY, chorus: FJ_ONLY, hierarchyCsv: FJ_ONLY }),
  },
  flowjo_polygon: {
    base: "polygon",
    vary: (g) => [{ ...g, flowjo_polygon: { quadId: -1, gateResolution: null } }, { ...g, flowjo_polygon: { quadId: -1, gateResolution: 512 } }],
    uses: uses({ flowjo11: FJ_ONLY, chorus: FJ_ONLY, hierarchyCsv: FJ_ONLY }),
  },
};

const GML_QUADRANT: Use = { refused: "Gating-ML has no curved or spider quadrant: the export stops unless their omission is accepted" };
const QUADRANT: FieldTable<QuadrantGate> = {
  ...shared<QuadrantGate>("quadrant", CSV_REFUSES, {
    gate_id: { gatingml: "written" },
    space: { gatingml: "written" },
  }),
  gate_type: { base: "quadrant", vary: (g) => [g, g], uses: none("the kind itself: a quadrant has one gate_type", CSV_REFUSES) },
  center: { base: "quadrant", vary: (g) => [g, { ...g, center: [g.center[0] + 50, g.center[1]] }], uses: uses(CSV_REFUSES) },
  // FlowJo 11's own curl (FlowJo 10 writes any).
  curl: { base: "quadrant", vary: (g) => [g, { ...g, curl: { ...FLOWJO11_CURLY_QUAD_CURL } }], uses: uses({
    ...CSV_REFUSES, gatingml: GML_QUADRANT, gatingmlCytobank: GML_QUADRANT,
    flowjo11: { refused: "FlowJo 11 holds a bend only in its own display channels, on a gate read from a FlowJo 11 workbench; any other curly quadrant is refused by name" },
    chorus: not("FACSChorus draws quadrants straight: the arms are written straight, with a warning naming the gate"),
  }) },
  arms: { base: "spider", vary: (g) => [g, { ...g, arms: { ...g.arms!, down: [g.arms!.down[0] + 50, g.arms!.down[1]] } }], uses: uses({
    ...CSV_REFUSES, gatingml: GML_QUADRANT, gatingmlCytobank: GML_QUADRANT,
    chorus: not("FACSChorus has no spider quadrant: it is written as a crosshair at its centre, with a warning naming the gate"),
  }) },
  quadrant_label_offsets: { base: "quadrant", vary: (g) => [g, { ...g, quadrant_label_offsets: [[5, 5], null, null, null] }], uses: none(DISPLAY_ONLY, CSV_REFUSES) },
};

const ELLIPSE: FieldTable<EllipseGate> = {
  ...shared<EllipseGate>("ellipse", CSV_REFUSES, {
    space: { flowjo10: "written" },
  }),
  gate_type: { base: "ellipse", vary: (g) => [g, g], uses: none("the kind itself: an ellipse has one gate_type", CSV_REFUSES) },
  mean: { base: "ellipse", vary: (g) => [g, { ...g, mean: [g.mean[0] + 50, g.mean[1]] }], uses: uses(CSV_REFUSES) },
  covariance: { base: "ellipse", vary: (g) => [g, { ...g, covariance: [[g.covariance[0][0] * 1.5, g.covariance[0][1]], [g.covariance[1][0], g.covariance[1][1]]] }], uses: uses(CSV_REFUSES) },
  distance_square: { base: "ellipse", vary: (g) => [g, { ...g, distance_square: 2 }], uses: uses(CSV_REFUSES) },
};

function checkTable<G extends Gate>(kind: string, table: FieldTable<G>): void {
  describe(`${kind}: each field written or not, per writer`, () => {
    for (const [field, c] of Object.entries(table) as [string, FieldCase<G>][]) {
      for (const writer of WRITERS) {
        const use = c.uses[writer];
        const label = use === "written" ? "written" : "not" in use ? `not written (${use.not})` : `refused (${use.refused})`;
        it(`${field} / ${writer}: ${label}`, () => {
          const [a, b] = c.vary(baseGate<G>(c.base));
          const before = written(writer, withGate(c.base, a));
          const after = written(writer, withGate(c.base, b));
          if (use !== "written" && "refused" in use) {
            expect(after.thrown !== null || after.refused.includes(b.gate_id), "the gate is written").toBe(true);
            return;
          }
          for (const out of [before, after]) {
            expect(out.thrown, "the writer stopped").toBeNull();
            expect(out.refused, "the gate is refused").not.toContain(b.gate_id);
          }
          if (use === "written") expect(after.text, "the output does not change with the field").not.toBe(before.text);
          else expect(after.text, "the output changes with a field the table says is not written").toBe(before.text);
        });
      }
    }
  });
}

it("each writer's output is the same for the same tree", () => {
  for (const writer of WRITERS) {
    expect(written(writer, withGate("polygon", baseGate("polygon")))).toEqual(written(writer, withGate("polygon", baseGate("polygon"))));
  }
});

checkTable("PolyRectGate", POLY_RECT);
checkTable("QuadrantGate", QUADRANT);
checkTable("EllipseGate", ELLIPSE);
