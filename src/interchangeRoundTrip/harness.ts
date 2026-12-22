// harness.ts — the interchange round trip: a synthetic workspace exported with GateLab's own
// writer, read back with GateLab's own reader, and each population's events compared with the
// events it held before (design note "GateLab architecture changes against recurring defects",
// pattern 1). expected.ts holds what each case does on master; the roundTrip.*.test.ts files run
// one format each.
//
// Everything is synthetic and made here: two files, D1 (group treated) and D2 (group control), on
// channels Time, FSC-A, SSC-A, FL1-A, FL2-A, FL3-A with events from a fixed generator, and one
// tree per gate kind: a sibling population on FL3-A, the gate's population(s) on FL1-A x FL2-A (or
// Time x FL1-A), and a subpopulation beneath. The writers and readers are the engine's, called as
// the app and the headless CLI call them; nothing in the engine is changed.
//
// A case ends in one of four ways:
//   pass     every population holds the same events in both files after the round trip;
//   refused  the writer or reader stopped with an error, or left populations out and named them;
//   noted    a population holds other events, and a note of the writer or reader names its gate
//            or the population (an approximation the format makes and says), and, where the
//            compensation came back otherwise, a note says so;
//   changed  a population holds other events, is missing, or is new, and nothing names it: the
//            silent change pattern 1 exists to catch.

import { strToU8, zipSync } from "fflate";
import { writeFcs } from "../engine/fcsExport";
import type { Sample } from "../engine/sample";
import { exportFlowJoWorkspace, type FlowJoExportSample } from "../engine/flowjoExport";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "../engine/flowjo11Workbench";
import { exportGatingML } from "../engine/gatingmlExport";
import { exportChorusExperiment } from "../engine/chorusExport";
import { chorusToGatingML, readChorusExperiment } from "../engine/chorusExperiment";
import { buildBarcodeGating, exportHierarchyCsv, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE, type BarcodeTemplate } from "../engine/barcodeTemplate";
import { maxCoefficientDelta, transformFromSpec } from "../engine/sample";
import {
  UNBOUNDED,
  linkChildToParent,
  newGateRef,
  newPopulation,
  newRootPopulation,
  type Gate,
  type GateRef,
  type PopulationMap,
  type QuadrantArms,
  type TransformSpec,
} from "../engine/models";
import { recomputeOwnTreeGating } from "../store";
import { importGatingOnto, openFcs, treePopulations, type GatingTree } from "../headless/headless";

// ── The matrix ───────────────────────────────────────────────────────────────────────────────

export const FORMATS = ["flowjo10", "flowjo11", "chorus", "hierarchyCsv", "gatingml", "gatingmlCytobank"] as const;
export const GATE_KINDS = ["rectangle", "rectangleOpen", "polygon", "timePolygon", "ellipse", "range", "quadrant", "spider"] as const;
/** `logBound`: log with a Gating-ML 2.0 boundMin, as a gate read from a Gating-ML file holds it. */
export const AXES = ["linear", "log", "logBound", "biex", "logicle", "arcsinh"] as const;
/**
 * `none`: the file has no matrix. `off`: the file's $SPILLOVER is there and compensation is off.
 * `fcs`: compensated with the file's own $SPILLOVER. `workspace`: compensated with an installed
 * matrix (as a FlowJo workspace or Gating-ML file brings one) that differs from the file's.
 */
export const COMPENSATIONS = ["none", "off", "fcs", "workspace"] as const;

export type Format = (typeof FORMATS)[number];
export type GateKind = (typeof GATE_KINDS)[number];
export type Axis = (typeof AXES)[number];
export type Compensation = (typeof COMPENSATIONS)[number];

export interface Case {
  format: Format;
  gate: GateKind;
  axis: Axis;
  comp: Compensation;
}

export type Status = "pass" | "refused" | "noted" | "changed";

export interface Outcome {
  status: Status;
  /** For anything but a pass: what was refused, noted or changed, per file. */
  detail: string;
}

export const caseName = (c: Case): string => `${c.format} / ${c.gate} / ${c.axis} / ${c.comp}`;

