// @vitest-environment jsdom
// What the migration of legacy CyTOF gates (gating/cytofGateTransforms.ts) does to the exports.
// Files that share one cofactor: Gating-ML, FlowJo 10, FlowJo 11 and the hierarchy CSV are
// byte-identical before and after, since each gate records the transform the exporters read from
// the file before. Files at different cofactors: each file's own copy goes out as that file's
// gates, and reads back with the counts the file had. Synthetic files only (D1/D2/D3).

import { describe, expect, it } from "vitest";
import { exportGatingML } from "../engine/gatingmlExport";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "../engine/flowjo11Workbench";
import { exportHierarchyCsv } from "../engine/barcodeScheme";
import type { Sample } from "../engine/sample";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { importGatingOnto, memberships, openFcs, treePopulations, type GatingTree } from "../headless/headless";
import { fileGateTransforms, recordLegacyCytofTransforms } from "./cytofGateTransforms";
import { countOf, cytofFcsBytes, cytofSample, fileTree, masksByPath, oneTreeLoad } from "./cytofGateTransforms.fixture";

interface Loaded { id: string; name: string; donor: number; sample: Sample }
const files = (cofactors: number[]): Loaded[] => cofactors.map((c, i) => ({ id: `file-D${i + 1}`, name: `D${i + 1}.fcs`, donor: i + 1, sample: cytofSample(i + 1, c) }));

function before(): CoreState {
  return coreReducer(initialCoreState(), oneTreeLoad());
}
function after(loaded: readonly Loaded[]): CoreState {
  return coreReducer(initialCoreState(), recordLegacyCytofTransforms(oneTreeLoad(), loaded.map((f) => fileGateTransforms(f.id, f.name, f.sample))).load);
}

const NOW = new Date("2026-12-15T00:00:00Z");
const gatingMl = (tree: GatingTree, sample: Sample) => exportGatingML({ ...tree, sample, timestamp: "2026-12-15T00:00:00Z" });
const flowJo10 = (state: CoreState, loaded: readonly Loaded[]) => exportFlowJoWorkspace({
  samples: loaded.map((f) => ({ sample: f.sample, fileName: f.name, fileId: f.id, ...fileTree(state, f.id) })), now: NOW,
}).xml;
const flowJo11 = (state: CoreState, loaded: readonly Loaded[]) => {
  let n = 0;
  return exportFlowJo11Workbench({
    samples: loaded.map((f) => ({ sample: f.sample, fileName: f.name, ...fileTree(state, f.id) })),
    fcsFolder: "/data", name: "D", uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  });
};
const hierarchyCsv = (tree: GatingTree, sample: Sample) =>
  exportHierarchyCsv(Object.values(tree.gates), tree.populations, tree.root_population_id, "test", { context: sample, cofactor: sample.arcsinhCofactor }).csv;

/** Counts by population path, as GateLab counted the file under its tree. */
function counts(sample: Sample, tree: GatingTree): Record<string, number> {
  return Object.fromEntries([...masksByPath(sample, tree)].map(([path, mask]) => [path, countOf(mask)]));
}
/** Counts by population path of a gating file read back onto a fresh copy of the file. */
function readBack(f: Loaded, text: string, opts: { wspSample?: string } = {}): Record<string, number> {
  const g = importGatingOnto(openFcs(cytofFcsBytes(f.donor), f.name, { instrument: "cytof" }), f.name, text, "gates", opts);
  const masks = memberships(g);
  return Object.fromEntries(treePopulations(g.tree).map((p) => [p.path.join(" > "), countOf(masks[p.id])]));
}

describe("exports of a workspace whose files share one cofactor", () => {
  const loaded = files([5, 5]);
  const was = before();
  const now = after(loaded);

  it("Gating-ML is byte-identical before and after", () => {
    for (const f of loaded) expect(gatingMl(fileTree(now, f.id), f.sample)).toBe(gatingMl(fileTree(was, f.id), f.sample));
  });
  it("FlowJo 10 is byte-identical before and after", () => {
    expect(flowJo10(now, loaded)).toBe(flowJo10(was, loaded));
  });
  it("FlowJo 11 is byte-identical before and after", () => {
    const a = flowJo11(was, loaded);
    const b = flowJo11(now, loaded);
    expect(JSON.stringify(b.analysis)).toBe(JSON.stringify(a.analysis));
    expect(b.bytes).toEqual(a.bytes);
  });
  it("the hierarchy CSV is byte-identical before and after", () => {
    for (const f of loaded) expect(hierarchyCsv(fileTree(now, f.id), f.sample)).toBe(hierarchyCsv(fileTree(was, f.id), f.sample));
  });
});

describe("exports of a workspace whose files are at different cofactors", () => {
  const loaded = files([5, 10, 5]);
  const was = before();
  const now = after(loaded);
  const d2 = loaded[1];

  it("go out with the file's own copy, its gates at the file's cofactor", () => {
    expect(fileTree(now, d2.id)).not.toEqual(fileTree(now, loaded[0].id));
    const live = Object.values(fileTree(now, d2.id).gates).find((g) => g.name === "Live")!;
    expect(live.transforms?.Nd142Di).toEqual({ kind: "asinh", cofactor: 10 });
    expect(gatingMl(fileTree(now, d2.id), d2.sample)).toMatch(/transforms:fasinh[^>]*/);
    expect(hierarchyCsv(fileTree(now, d2.id), d2.sample)).toMatch(/# gate: Live \| polygon \| 142Nd x 144Nd \| asinh\(10\) \|/);
    expect(hierarchyCsv(fileTree(now, loaded[0].id), loaded[0].sample)).toMatch(/# gate: Live \| polygon \| 142Nd x 144Nd \| asinh\(5\) \|/);
  });

  it("Gating-ML reads back with each file's counts", () => {
    for (const f of loaded) {
      const legacy = readBack(f, gatingMl(fileTree(was, f.id), f.sample));
      const migrated = readBack(f, gatingMl(fileTree(now, f.id), f.sample));
      expect(migrated, f.name).toEqual(legacy);
      expect(migrated, f.name).toEqual(counts(f.sample, fileTree(was, f.id)));
    }
  });

  it("FlowJo 10 and FlowJo 11 read back with each file's counts", () => {
    const xml10 = { was: flowJo10(was, loaded), now: flowJo10(now, loaded) };
    const xml11 = {
      was: flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(flowJo11(was, loaded).bytes)),
      now: flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(flowJo11(now, loaded).bytes)),
    };
    for (const f of loaded) {
      expect(readBack(f, xml10.now, { wspSample: f.name }), `${f.name} FlowJo 10`).toEqual(readBack(f, xml10.was, { wspSample: f.name }));
      expect(readBack(f, xml11.now, { wspSample: f.name }), `${f.name} FlowJo 11`).toEqual(readBack(f, xml11.was, { wspSample: f.name }));
    }
  });

  it("the hierarchy CSV writes each file's tree at its cofactor, and the legacy tree as the file read it", () => {
    for (const f of loaded) {
      const legacy = hierarchyCsv(fileTree(was, f.id), f.sample).split("\n").filter((l) => l.startsWith("# gate:"));
      const migrated = hierarchyCsv(fileTree(now, f.id), f.sample).split("\n").filter((l) => l.startsWith("# gate:"));
      expect(migrated, f.name).toEqual(legacy);
    }
  });
});
