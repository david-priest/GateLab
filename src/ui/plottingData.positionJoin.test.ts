// Position-join properties (proposal B2) of a proportion chart's data table (proportionsDataTable,
// from buildProportionsModel): a row per file and population, and, where the replicate unit pools
// files, the unit's value as the boxplot draws it (chartUnitRows). Checked here: every row's
// numbers are its own file's, in any order of the files; leaving a file out or adding one changes
// no other file's rows, nor another unit's value; and each per-file row names the file it is from
// (the first code review's U13: with a metadata column as the unit, the File column is dropped and
// two files of one donor in one group give rows that cannot be told apart). Small holds FSC-A below
// 25 and Large from 25, in raw units. Synthetic files f1 to f6 (D1.fcs to D6.fcs), conditions
// control/treated, donors B1 to B3; nothing here is a real experiment.

import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, type CoreState } from "../store";
import { BASE_PROPORTIONS_SETTINGS, PROPORTIONS_SAMPLE_FACTOR, type ProportionsSettings } from "../engine/proportionsSettings";
import { buildProportionsModel, type ProportionsSampleRef } from "../engine/proportionsModel";
import { proportionsDataTable } from "./plottingData";
import { forCases, type Rng } from "../positionJoin/prop";

const N = 80;

function tree() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const small = { ...newGate("Small", "rectangle", "FSC-A", "SSC-A", [[0, 0], [25, 1000]]), space: "raw" as const };
  const large = { ...newGate("Large", "rectangle", "FSC-A", "SSC-A", [[25, 0], [1000, 1000]]), space: "raw" as const };
  const smallPop = newPopulation("Small", [newGateRef(small.gate_id)], rootPop.population_id);
  const largePop = newPopulation("Large", [newGateRef(large.gate_id)], rootPop.population_id);
  rootPop.children = [smallPop.population_id, largePop.population_id];
  Object.assign(state, {
    gates: { [small.gate_id]: small, [large.gate_id]: large },
    gate_order: [small.gate_id, large.gate_id],
    populations: { [rootPop.population_id]: rootPop, [smallPop.population_id]: smallPop, [largePop.population_id]: largePop },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const s = state as CoreState;
  const settings: ProportionsSettings = {
    ...BASE_PROPORTIONS_SETTINGS,
    files: [],
    hierarchy: s.active_hierarchy_id,
    parent: rootPop.population_id,
    selectedPops: [smallPop.population_id, largePop.population_id],
    groupSel: "condition",
    unitSel: PROPORTIONS_SAMPLE_FACTOR,
    includeUngated: false,
    channel: "FSC-A",
  };
  return { state: s, settings };
}
const T = tree();

interface FileSpec {
  id: string;
  name: string;
  fsc: number[];
  condition: string;
  donor: string;
}

function files(rng: Rng, n = rng.int(1, 6)): FileSpec[] {
  return Array.from({ length: n }, (_, j) => ({
    id: `f${j + 1}`,
    name: `D${j + 1}.fcs`,
    // 1 to 6 events, each Small (below 25) or Large (above 25: an event on the gates' shared edge is in both).
    fsc: Array.from({ length: rng.int(1, 6) }, () => (rng.bool() ? rng.int(1, 24) : rng.int(26, 60))),
    condition: rng.pick(["control", "treated"]),
    donor: rng.pick(["B1", "B2", "B3"]),
  }));
}

function refOf(spec: FileSpec): ProportionsSampleRef {
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: spec.fsc.length,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "SSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(spec.fsc.map(() => 100)), Float32Array.from(spec.fsc)],
  };
  return { id: spec.id, name: spec.name, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
}

type Unit = "file" | "donor";

function table(specs: readonly FileSpec[], unit: Unit) {
  const refs = specs.map(refOf);
  const metadata = Object.fromEntries(specs.map((s) => [s.id, { condition: s.condition, donor: s.donor }]));
  const settings = { ...T.settings, files: specs.map((s) => s.id), unitSel: unit === "file" ? PROPORTIONS_SAMPLE_FACTOR : "donor" };
  const model = buildProportionsModel(settings, refs, T.state, metadata, {});
  const names = new Map(specs.map((s) => [s.id, s.name]));
  return proportionsDataTable(model, { group: "condition", unit: unit === "file" ? "File" : "donor" }, (id) => names.get(id) ?? id, unit === "file");
}

/** A table's rows as text, sorted: compared as a multiset. */
const rowSet = (t: ReturnType<typeof table>) => t.rows.map((row) => row.join("|")).sort();

/** A file's rows as they should read: population, count, total, from its events alone. */
function ownRows(spec: FileSpec) {
  const small = spec.fsc.filter((v) => v < 25).length;
  const large = spec.fsc.length - small;
  return [
    ["Small", small, spec.fsc.length],
    ["Large", large, spec.fsc.length],
  ];
}

/** Each (donor, condition, population)'s unit value, the last column, from a table with donors as the unit. */
function unitValues(t: ReturnType<typeof table>): Map<string, string | number> {
  const at = (title: string) => t.header.indexOf(title);
  const out = new Map<string, string | number>();
  for (const row of t.rows) out.set([row[at("donor")], row[at("condition")], row[at("Population")]].join("|"), row.at(-1)!);
  return out;
}

describe("Proportion chart data table: rows by file identity", () => {
  it("files as the unit: each file's rows are its own counts, named by the file, in any order of the files", () => {
    forCases(N, 31, ({ rng, tag }) => {
      const specs = files(rng);
      const t = table(specs, "file");
      expect(t.header.slice(0, 5), tag).toEqual(["File", "condition", "Population", "Count", "Total"]);
      for (const spec of specs) {
        const mine = t.rows.filter((row) => row[0] === spec.name).map((row) => [row[2], row[3], row[4]]);
        expect(mine, `${tag} ${spec.name}`).toEqual(ownRows(spec));
        expect(t.rows.filter((row) => row[0] === spec.name).every((row) => row[1] === spec.condition), `${tag} ${spec.name}'s group`).toBe(true);
      }
      expect(rowSet(table(rng.permute(specs), "file")), `${tag} permuted`).toEqual(rowSet(t));
    });
  });

  it("files as the unit: leaving a file out or adding one changes no other file's rows", () => {
    forCases(N, 32, ({ rng, tag }) => {
      const specs = files(rng, rng.int(2, 6));
      const whole = rowSet(table(specs, "file"));
      const out = rng.int(0, specs.length - 1);
      const dropped = rowSet(table(specs.filter((_, j) => j !== out), "file"));
      expect(dropped, `${tag} drop ${specs[out].id}`).toEqual(whole.filter((row) => !row.startsWith(`${specs[out].name}|`)));
      const extra: FileSpec = { ...files(rng, 1)[0], id: "f9", name: "D9.fcs" };
      const at = rng.int(0, specs.length);
      const added = rowSet(table([...specs.slice(0, at), extra, ...specs.slice(at)], "file"));
      expect(added.filter((row) => !row.startsWith("D9.fcs|")), `${tag} add f9 at ${at}`).toEqual(whole);
    });
  });

  it("donors as the unit: each unit's pooled value and the rows are the same in any order of the files", () => {
    forCases(N, 33, ({ rng, tag }) => {
      const specs = files(rng);
      const a = table(specs, "donor");
      const b = table(rng.permute(specs), "donor");
      expect(rowSet(b), tag).toEqual(rowSet(a));
      expect(new Map([...unitValues(b)].sort()), tag).toEqual(new Map([...unitValues(a)].sort()));
    });
  });

  it("donors as the unit: leaving a file out or adding one changes no other unit's value", () => {
    forCases(N, 34, ({ rng, tag }) => {
      const specs = files(rng, rng.int(2, 6));
      const whole = unitValues(table(specs, "donor"));
      const out = rng.int(0, specs.length - 1);
      const dropped = unitValues(table(specs.filter((_, j) => j !== out), "donor"));
      const touched = `${specs[out].donor}|${specs[out].condition}|`;
      for (const [key, value] of whole) if (!key.startsWith(touched)) expect(dropped.get(key), `${tag} drop ${specs[out].id}: ${key}`).toEqual(value);
      const extra: FileSpec = { ...files(rng, 1)[0], id: "f9", name: "D9.fcs" };
      const added = unitValues(table([...specs, extra], "donor"));
      const touchedAdd = `${extra.donor}|${extra.condition}|`;
      for (const [key, value] of whole) if (!key.startsWith(touchedAdd)) expect(added.get(key), `${tag} add f9 (${extra.donor}, ${extra.condition}): ${key}`).toEqual(value);
    });
  });

  // U13 (first code review, 2026-12-10): with a metadata column as the unit the rows are still one
  // per file and population, but the model keeps no file id (SampleComposition has unit, group and
  // facet only; proportionsModel.ts `scalar`) and the table drops its File column
  // (plottingData.ts, `header.filter((_, i) => i !== 0)` when the unit is not the file), so two files
  // of one donor in one group give rows that cannot be told apart, in the CSV and on screen.
  // Case 0: f1 and f2, both donor B1, control.
  it.fails("[XF:U13] U13: with donors as the unit, a per-file row does not name the file its counts are from", () => {
    const check = (specs: FileSpec[], tag: string) => {
      const t = table(specs, "donor");
      const fileAt = t.header.indexOf("File");
      expect(fileAt, `${tag} a File column`).toBeGreaterThanOrEqual(0);
      for (const spec of specs) {
        const mine = t.rows.filter((row) => row[fileAt] === spec.name).map((row) => [row[t.header.indexOf("Population")], row[t.header.indexOf("Count")], row[t.header.indexOf("Total")]]);
        expect(mine, `${tag} ${spec.name}'s rows`).toEqual(ownRows(spec));
      }
    };
    check(
      [
        { id: "f1", name: "D1.fcs", fsc: [10, 20, 30, 40, 50], condition: "control", donor: "B1" },
        { id: "f2", name: "D2.fcs", fsc: [12, 22, 36], condition: "control", donor: "B1" },
      ],
      "fixed case: files [f1, f2], both donor B1, control",
    );
    forCases(N, 35, ({ rng, tag }) => check(files(rng), tag));
  });
});