// ── Synthetic files ──────────────────────────────────────────────────────────────────────────

const RANGE = 262144;
const CHANNELS = ["Time", "FSC-A", "SSC-A", "FL1-A", "FL2-A", "FL3-A"] as const;
const MARKERS: Record<string, string> = { "FL1-A": "M1", "FL2-A": "M2", "FL3-A": "M3" };
const N = 240;
/** The file's own matrix, over the three fluorescence channels. */
const FCS_SPILLOVER = "3,FL1-A,FL2-A,FL3-A,1,0.12,0.03,0.08,1,0.1,0.02,0.15,1";
/**
 * An installed matrix that differs from the file's and leaves out FL3-A, which the file's covers:
 * under it FL3-A is not compensated (GML-1).
 */
const INSTALLED = { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.2], [0.04, 1]] };

export const FILES = [
  { name: "D1.fcs", seed: 11, group: "treated" },
  { name: "D2.fcs", seed: 23, group: "control" },
] as const;

/** A deterministic uniform in [0, 1). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A fluorescence value: a third near zero (negatives included), a third dim, a third bright. */
function fluor(rand: () => number): number {
  const band = rand();
  if (band < 1 / 3) return -400 + rand() * 800;
  if (band < 2 / 3) return Math.exp(Math.log(500) + rand() * Math.log(10));
  return Math.exp(Math.log(5000) + rand() * Math.log(30));
}

const bytesCache = new Map<string, Uint8Array>();

/**
 * One synthetic FCS file. The first events lie exactly on the rectangle's and the range's edges
 * (FL1-A or FL2-A at 1000 or 50000), where a half-open edge and a closed one disagree.
 */
export function fcsBytes(file: (typeof FILES)[number], withMatrix: boolean): Uint8Array {
  const key = `${file.name}/${withMatrix}`;
  const hit = bytesCache.get(key);
  if (hit) return hit;
  const rand = lcg(file.seed);
  const cols = CHANNELS.map(() => new Float32Array(N));
  const edges: [number, number][] = [[1000, 20000], [50000, 20000], [20000, 1000], [20000, 50000], [50000, 50000], [1000, 1000]];
  for (let i = 0; i < N; i++) {
    cols[0][i] = i * 10;
    cols[1][i] = 20000 + rand() * 180000;
    cols[2][i] = 10000 + rand() * 140000;
    cols[3][i] = fluor(rand);
    cols[4][i] = fluor(rand);
    cols[5][i] = fluor(rand);
    if (i < edges.length) [cols[3][i], cols[4][i]] = edges[i];
  }
  const keywords: [string, string][] = [["$CYT", "Synthetic cytometer"], ["$FIL", file.name], ["$TIMESTEP", "0.01"]];
  if (withMatrix) keywords.push(["$SPILLOVER", FCS_SPILLOVER]);
  const bytes = writeFcs(cols, CHANNELS.map((name) => ({ name, desc: MARKERS[name] ?? "", range: RANGE })), { keywords });
  bytesCache.set(key, bytes);
  return bytes;
}

/** A sample opened from the file, compensated as the case asks. */
export function openForCase(file: (typeof FILES)[number], comp: Compensation): Sample {
  const s = openFcs(fcsBytes(file, comp !== "none"), file.name);
  if (comp === "workspace") s.installExternalSpillover(INSTALLED, "Workspace matrix", { replaceEmbedded: true });
  s.setCompensation(comp === "fcs" || comp === "workspace");
  return s;
}

/** The sample a reader is given: the file as opened, with nothing set, for a format that carries compensation. */
function openFresh(file: (typeof FILES)[number], comp: Compensation): Sample {
  return openFcs(fcsBytes(file, comp !== "none"), file.name);
}

// ── Synthetic trees ──────────────────────────────────────────────────────────────────────────

