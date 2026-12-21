// Position-join properties (proposal B2) of an Illustration figure's summary heatmap
// (buildHeatmapMatrix, from layoutFigure and buildFigurePanel): a row per population and file, or
// per population and file metadata value with the value's files pooled. The second code review's
// ILLU-2 (pooled rows by metadata indistinguishable, or named by a file's internal id) is the
// label side of this. Checked here, over the whole path from the files to the matrix: each row,
// found by its label, keeps its value and count in any order of the files; leaving a file out of
// one row, or adding one to it, changes no other row; rows are told apart and never named by an
// id. The test is kept out of src/engine (frozen) and only reads it. A gate on FSC-A x SSC-A holds
// every event; each file's three events sit at one FSC-A level, so a row's median is its files'
// level (pooled: the median of their levels, each counted three times). Synthetic files with ids
// unlike their names (id-...), D1.fcs to D6.fcs, conditions control/treated/stim; nothing here is
// a real experiment.

import { describe, expect, it } from "vitest";
import { initialCoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import {
  buildFigurePanel,
  figureHierarchies,
  figureRanges,
  layoutFigure,
  migrateFigure,
  prepareFigureSource,
  type FigurePanelData,
  type FigureSample,
  type FigureSpec,
} from "../engine/figure";
import { defaultIllustrationConfig, figureStyle } from "../engine/figureDefaults";
import { buildHeatmapMatrix } from "../engine/figureHeatmap";
import { forCases, type Rng } from "./prop";

const N = 40;
const CONDITIONS = ["control", "treated", "stim"];

interface FileSpec {
  id: string;
  name: string;
  condition: string;
  level: number;
}

function workspace() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const gate = { ...newGate("CD4_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [1e6, 1e6]]), space: "raw" as const };
  const pop = newPopulation("CD4_positive", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  root.children = [pop.population_id];
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations: { [root.population_id]: root, [pop.population_id]: pop },
    root_population_id: root.population_id,
    active_population_id: pop.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  return { state, trees: figureHierarchies(state), pop };
}
const WS = workspace();

function sampleOf(spec: FileSpec): FigureSample {
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: 3,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from([spec.level, spec.level, spec.level]), Float32Array.from([10, 20, 30])],
  };
  return { id: spec.id, name: spec.name, sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID, metadata: { condition: spec.condition } };
}

/** Random files: 2 to 6, at least two conditions among them, ids like the app's (not their names). */
function files(rng: Rng): FileSpec[] {
  for (;;) {
    const n = rng.int(2, 6);
    const out = Array.from({ length: n }, (_, j) => ({
      id: `id-${(rng.int(0, 0xffffff) + j * 0x1000000).toString(16)}`,
      name: `D${j + 1}.fcs`,
      condition: rng.pick(CONDITIONS),
      level: 100 * rng.int(1, 30),
    }));
    if (new Set(out.map((f) => f.condition)).size >= 2) return out;
  }
}

type Mode = "pooled by condition" | "a row per file";

/** The heatmap's rows by label: [value, count]. */
function matrix(specs: readonly FileSpec[], mode: Mode): Map<string, [number | null, number]> {
  const samples = specs.map(sampleOf);
  const sources = samples.map((s) => prepareFigureSource(s, WS.trees[DEFAULT_HIERARCHY_ID], WS.state));
  const base = migrateFigure(null, samples, WS.trees, DEFAULT_HIERARCHY_ID, "FSC-A", "SSC-A");
  const figure: FigureSpec = {
    ...base,
    sampleIds: samples.map((s) => s.id),
    composition: mode === "pooled by condition" ? "pool" : "separate",
    populations: [{ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: WS.pop.population_id, label: "CD4_positive" }],
    plots: [{ id: "hm", name: "Heatmap", x: "FSC-A", y: "", type: "heatmap" }],
    rows: mode === "pooled by condition" ? ["metadata:condition", "populations"] : ["samples", "populations"],
    columns: ["plots"],
    pages: [],
  };
  const page = layoutFigure(figure, samples, WS.trees)[0];
  const ranges = figureRanges(sources, figure);
  const options = figureStyle(defaultIllustrationConfig());
  const data: Record<string, FigurePanelData> = {};
  for (const panel of page.panels) data[panel.key] = buildFigurePanel(panel, figure, sources, WS.trees, options, ranges);
  const m = buildHeatmapMatrix(page, data, { heatmapScale: "none" } as never)!;
  const out = new Map<string, [number | null, number]>();
  m.rows.forEach((row, r) => {
    expect(out.has(row.label), `two rows labelled ${row.label}`).toBe(false);
    out.set(row.label, [m.raw[r][0], row.count]);
  });
  return out;
}

/** What each row should hold, from the files alone: its label, the median of its files' levels and its events. */
function expected(specs: readonly FileSpec[], mode: Mode): Map<string, [number | null, number]> {
  const groups = new Map<string, FileSpec[]>();
  for (const spec of specs) {
    const key = mode === "pooled by condition" ? spec.condition : spec.name;
    groups.set(key, [...(groups.get(key) ?? []), spec]);
  }
  const out = new Map<string, [number | null, number]>();
  for (const [key, members] of groups) {
    const levels = members.flatMap((m) => [m.level, m.level, m.level]).sort((a, b) => a - b);
    const median = levels.length % 2 ? levels[(levels.length - 1) / 2] : (levels[levels.length / 2 - 1] + levels[levels.length / 2]) / 2;
    const suffix = mode === "pooled by condition" ? `${key}${members.length > 1 ? ` · ${members.length} files` : ""}` : key;
    out.set(`CD4_positive · ${suffix}`, [median, 3 * members.length]);
  }
  return out;
}

const sorted = (m: Map<string, [number | null, number]>) => [...m].sort(([a], [b]) => a.localeCompare(b));

describe.each(["pooled by condition", "a row per file"] as const)("Summary heatmap, %s: rows by identity", (mode) => {
  it("gives each row its own files' value and count, named by file names or metadata values, in any order of the files", () => {
    forCases(N, 21, ({ rng, tag }) => {
      const specs = files(rng);
      const a = matrix(specs, mode);
      expect(sorted(a), `${tag} against the files`).toEqual(sorted(expected(specs, mode)));
      for (const label of a.keys()) for (const spec of specs) expect(label.includes(spec.id), `${tag} ${label} names ${spec.id}`).toBe(false);
      const b = matrix(rng.permute(specs), mode);
      expect(sorted(b), `${tag} permuted`).toEqual(sorted(a));
    });
  });

  it("changes no other row when a file is left out or added", () => {
    forCases(N, 22, ({ rng, tag }) => {
      const specs = files(rng);
      const whole = matrix(specs, mode);
      const rowOf = (spec: FileSpec) => [...expected([spec], mode).keys()][0].replace(/ · \d+ files$/, "");
      const out = rng.int(0, specs.length - 1);
      const kept = specs.filter((_, j) => j !== out);
      // Rows are named by their files only while they hold different files: keep two rows.
      if (new Set(kept.map(rowOf)).size >= 2) {
        const dropped = matrix(kept, mode);
        const touched = rowOf(specs[out]);
        for (const [label, value] of whole) {
          if (label === touched || label.startsWith(`${touched} · `)) continue;
          expect(dropped.get(label), `${tag} drop ${specs[out].name}: ${label}`).toEqual(value);
        }
      }
      const extra: FileSpec = { id: "id-added", name: "D9.fcs", condition: rng.pick(CONDITIONS), level: 100 * rng.int(1, 30) };
      const at = rng.int(0, specs.length);
      const added = matrix([...specs.slice(0, at), extra, ...specs.slice(at)], mode);
      const touched = rowOf(extra);
      for (const [label, value] of whole) {
        if (label === touched || label.startsWith(`${touched} · `)) continue;
        expect(added.get(label), `${tag} add ${extra.name} (${extra.condition}) at ${at}: ${label}`).toEqual(value);
      }
    });
  });
});
