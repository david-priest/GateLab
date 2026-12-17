// Refine gates as a job for a Web Worker (David, 2026-12-16): the job carries a group's parent
// events only, and the gates it proposes, with what it records, are those refineTree proposes on
// the whole files. Synthetic files: seven samples, each positive for two of five barcode channels,
// under a parent gate on DNA that leaves part of the events out.

import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import type { FcsFile } from "../engine/fcs";
import type { PolyRectGate, PopulationMap } from "../engine/models";
import { Sample } from "../engine/sample";
import type { RefineProgress, RefineTree } from "./refineGates";
import { prepareRefineJob, runRefineJob } from "./refineJob";
import { refineGroups, refineTree } from "./refineTree";

function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CHANNELS = [["In113Di", "113In_CD45", 3.0], ["In115Di", "115In_CD45", 3.2], ["Pt194Di", "194Pt_CD45", 2.0], ["Pt195Di", "195Pt_CD45", 3.1], ["Y89Di", "89Y_CD45", 1.7], ["Rh103Di", "103Rh_DNA", 6]] as const;
const CODES = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 4], [2, 3], [3, 4]];
const TABLE = ["# plane: 115In x 113In", "# plane: 195Pt x 194Pt", "# plane: 103Rh(display) x 89Y", "name,file_name,113In,115In,194Pt,195Pt,89Y",
  ...CODES.map((code, k) => `S${k + 1},S${k + 1}.fcs,${[0, 1, 2, 3, 4].map((c) => (code.includes(c) ? 1 : 0)).join(",")}`)].join("\n");

function fileOf(seed: number, lift = 0): Sample {
  const random = seededRandom(seed);
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());
  const n = CODES.length * 500 + 400;
  const columns = CHANNELS.map(() => new Float32Array(n));
  let at = 0;
  const write = (positive: ReadonlySet<number>) => {
    for (let c = 0; c < 5; c++) columns[c][at] = 5 * Math.sinh(positive.has(c) ? CHANNELS[c][2] + lift + 0.3 * normal() : random() < 0.5 ? 0 : 0.1 + 0.35 * Math.abs(normal()));
    columns[5][at] = 5 * Math.sinh(6 + 0.6 * normal());
    at++;
  };
  CODES.forEach((code) => { for (let e = 0; e < 500; e++) write(new Set(code)); });
  while (at < n) write(new Set(random() < 0.5 ? [] : [...CODES[Math.floor(random() * 7)], ...CODES[Math.floor(random() * 7)]]));
  const fcs: FcsFile = { version: "FCS3.1", nEvents: n, instrument: "cytof", keywords: {}, columns, spillover: null,
    channels: CHANNELS.map((c, index) => ({ index, name: c[0], marker: c[1], bits: 32, range: 100_000 })) };
  return new Sample(fcs);
}

/** The import's tree with its samples moved under "Cells", a DNA gate that leaves about a fifth of the events out. */
function treeOf(sample: Sample): RefineTree {
  const built = buildBarcodeGating(resolveBarcodeScheme(parseBarcodeTable(TABLE), sample.channels), DEFAULT_BARCODE_TEMPLATE, sample.arcsinhCofactor);
  const dna = sample.channels.find((c) => c.marker === "103Rh_DNA")!.key, x = sample.channels[0].key;
  const cells: PolyRectGate = { gate_id: "g-cells", name: "Cells", gate_type: "rectangle", x_channel: x, y_channel: dna, color: "#3366cc", label_offset: null,
    vertices: [[-1e9, 5 * Math.sinh(5.5)], [1e9, 5 * Math.sinh(5.5)], [1e9, 1e12], [-1e9, 1e12]], space: "raw" };
  const populations: PopulationMap = structuredClone(built.populations);
  const root = populations[built.root_population_id];
  populations["p-cells"] = { population_id: "p-cells", name: "Cells", gate_refs: [{ gate_id: cells.gate_id, include: true }], gate_logic: "and", parent_id: root.population_id, children: root.children.slice(), event_count: null, percent_of_parent: null };
  for (const id of root.children) populations[id].parent_id = "p-cells";
  root.children = ["p-cells"];
  return { gates: { ...built.gates, [cells.gate_id]: cells }, populations, root_population_id: built.root_population_id };
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (x instanceof Float32Array || x instanceof Float64Array ? Array.from(x) : x));

describe("Refine gates as a job for a worker", () => {
  const viewed = fileOf(23), tree = treeOf(viewed);
  const groups = refineGroups(tree, viewed);
  const chosen = { [groups[0].parentId]: groups[0].planes.flatMap((p) => p.gateIds) };

  it("proposes on the parent's events alone what refineTree proposes on the whole file, and records the same", () => {
    expect(groups.map((g) => g.parentId)).toEqual(["p-cells"]);
    const whole = refineTree(tree, viewed, chosen, { trace: true });
    const job = prepareRefineJob(tree, viewed, groups)!;
    // Only the parent's events are carried.
    expect(job.data.groups[0].files[0].n).toBe(whole.groups[0].parentEvents);
    expect(job.data.groups[0].files[0].n).toBeLessThan(viewed.fcs.nEvents * 0.9);
    const steps: RefineProgress[] = [];
    const ran = runRefineJob(job.data, { tree, chosen, options: { trace: true } }, (p) => steps.push(p));
    expect(json(ran)).toBe(json(whole));
    expect(Object.keys(ran.proposed).length).toBeGreaterThan(0);
    // The run told where it was: the assignment first, then each plane's steps in order.
    expect(steps[0].step).toBe("assignment");
    expect(new Set(steps.map((s) => s.step))).toEqual(new Set(["assignment", "placement", "vertices", "honing", "apart", "axes"]));
    expect(steps.filter((s) => s.step === "placement").map((s) => s.planeIndex)).toEqual([0, 1, 2]);
  });

  it("pools the files that follow the tree as refineTree pools them", () => {
    const others = [fileOf(29, 0.2), fileOf(31, 0.4)].map((s) => ({ sample: s, tree: treeOf(s) }));
    const whole = refineTree(tree, viewed, chosen, { trace: true }, groups, others);
    const job = prepareRefineJob(tree, viewed, groups, others)!;
    expect(job.data.groups[0].files).toHaveLength(3);
    const ran = runRefineJob(job.data, { tree, chosen, options: { trace: true } });
    expect(json(ran)).toBe(json(whole));
  });

  it("refines only the gates ticked, with the settings given", () => {
    const some = { [groups[0].parentId]: groups[0].planes[0].gateIds.slice(0, 2) };
    const job = prepareRefineJob(tree, viewed, groups)!;
    const settings = { hone: 0.5, belowZero: 0.3 };
    expect(json(runRefineJob(job.data, { tree, chosen: some, options: settings }))).toBe(json(refineTree(tree, viewed, some, settings)));
    expect(runRefineJob(job.data, { tree, chosen: {}, options: {} })).toEqual({ groups: [], proposed: {} });
  });
});
