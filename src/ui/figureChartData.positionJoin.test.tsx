// @vitest-environment jsdom
// Position-join properties (proposal B2) of an Illustration chart panel spanning the file columns
// (a summary: buildFigureChartPanel, drawn by FigureChartPanel): a place along x per file column,
// each file's marks at its own place. The second code review's PLOT-3: a composition summary moved
// the bars under the wrong file columns when a file was left out of the chart. Checked here, for
// a composition, a per-cell chart and a statistic: every file's marks are its own (its counts,
// cells or value) at its own place, in any order of the files and with any file left out or added;
// a file left out keeps its place, empty; and the composition's bars are drawn under their own
// files' columns. A quadrant at (1000, 1000) on CD4 x CD8 gives CD8_positive (low CD4, high CD8)
// and CD4_positive (high CD4, low CD8). Synthetic files f1 to f5 (D1.fcs to D5.fcs); nothing here
// is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, layoutFigure, migrateFigure, prepareFigureSource, type FigurePopulation, type FigureSample, type FigureSpec } from "../engine/figure";
import { defaultIllustrationConfig } from "../engine/figureDefaults";
import { cellStatistic } from "../engine/cellValuesModel";
import type { IllustrationConfig } from "../engine/workspace";
import { buildFigureChartPanel, type FigureChartData } from "./figureChartData";
import { FigureChartPanel } from "./FigureChartPanel";
import { summaryFrame } from "./FigureGrid";
import { forCases, type Rng } from "../positionJoin/prop";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const LOW = 100;
const HIGH = 5000;
const SIZE = 200;
type Event = [number, number, number];

interface FileSpec {
  id: string;
  /** Events: CD4, CD8, FSC-A. */
  events: Event[];
  /** The figure draws none of the chart's populations in the file: it is left out of the chart. */
  deselected: boolean;
}

function files(rng: Rng, n = rng.int(2, 5)): FileSpec[] {
  return Array.from({ length: n }, (_, j) => ({
    id: `f${j + 1}`,
    events: Array.from({ length: rng.int(1, 6) }, () => [rng.pick([LOW, HIGH]), rng.pick([LOW, HIGH]), 1000 * (j + 1) + rng.int(0, 900)] as Event),
    deselected: rng.bool(0.25),
  }));
}

const nameOf = (id: string) => `D${id.slice(1)}.fcs`;

function sampleOf(spec: FileSpec): FigureSample {
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "PE-A", marker: "CD8", bits: 32, range: 262144 },
    { index: 2, name: "FSC-A", marker: null, bits: 32, range: 262144 },
  ];
  const fcs: FcsFile = { version: "FCS3.1", nEvents: spec.events.length, instrument: "flow", keywords: {}, spillover: null, channels, columns: channels.map((_, c) => Float32Array.from(spec.events.map((e) => e[c]))) };
  return { id: spec.id, name: nameOf(spec.id), sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID, metadata: {} };
}

function workspace() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "CD4", yChannel: "CD8", center: [1000, 1000], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["CD8_positive", "double_positive", "CD4_positive", "double_negative"],
  });
  const core = state as CoreState;
  const ref = (name: string): FigurePopulation => ({ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: Object.values(core.populations).find((p) => p.name === name)!.population_id, label: name });
  return { core, trees: figureHierarchies(core), refs: [ref("CD8_positive"), ref("CD4_positive")] };
}
const WS = workspace();

/** Which population an event is in: 0 CD8_positive, 1 CD4_positive, else neither. */
const catOf = (e: Event) => (e[0] < 1000 && e[1] > 1000 ? 0 : e[0] > 1000 && e[1] < 1000 ? 1 : -1);

type Kind = "proportion" | "cells" | "statistic";