const SPECS: Record<Exclude<Axis, "linear">, TransformSpec> = {
  log: { kind: "flog", T: RANGE, M: 4.5, standard: true },
  logBound: { kind: "flog", T: RANGE, M: 4.5, standard: true, bounds: { min: 0.2 } },
  biex: { kind: "biex", maxValue: RANGE, pos: 4.42, neg: 0, widthBasis: -10, channelRange: 256, tableChannels: 4096 },
  logicle: { kind: "logicle", T: RANGE, W: 0.5, M: 4.5, A: 0 },
  arcsinh: { kind: "asinh", cofactor: 150 },
};

export const gateName = (kind: GateKind): string => `G_${kind}`;

/** A tree for one gate kind on FL1-A x FL2-A, in the axis's space, with a subpopulation beneath. */
export function treeFor(kind: GateKind, axis: Axis, key: (pnn: string) => string): GatingTree {
  const x = key("FL1-A"), y = key("FL2-A");
  const spec = axis === "linear" ? null : SPECS[axis];
  const fwd = spec ? transformFromSpec(spec).forward : (v: number) => v;
  const at = (rx: number, ry: number): [number, number] => [fwd(rx), fwd(ry)];
  // On a bounded axis the low edges lie below the bound (raw 66 at boundMin 0.2), so the events
  // the bound holds at it are inside the gate, and a writer that drops the bound moves them.
  const low = axis === "logBound" ? 20 : null;
  const space = spec ? { space: "display" as const, transforms: { [x]: spec, [y]: spec } } : { space: "raw" as const };
  const base = { gate_id: `g_${kind}`, name: gateName(kind), x_channel: x, y_channel: y, color: "#377eb8", label_offset: null, ...space };
  const rect = (x0: number, x1: number, y0: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  let gate: Gate;
  switch (kind) {
    case "rectangle": {
      const [x0, y0] = at(low ?? 1000, low ?? 1000), [x1, y1] = at(50000, 50000);
      gate = { ...base, gate_type: "rectangle", vertices: rect(x0, x1, y0, y1), bounds: "half-open" };
      break;
    }
    case "rectangleOpen": {
      // No upper bound on x and no lower bound on y; the bounds it has lie on no event.
      const [x0] = at(low ?? 1500, low ?? 1500), [, y1] = at(40000, 40000);
      gate = { ...base, gate_type: "rectangle", vertices: rect(x0, UNBOUNDED, -UNBOUNDED, y1), bounds: "half-open" };
      break;
    }
    case "range": {
      const lo = fwd(low ?? 1000), hi = fwd(50000);
      gate = { ...base, y_channel: x, ...(spec ? { transforms: { [x]: spec } } : {}), gate_type: "rectangle", vertices: rect(lo, hi, lo, hi), bounds: "half-open" };
      break;
    }
    case "polygon":
      gate = { ...base, gate_type: "polygon", vertices: [at(low ?? 800, low ?? 800), at(60000, 2000), at(90000, 40000), at(20000, 100000), at(low ?? 500, 30000)] };
      break;
    case "timePolygon": {
      // Time (ticks, linear) against FL1-A in the axis's space (FJE-6).
      const t = key("Time");
      const y1 = (v: number) => fwd(v);
      gate = {
        ...base, gate_type: "polygon", x_channel: t,
        ...(spec ? { transforms: { [t]: { kind: "identity" }, [x]: spec } } : {}),
        y_channel: x,
        vertices: [[300, y1(low ?? 800)], [1800, y1(2000)], [2000, y1(90000)], [900, y1(100000)], [100, y1(30000)]],
      };
      break;
    }
    case "ellipse": {
      const sx = (fwd(60000) - fwd(1000)) / 2.5, sy = (fwd(60000) - fwd(1000)) / 3;
      gate = {
        ...base, gate_type: "ellipse", mean: at(8000, 8000),
        covariance: [[sx * sx, 0.3 * sx * sy], [0.3 * sx * sy, sy * sy]], distance_square: 1,
      };
      break;
    }
    case "quadrant":
      gate = { ...base, gate_type: "quadrant", center: at(3000, 3000) };
      break;
    case "spider": {
      const center = at(3000, 3000);
      // The box spans the data in the gate's space, with a margin; flog has no value at or below 0.
      const lo = Number.isFinite(fwd(-2000)) ? fwd(-2000) : fwd(1);
      const hi = fwd(RANGE);
      const span = hi - lo;
      const [b0, b1] = [lo - 0.05 * span, hi + 0.05 * span];
      const arms: QuadrantArms = {
        down: [center[0] + 0.15 * span, b0],
        right: [b1, center[1] - 0.12 * span],
        up: [center[0] - 0.1 * span, b1],
        left: [b0, center[1] + 0.1 * span],
      };
      gate = { ...base, gate_type: "quadrant", center, arms };
      break;
    }
  }
  // The subpopulation: a raw rectangle on scatter, beneath the gate's population (Q2 of a quadrant).
  const sub: Gate = {
    gate_id: "g_sub", name: "G_sub", gate_type: "rectangle", x_channel: key("FSC-A"), y_channel: key("SSC-A"),
    vertices: rect(50000, 180000, 30000, 120000), space: "raw", bounds: "half-open", color: "#4daf4a", label_offset: null,
  };
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const add = (name: string, refs: GateRef[], parent: string): string => {
    const p = newPopulation(name, refs, parent, "and");
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, parent);
    return p.population_id;
  };
  // A sibling before the gate's own populations, on FL3-A, which the installed matrix leaves out:
  // a population the writer leaves out must not come back beneath it (CHOR-1).
  const sibling: Gate = {
    gate_id: "g_sib", name: "G_sib", gate_type: "rectangle", x_channel: key("FL3-A"), y_channel: key("SSC-A"),
    vertices: rect(500, 60000, 20000, 140000), space: "raw", bounds: "half-open", color: "#984ea3", label_offset: null,
  };
  add("Sib", [newGateRef(sibling.gate_id, true)], root.population_id);
  const quadrants = gate.gate_type === "quadrant";
  const firstIds = quadrants
    ? [1, 2, 3, 4].map((q) => add(`P_${kind}_Q${q}`, [newGateRef(gate.gate_id, true, q)], root.population_id))
    : [add(`P_${kind}`, [newGateRef(gate.gate_id, true)], root.population_id)];
  add(`Sub_${kind}`, [newGateRef(sub.gate_id, true)], firstIds[quadrants ? 1 : 0]);
  return {
    gates: { [sibling.gate_id]: sibling, [gate.gate_id]: gate, [sub.gate_id]: sub },
    gate_order: [sibling.gate_id, gate.gate_id, sub.gate_id],
    populations, root_population_id: root.population_id,
  };
}

