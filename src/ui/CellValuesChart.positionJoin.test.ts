// Position-join properties (proposal B2) of a per-cell or statistic chart of several channels:
// channelCellPanels (CellValuesChart) and statisticChannelsFrame (StatisticChart), each from one
// model per channel (buildCellValuesModel). The second code review's PLOT-4: a group missing from
// the second channel was drawn in another group's colour, each channel's slots being coloured by
// their place among that channel's own groups. A group's colour is by design its place among the
// chart's groups (the column's levels where it has them, else the order the files give them;
// levelOrder.ts), so it may follow the files' order; what must hold is that a group has one
// colour in every channel's panels, the colour the legend (`groups`) gives it, and that every
// mark is its own group's, population's and file's. With the column's levels given, the order
// of the files changes nothing. Synthetic files f1 to f6 (D1.fcs to D6.fcs), conditions
// control/treated/stim, some without CD3-A; nothing here is a real experiment.

import { describe, expect, it } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, type CoreState } from "../store";
import { BASE_PROPORTIONS_SETTINGS, PROPORTIONS_SAMPLE_FACTOR, type ProportionsSettings } from "../engine/proportionsSettings";
import { buildCellValuesModel, cellStatistic } from "../engine/cellValuesModel";
import type { ProportionsSampleRef } from "../engine/proportionsModel";
import { channelCellPanels } from "./CellValuesChart";
import { statisticChannelsFrame } from "./StatisticChart";
import type { ChartXAxis } from "./chart/chartXAxis";
import { forCases, type Rng } from "../positionJoin/prop";

const N = 60;
const CONDITIONS = ["control", "treated", "stim"];
const CHANNELS = ["FSC-A", "CD3-A"];