function build(specs: readonly FileSpec[], kind: Kind) {
  const samples = specs.map(sampleOf);
  const sources = samples.map((entry) => prepareFigureSource(entry, WS.trees[entry.hierarchyId], WS.core));
  const figure: FigureSpec = {
    ...migrateFigure(null, samples, WS.trees, DEFAULT_HIERARCHY_ID, "FSC-A", "FSC-A"),
    sampleIds: specs.map((s) => s.id),
    populations: [{ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: WS.core.root_population_id!, label: "All Events" }],
    plots: [{ id: "chart", name: "Chart", x: "FSC-A", y: "FSC-A", type: "chart", chart: { valueKind: kind, plotType: kind === "proportion" ? "stacked" : "box", summary: true }, populations: WS.refs }],
    rows: ["populations", "plots"],
    columns: ["samples"],
    pages: [],
    composition: "separate",
    panelSize: SIZE,
    samplePopulations: Object.fromEntries(specs.map((s) => [s.id, s.deselected ? [] : WS.refs])),
  };
  const config: IllustrationConfig = { ...defaultIllustrationConfig(), figure };
  const panel = layoutFigure(figure, samples, WS.trees)[0].panels.find((p) => p.span)!;
  const data = buildFigureChartPanel(panel, figure, sources, WS.trees, { state: WS.core });
  return { panel, data, config, chart: data.config?.chart as FigureChartData | undefined };
}

/**
 * Each drawn file's marks by identity: its place's label and, per population, its counts (a
 * composition), its cells' count (per-cell) or its value (statistic); and the chart's places.
 */
function marks(specs: readonly FileSpec[], kind: Kind) {
  const b = build(specs, kind);
  expect(b.panel.samples, "the panel spans the files, in the figure's order").toEqual(specs.map((s) => s.id));
  const chart = b.chart;
  const byFile = new Map<string, { place: string; values: (number | string)[] }>();
  if (!chart) return { b, byFile, places: [] as string[] };
  const places = chart.groupLevels ?? [];
  if (kind === "proportion") {
    for (const row of chart.proportions!.perSample) byFile.set(row.unit, { place: row.group, values: row.catCounts.slice(0, 2) });
  } else {
    for (const violin of chart.cells!.violins) {
      if (!violin.values.length) continue;
      // A file's place holds that file's cells alone; a statistic's point is the file's.
      const id = violin.unit ?? specs.find((s) => nameOf(s.id) === violin.files[0])?.id ?? violin.files[0];
      const entry = byFile.get(id) ?? { place: violin.group, values: ["", ""] };
      expect(entry.place, `${id}: one place`).toBe(violin.group);
      entry.values[violin.cat] = kind === "statistic" ? cellStatistic(violin.values, chart.settings.statistic) : violin.values.length;
      byFile.set(id, entry);
    }
  }
  return { b, byFile, places };
}

/** What a file's marks must be, from its events alone; null when the chart leaves it out. */
function own(spec: FileSpec, kind: Kind): (number | string)[] | null {
  if (spec.deselected) return null;
  const inCat = (c: number) => spec.events.filter((e) => catOf(e) === c);
  if (!inCat(0).length && !inCat(1).length && kind !== "proportion") return null;
  return [0, 1].map((c) => {
    const events = inCat(c);
    if (kind === "proportion") return events.length;
    if (!events.length) return "";
    if (kind === "cells") return events.length;
    return cellStatistic(Float32Array.from(events.map((e) => e[2])).sort(), "median");
  });
}