// ── Membership ───────────────────────────────────────────────────────────────────────────────

/** Each population's events, keyed by its path of names, as the app counts them. */
export function eventsByPath(sample: Sample, tree: GatingTree): Map<string, number[]> {
  const masks = recomputeOwnTreeGating(sample, tree).masks;
  const out = new Map<string, number[]>();
  for (const p of treePopulations(tree)) {
    const m = masks[p.id];
    const idx: number[] = [];
    if (m) for (let i = 0; i < m.length; i++) if (m[i]) idx.push(i);
    out.set(p.path.join(" > "), idx);
  }
  return out;
}

// ── Writers and readers ──────────────────────────────────────────────────────────────────────

/** A minimal FACSChorus experiment to write into: one live gate, which the export replaces. */
function chorusSource(): Uint8Array {
  const parameter = (name: string) => ({ measurementId: name, fluorochrome: name, measurement: "A", scatter: name, scale: "Linear", numerator: null, denominator: null, parameterKind: "Scatter" });
  const gate = {
    gateId: "1", gateKind: "Polygon", name: "P1", parentPopulationId: "0-1",
    parameters: [parameter("FSC"), parameter("SSC")], vertices: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 900 }],
    children: [{ name: "Cells", color: "0,0,255", populationId: "1-1" }],
  };
  return zipSync({
    "manifest.json": strToU8(JSON.stringify({ chorusVersion: "6.3.0" })),
    "experiment.json": strToU8(JSON.stringify({
      experiment: { name: "synthetic experiment", panels: [{ name: "Panel 1", analysis: { gates: [gate], visualizationSettings: { analysisRValueMap: [] } } }] },
      sortRecords: [],
    }, null, 2)),
  });
}