/** All Events -> CD4_positive (SSC-A 0..5000) and CD8_positive (SSC-A 2000..10000), overlapping. */
function tree() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const g4 = { ...newGate("CD4_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [1e6, 5000]]), space: "raw" as const };
  const g8 = { ...newGate("CD8_gate", "rectangle", "FSC-A", "SSC-A", [[0, 2000], [1e6, 10000]]), space: "raw" as const };
  const cd4 = newPopulation("CD4_positive", [{ gate_id: g4.gate_id, include: true }], root.population_id);
  const cd8 = newPopulation("CD8_positive", [{ gate_id: g8.gate_id, include: true }], root.population_id);
  root.children = [cd4.population_id, cd8.population_id];
  Object.assign(state, {
    gates: { [g4.gate_id]: g4, [g8.gate_id]: g8 },
    gate_order: [g4.gate_id, g8.gate_id],
    populations: { [root.population_id]: root, [cd4.population_id]: cd4, [cd8.population_id]: cd8 },
    root_population_id: root.population_id,
    active_population_id: root.population_id,
  });
  return { state: state as CoreState, root, cd4, cd8 };
}
const T = tree();

interface FileSpec {
  id: string;
  name: string;
  condition: string;
  cd3: boolean;
  /** Each event: FSC-A, SSC-A, CD3-A. */
  events: [number, number, number][];
}

function files(rng: Rng, n = rng.int(1, 6)): FileSpec[] {
  return Array.from({ length: n }, (_, j) => ({
    id: `f${j + 1}`,
    name: `D${j + 1}.fcs`,
    condition: rng.pick(CONDITIONS),
    cd3: rng.bool(0.7),
    events: Array.from({ length: rng.int(1, 6) }, () => [1000 * (j + 1) + rng.int(0, 900), rng.int(0, 9000), 50000 + 1000 * (j + 1) + rng.int(0, 900)] as [number, number, number]),
  }));
}

function refOf(spec: FileSpec): ProportionsSampleRef {
  const channels = [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ...(spec.cd3 ? [{ index: 2, name: "CD3-A", marker: null, bits: 32, range: 262144 }] : []),
  ];
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: spec.events.length,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels,
    columns: channels.map((_, c) => Float32Array.from(spec.events.map((e) => e[c]))),
  };
  return { id: spec.id, name: spec.name, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
}

function settingsFor(specs: readonly FileSpec[], valueKind: "cells" | "statistic", xAxis: ChartXAxis): ProportionsSettings {
  return {
    ...BASE_PROPORTIONS_SETTINGS,
    valueKind,
    plotType: "box",
    files: specs.map((s) => s.id),
    hierarchy: T.state.active_hierarchy_id,
    parent: T.root.population_id,
    selectedPops: [T.cd4.population_id, T.cd8.population_id],
    groupSel: "condition",
    unitSel: PROPORTIONS_SAMPLE_FACTOR,
    xAxis: xAxis === "together" ? "groups" : xAxis,
    populationsTogether: xAxis === "together",
    channel: CHANNELS[0],
  };
}

/** One model per channel, in the channel order given. */
function parts(specs: readonly FileSpec[], valueKind: "cells" | "statistic", xAxis: ChartXAxis, channels: readonly string[]) {
  const refs = specs.map(refOf);
  const metadata = Object.fromEntries(specs.map((s) => [s.id, { condition: s.condition }]));
  const settings = settingsFor(specs, valueKind, xAxis);
  return channels.map((channel) => ({
    key: channel,
    label: channel,
    model: buildCellValuesModel({ ...settings, channel }, refs, T.state, metadata, valueKind === "statistic" ? { poolBy: "unit", values: "raw" } : {}),
  }));
}

/** A drawn slot as identity -> what it is drawn with: channel, population, group (and unit) -> colour and values. */
type Drawn = Map<string, { colour: number; values: number[] }>;

function cellsDrawn(specs: readonly FileSpec[], xAxis: ChartXAxis, channels: readonly string[], levels?: string[]) {
  const ps = parts(specs, "cells", xAxis, channels);
  const { panels, groups } = channelCellPanels(ps, xAxis, undefined, undefined, levels ? { groups: levels } : {});
  const drawn: Drawn = new Map();
  for (const panel of panels) {
    const model = ps.find((p) => p.key === panel.channel)!.model;
    panel.slots.forEach((slot, s) => {
      // What the slot is: its group and population, by name.
      const group = xAxis === "populations" ? panel.group! : slot.label;
      const cat = xAxis === "groups" ? model.catLevels.indexOf(panel.population!) : xAxis === "populations" ? s : (slot as { cat?: number }).cat!;
      const population = model.catLevels[cat];
      if (slot.violin) {
        expect(slot.violin.group, `${panel.key} slot ${s}: the mark's group`).toBe(group);
        expect(model.catLevels[slot.violin.cat], `${panel.key} slot ${s}: the mark's population`).toBe(population);
        // The mark is the channel's own model's for that group and population.
        const own = model.violins.find((v) => v.group === group && model.catLevels[v.cat] === population);
        expect([...slot.violin.values], `${panel.key} slot ${s}: the mark's cells`).toEqual([...(own?.values ?? [])]);
      }
      drawn.set([panel.channel, population, group].join("|"), { colour: slot.colour, values: [...(slot.violin?.values ?? [])] });
    });
  }
  return { drawn, groups, ps };
}

function statisticDrawn(specs: readonly FileSpec[], xAxis: ChartXAxis, channels: readonly string[], levels?: string[]) {
  const ps = parts(specs, "statistic", xAxis, channels);
  const settings = { ...settingsFor(specs, "statistic", xAxis), plotType: "box" as const };
  const frame = statisticChannelsFrame(ps, settings, undefined, undefined, levels ? { groups: levels } : {});
  const drawn: Drawn = new Map();
  for (const panel of frame.panels) {
    const model = ps.find((p) => p.key === panel.channel)!.model;
    panel.slots.forEach((slot, s) => {
      const group = xAxis === "populations" ? panel.group! : slot.label;
      const cat = xAxis === "groups" ? model.catLevels.indexOf(panel.population!) : xAxis === "populations" ? s : slot.cat!;
      for (const point of slot.points) {
        expect(point.group, `${panel.key} slot ${s}: the point's group`).toBe(group);
        expect(point.cat, `${panel.key} slot ${s}: the point's population`).toBe(cat);
        // The point is its file's statistic of its own cells, on this channel.
        const spec = specs.find((f) => f.name === point.unit)!;
        expect(point.files, `${panel.key}: ${point.unit}'s files`).toEqual([spec.name]);
        const column = CHANNELS.indexOf(panel.channel!) === 0 ? 0 : 2;
        const inCat = (e: [number, number, number]) => (model.catLevels[cat] === "CD4_positive" ? e[1] <= 5000 : e[1] >= 2000);
        const own = Float32Array.from(spec.events.filter(inCat).map((e) => e[column])).sort();
        expect(point.value, `${panel.key}: ${point.unit}'s value`).toBeCloseTo(cellStatistic(own, "median"), 6);
        drawn.set([panel.channel, model.catLevels[cat], group, point.unit].join("|"), { colour: slot.colour, values: [point.value] });
      }
      drawn.set([panel.channel, model.catLevels[cat], group].join("|"), { colour: slot.colour, values: slot.points.map((p) => p.value).sort((a, b) => a - b) });
    });
  }
  return { drawn, groups: frame.groups, ps };
}

const BUILDERS = { cells: cellsDrawn, statistic: statisticDrawn } as const;

/** Each group's one colour over the drawn slots; fails when a group has two. */
function groupColours(drawn: Drawn, tag: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, { colour }] of drawn) {
    const group = key.split("|")[2];
    if (out.has(group)) expect(colour, `${tag} ${key}: ${group} has one colour in every channel`).toBe(out.get(group));
    else out.set(group, colour);
  }
  return out;
}