describe.each(["proportion", "cells", "statistic"] as const)("Illustration summary chart, %s: each file's marks at its own place", (kind) => {
  it("draws each file's own marks at its own place, a left-out file's place kept, in any order of the files", () => {
    forCases(40, 51, ({ rng, tag }) => {
      const specs = files(rng);
      if (specs.every((s) => own(s, kind) === null)) specs[0].deselected = false, (specs[0].events = [[LOW, HIGH, 1500]]);
      const a = marks(specs, kind);
      // Every place, in the files' order, left-out files included.
      expect(a.places, `${tag} places`).toEqual(specs.map((s) => nameOf(s.id)));
      for (const spec of specs) {
        const expected = own(spec, kind);
        const got = a.byFile.get(spec.id);
        if (expected === null) {
          expect(got, `${tag} ${spec.id} is left out`).toBeUndefined();
          continue;
        }
        expect(got?.place, `${tag} ${spec.id}'s place`).toBe(nameOf(spec.id));
        if (kind === "statistic") got!.values.forEach((v, c) => (typeof v === "number" ? expect(v, `${tag} ${spec.id} ${c}`).toBeCloseTo(expected[c] as number, 6) : expect(v, `${tag} ${spec.id} ${c}`).toBe(expected[c])));
        else expect(got?.values, `${tag} ${spec.id}'s marks`).toEqual(expected);
      }
      const b = marks(rng.permute(specs), kind);
      expect(new Map([...b.byFile].sort()), `${tag} permuted`).toEqual(new Map([...a.byFile].sort()));
    });
  });

  it("changes no other file's marks when a file is left out of the figure or added", () => {
    forCases(40, 52, ({ rng, tag }) => {
      const specs = files(rng, rng.int(3, 5));
      specs[0].deselected = false;
      specs[0].events.push([LOW, HIGH, 1500], [HIGH, LOW, 1600]);
      const whole = marks(specs, kind).byFile;
      const out = rng.int(1, specs.length - 1);
      const dropped = marks(specs.filter((_, j) => j !== out), kind).byFile;
      const extra: FileSpec = { ...files(rng, 1)[0], id: "f9", deselected: false };
      const at = rng.int(0, specs.length);
      const added = marks([...specs.slice(0, at), extra, ...specs.slice(at)], kind).byFile;
      for (const [id, value] of whole) {
        if (id !== specs[out].id) expect(dropped.get(id), `${tag} drop ${specs[out].id}: ${id}`).toEqual(value);
        expect(added.get(id), `${tag} add f9 at ${at}: ${id}`).toEqual(value);
      }
    });
  });
});

describe("Illustration composition summary, drawn: each bar under its own file's column (PLOT-3)", () => {
  /** The centre of each stacked bar drawn, left to right. */
  function barCentres(b: ReturnType<typeof build>): number[] {
    act(() => root.render(<FigureChartPanel chart={b.panel.plot.chart!} data={b.data} config={b.config} size={SIZE} containerId="figure-chart" frame={summaryFrame(b.panel, SIZE)} />));
    const rects = [...host.querySelectorAll<SVGRectElement>(".gl-figure-chart svg.gl-prop-panel rect.gl-prop-mark")];
    return [...new Set(rects.map((r) => Number(r.getAttribute("x")) + Number(r.getAttribute("width")) / 2).map((x) => Math.round(x * 100) / 100))].sort((p, q) => p - q);
  }

  it("spaces the drawn bars by their files' columns, with files left out between them", () => {
    forCases(25, 53, ({ rng, tag }) => {
      const specs = files(rng, rng.int(2, 5));
      const b = build(specs, "proportion");
      // The files the composition draws (a file whose events are all outside both populations is
      // drawn too, as the rest of the parent), by their columns.
      const units = new Set(b.chart?.proportions?.perSample.map((row) => row.unit) ?? []);
      const drawn = specs.flatMap((s, column) => (units.has(s.id) ? [column] : []));
      expect(drawn, `${tag} the drawn files`).toEqual(specs.flatMap((s, column) => (s.deselected ? [] : [column])));
      if (drawn.length < 2) return;
      const pitch = summaryFrame(b.panel, SIZE)!.columns!.pitch;
      const centres = barCentres(b);
      expect(centres.length, `${tag} one bar per drawn file`).toBe(drawn.length);
      centres.forEach((x, k) => expect(x - centres[0], `${tag} bar ${k} (column ${drawn[k]})`).toBeCloseTo((drawn[k] - drawn[0]) * pitch, 1));
    });
  });
});