const BARE_TEMPLATE: BarcodeTemplate = { ...DEFAULT_BARCODE_TEMPLATE, qc: [] };

const uuids = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
};

/** One file after the round trip: its populations' events, what its reader said, and its compensation. */
interface ReadBack {
  events: Map<string, number[]>;
  /** What the reader left out or altered (refusals). */
  said: string[];
  /** What the reader did that is not a refusal (compensation applied, and the like). */
  notes: string[];
  sample: Sample;
}

/**
 * Export both files' trees with the format's writer and read each back with its reader. What the
 * writer says goes into `said` as it is said, so a refusal thrown after a warning keeps it.
 */
function exportAndImport(c: Case, originals: Sample[], tree: GatingTree, said: string[], files: ReadBack[]): void {
  const readOnto = (i: number, sample: Sample, text: string, source: string): void => {
    const g = importGatingOnto(sample, FILES[i].name, text, source);
    files.push({ events: eventsByPath(g.sample, g.tree), said: g.refusals.map((r) => r.message), notes: g.notes, sample: g.sample });
  };
  switch (c.format) {
    case "flowjo10": {
      const samples: FlowJoExportSample[] = originals.map((s, i) => ({ sample: s, fileName: FILES[i].name, ...tree }));
      const groups = FILES.map((f) => ({ name: f.group, fileNames: [f.name] }));
      const r = exportFlowJoWorkspace({ samples, groups, now: new Date(0) });
      said.push(...r.warnings);
      FILES.forEach((f, i) => readOnto(i, openFresh(f, c.comp), r.xml, "roundtrip.wsp"));
      break;
    }
    case "flowjo11": {
      const r = exportFlowJo11Workbench({ samples: originals.map((s, i) => ({ sample: s, fileName: FILES[i].name, ...tree })), fcsFolder: "/data", name: "roundtrip", uuid: uuids() });
      said.push(...r.warnings);
      const text = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(r.bytes));
      FILES.forEach((f, i) => readOnto(i, openFresh(f, c.comp), text, "roundtrip.flowjo"));
      break;
    }
    case "gatingml":
    case "gatingmlCytobank": {
      FILES.forEach((f, i) => {
        const warnings: string[] = [];
        try {
          const xml = exportGatingML({ ...tree, sample: originals[i], format: c.format === "gatingml" ? "standard" : "cytobank", timestamp: "2026-12-15T00:00:00", warnings });
          readOnto(i, openFresh(f, c.comp), xml, "roundtrip.xml");
        } finally {
          said.push(...warnings);
        }
      });
      break;
    }
    case "chorus": {
      // A .cef carries no compensation: it is read onto the file as the session holds it.
      const source = chorusSource();
      FILES.forEach((f, i) => {
        const s = originals[i];
        const r = exportChorusExperiment({
          source, channels: s.channels.map((ch) => ({ key: ch.key, pnn: ch.pnn })), keywords: s.fcs.keywords,
          gates: tree.gates, populations: tree.populations, root_population_id: tree.root_population_id,
        });
        said.push(...r.warnings, ...r.skipped.map((k) => `${k.name}: ${k.why}`));
        const conv = chorusToGatingML(readChorusExperiment(r.bytes), 0, { keywords: s.fcs.keywords });
        said.push(...conv.warnings);
        readOnto(i, openForCase(f, c.comp), conv.gatingMl, "roundtrip.cef");
      });
      break;
    }
    case "hierarchyCsv": {
      // The CSV carries no compensation either: the hierarchy is built on the file as the session holds it.
      FILES.forEach((f, i) => {
        const s = originals[i];
        const out = exportHierarchyCsv(Object.values(tree.gates), tree.populations, tree.root_population_id, "roundtrip", { context: s, cofactor: s.arcsinhCofactor });
        said.push(...out.notes);
        const target = openForCase(f, c.comp);
        const scheme = resolveBarcodeScheme(parseBarcodeTable(out.csv), target.channels);
        said.push(...scheme.problems);
        const built = buildBarcodeGating(scheme, BARE_TEMPLATE, target.arcsinhCofactor, { qc: true, channels: target.channels });
        files.push({ events: eventsByPath(target, built), said: [], notes: [], sample: target });
      });
      break;
    }
  }
}