describe.each(["cells", "statistic"] as const)("Several channels, %s: each mark its own group's, in its group's colour", (kind) => {
  const build = BUILDERS[kind];

  it("gives each group one colour in every channel, the legend's, and every mark its own group, population and file", () => {
    forCases(N, 41, ({ rng, tag }) => {
      const specs = files(rng);
      const channels = rng.shuffle(CHANNELS);
      const { drawn, groups, ps } = build(specs, "groups", channels);
      // The legend's groups: every group any channel holds, each once.
      const held = new Set(ps.flatMap((p) => p.model.violins.map((v) => v.group)));
      expect(new Set(groups), tag).toEqual(held);
      expect(groups.length, tag).toBe(held.size);
      for (const [group, colour] of groupColours(drawn, tag)) expect(colour, `${tag} ${group}: the legend's colour`).toBe(groups.indexOf(group));
    });
  });

  it("binds every mark with the populations along x, or together, to its group and population", () => {
    forCases(N, 42, ({ rng, tag }) => {
      const specs = files(rng);
      for (const xAxis of ["populations", "together"] as const) {
        const { drawn, ps } = build(specs, xAxis, rng.shuffle(CHANNELS));
        // With the populations along x or together, a slot's colour is its population's.
        for (const [key, { colour }] of drawn) {
          const [channel, population] = key.split("|");
          expect(colour, `${tag} ${xAxis} ${key}`).toBe(ps.find((p) => p.key === channel)!.model.catLevels.indexOf(population));
        }
      }
    });
  });

  it("with the column's levels, draws every mark the same, in the same colour, in any order of the files", () => {
    forCases(N, 43, ({ rng, tag }) => {
      const specs = files(rng);
      const channels = rng.shuffle(CHANNELS);
      const levels = rng.shuffle(CONDITIONS);
      const a = build(specs, "groups", channels, levels);
      const b = build(rng.permute(specs), "groups", channels, levels);
      expect(b.groups, tag).toEqual(a.groups);
      expect(new Map([...b.drawn].sort()), tag).toEqual(new Map([...a.drawn].sort()));
    });
  });

  it("with the column's levels, leaving a file out or adding one changes no other group's marks or colour while the chart's groups stay", () => {
    forCases(N, 44, ({ rng, tag }) => {
      const specs = files(rng, rng.int(2, 6));
      const channels = rng.shuffle(CHANNELS);
      const levels = rng.shuffle(CONDITIONS);
      const whole = build(specs, "groups", channels, levels);
      const out = rng.int(0, specs.length - 1);
      const extra: FileSpec = { ...files(rng, 1)[0], id: "f9", name: "D9.fcs" };
      for (const [label, variant, touched] of [
        [`drop ${specs[out].id}`, specs.filter((_, j) => j !== out), specs[out].condition],
        [`add f9 (${extra.condition})`, [...specs, extra], extra.condition],
      ] as const) {
        const other = build(variant, "groups", channels, levels);
        // A group no file holds any more leaves the chart, and the groups after it move up a colour
        // (a level no value carries is dropped: levelOrder.ts); that case is left to the others.
        if (other.groups.join("|") !== whole.groups.join("|")) continue;
        for (const [key, value] of whole.drawn) {
          if (key.split("|")[2] === touched) continue;
          expect(other.drawn.get(key), `${tag} ${label}: ${key}`).toEqual(value);
        }
      }
    });
  });
});