// ── One case ─────────────────────────────────────────────────────────────────────────────────

const mentions = (texts: readonly string[], names: readonly string[]): boolean =>
  texts.some((t) => names.some((n) => t.includes(n)));

/** Whether two samples gate on the same compensation: both off, or both on with the same matrix. */
function sameCompensation(a: Sample, b: Sample): boolean {
  if (a.compensationEnabled !== b.compensationEnabled) return false;
  if (!a.compensationEnabled) return true;
  return a.spillover !== null && b.spillover !== null && maxCoefficientDelta(a.spillover, b.spillover) <= 1e-6
    && a.spillover.channels.join() === b.spillover.channels.join();
}

interface Difference {
  file: string;
  path: string;
  text: string;
  /** Whether the population is gone, rather than holding other events or being new. */
  missing: boolean;
}

/**
 * One case, on the tree treeFor builds for it, or on `ownTree`: a test's own tree on the same
 * files (its gate of interest named gateName(c.gate)), which may set the files' display first.
 */
export function runCase(c: Case, ownTree?: (key: (pnn: string) => string, originals: Sample[]) => GatingTree): Outcome {
  const originals = FILES.map((f) => openForCase(f, c.comp));
  const key = (pnn: string) => originals[0].channels.find((ch) => ch.pnn === pnn)!.key;
  const tree = ownTree ? ownTree(key, originals) : treeFor(c.gate, c.axis, key);
  const before = originals.map((s) => eventsByPath(s, tree));
  const said: string[] = [];
  const files: ReadBack[] = [];
  try {
    exportAndImport(c, originals, tree, said, files);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { status: "refused", detail: `${message}${said.length ? ` | said: ${said.join(" / ")}` : ""}` };
  }
  const notes = [...said, ...files.flatMap((f) => f.said)];
  const differences: Difference[] = [];
  FILES.forEach((f, i) => {
    const after = files[i].events;
    for (const [path, events] of before[i]) {
      const got = after.get(path);
      if (got === undefined) {
        differences.push({ file: f.name, path, missing: true, text: `missing (${events.length} events before)` });
      } else if (got.join() !== events.join()) {
        const lost = events.filter((e) => !got.includes(e)).length, gained = got.filter((e) => !events.includes(e)).length;
        differences.push({ file: f.name, path, missing: false, text: `${events.length} -> ${got.length} events (${lost} lost, ${gained} gained)` });
      }
    }
    // A population the source did not have, as when a child of a population left out is put
    // beneath another one (CHOR-1).
    for (const path of after.keys()) {
      if (!before[i].has(path)) differences.push({ file: f.name, path, missing: false, text: "a population the workspace did not have" });
    }
  });
  if (!differences.length) return { status: "pass", detail: "" };
  const compensation = FILES.map((f, i) => (sameCompensation(originals[i], files[i].sample) ? null
    : `${f.name} compensation ${originals[i].compensationEnabled ? "on" : "off"} -> ${files[i].sample.compensationEnabled ? "on" : "off"}${files[i].sample.compensationEnabled ? " (another matrix)" : ""}`))
    .filter((x): x is string => x !== null);
  // A difference is named when a note names the gate, the population or a population above it;
  // a population that holds other events where the compensation changed too needs a note saying so.
  const compensationSaid = mentions([...notes, ...files.flatMap((f) => f.notes)], ["compensat", "Compensat"]);
  const named = (d: Difference) => mentions(notes, [gateName(c.gate), ...d.path.split(" > ")])
    && (d.missing || compensation.length === 0 || compensationSaid);
  const allNamed = differences.every(named);
  const status: Status = allNamed ? (differences.every((d) => d.missing) ? "refused" : "noted") : "changed";
  const listed = differences.map((d) => `${d.file} ${d.path}: ${d.text}`);
  return { status, detail: `${[...compensation, ...listed].join("; ")}${notes.length ? ` | said: ${notes.join(" / ")}` : ""}` };
}
