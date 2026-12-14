// @vitest-environment jsdom
// An Illustration summary panel of a composition (stacked bar) spanning the file columns D1 | D3 |
// D2 keeps each file's bar under its own column when a file is left out of the composition (here
// D3, whose populations the figure deselects): D3's place stays, empty, as the per-cell and
// statistic summaries keep theirs. The quadrant is drawn and its events counted in each file. And a
// stacked bar averaged over replicate units keeps an empty slot for a group whose files hold no
// events, as it does without averaging. Synthetic files D1 to D3; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReducer, initialCoreState, recompute, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, layoutFigure, migrateFigure, prepareFigureSource, type FigurePopulation, type FigureSample, type FigureSpec } from "../engine/figure";
import { defaultIllustrationConfig } from "../engine/figureDefaults";
import type { IllustrationConfig } from "../engine/workspace";
import { buildFigureChartPanel, type FigureChartData } from "./figureChartData";
import { FigureChartPanel } from "./FigureChartPanel";
import { summaryFrame } from "./FigureGrid";
import { I18nProvider } from "./i18n";
import { ProportionsChart } from "./ProportionsChart";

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

type Event = [number, number, number];
const LOW = 100;
const HIGH = 5000;
const EVENTS: Record<string, Event[]> = {
  D1: [[LOW, HIGH, 10], [LOW, HIGH, 20], [HIGH, LOW, 50], [LOW, LOW, 90]],
  D2: [[LOW, HIGH, 15], [HIGH, LOW, 55], [HIGH, LOW, 65], [LOW, LOW, 95]],
  D3: [[LOW, HIGH, 25], [HIGH, LOW, 75], [LOW, LOW, 85]],
};

function file(id: string): FigureSample {
  const events = EVENTS[id];
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "PE-A", marker: "CD8", bits: 32, range: 262144 },
    { index: 2, name: "FSC-A", marker: null, bits: 32, range: 262144 },
  ];
  const fcs: FcsFile = { version: "FCS3.1", nEvents: events.length, instrument: "flow", keywords: {}, spillover: null, channels, columns: channels.map((_, c) => Float32Array.from(events.map((e) => e[c]))) };
  return { id, name: `${id}.fcs`, sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID, metadata: {} };
}

const SIZE = 200;

function build(deselectD3: boolean) {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "CD4", yChannel: "CD8", center: [1000, 1000], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["CD8_positive", "double_positive", "CD4_positive", "double_negative"],
  });
  const core = state as CoreState;
  const trees = figureHierarchies(core);
  const samples = ["D1", "D3", "D2"].map(file);
  const sources = samples.map((entry) => prepareFigureSource(entry, trees[entry.hierarchyId], core));
  const ref = (name: string): FigurePopulation => ({ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: Object.values(core.populations).find((p) => p.name === name)!.population_id, label: name });
  const refs = [ref("CD8_positive"), ref("CD4_positive")];
  const figure: FigureSpec = {
    ...migrateFigure(null, samples, trees, DEFAULT_HIERARCHY_ID, "FSC-A", "FSC-A"),
    sampleIds: ["D1", "D3", "D2"],
    populations: [{ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: core.root_population_id!, label: "All Events" }],
    plots: [{ id: "chart", name: "Chart", x: "FSC-A", y: "FSC-A", type: "chart", chart: { valueKind: "proportion", plotType: "stacked", summary: true }, populations: refs }],
    rows: ["populations", "plots"],
    columns: ["samples"],
    pages: [],
    composition: "separate",
    panelSize: SIZE,
    // D3: the figure draws none of the chart's populations in it.
    ...(deselectD3 ? { samplePopulations: { D1: refs, D2: refs, D3: [] } } : {}),
  };
  const config: IllustrationConfig = { ...defaultIllustrationConfig(), figure };
  const panel = layoutFigure(figure, samples, trees)[0].panels.find((p) => p.span)!;
  const data = buildFigureChartPanel(panel, figure, sources, trees, { state: core });
  return { panel, data, config, core };
}

/** The centre of each stacked bar drawn, left to right. */
function barCentres(b: ReturnType<typeof build>): number[] {
  act(() => root.render(<FigureChartPanel chart={b.panel.plot.chart!} data={b.data} config={b.config} size={SIZE} containerId="figure-chart" frame={summaryFrame(b.panel, SIZE)} />));
  const rects = [...host.querySelectorAll<SVGRectElement>(".gl-figure-chart svg.gl-prop-panel rect.gl-prop-mark")];
  return [...new Set(rects.map((r) => Number(r.getAttribute("x")) + Number(r.getAttribute("width")) / 2).map((x) => Math.round(x * 100) / 100))].sort((a, b) => a - b);
}

describe("A composition summary keeps each file's bar under its own column", () => {
  it("control: with every file drawn, the bars are one column pitch apart", () => {
    const b = build(false);
    expect(b.panel.samples).toEqual(["D1", "D3", "D2"]);
    const pitch = summaryFrame(b.panel, SIZE)!.columns!.pitch;
    const centres = barCentres(b);
    expect(centres).toHaveLength(3);
    expect(centres[1] - centres[0]).toBeCloseTo(pitch, 1);
    // Left to right, D1 (CD8 2 of 4), D3 (1 of 3), D2 (1 of 4), as the columns.
    const cd8 = [...host.querySelectorAll(".gl-figure-chart svg.gl-prop-panel rect.gl-prop-mark title")].map((t) => t.textContent ?? "").filter((t) => t.startsWith("CD8_positive"));
    expect(cd8.map((t) => t.split(": ")[1].split(" ")[0])).toEqual(["50.0%", "33.3%", "25.0%"]);
  });

  it("with D3 left out, D1's bar stays under column 1 and D2's under column 3 (two pitches apart)", () => {
    const b = build(true);
    // The quadrant counted in D1 and D2: CD8_positive 2 and 1, CD4_positive 1 and 2.
    const counted = (id: string) => {
      const { core } = b;
      const pops = recompute(file(id).sample, core).populations;
      const of = (name: string) => pops[Object.values(core.populations).find((p) => p.name === name)!.population_id].event_count;
      return [of("CD8_positive"), of("CD4_positive")];
    };
    expect(counted("D1")).toEqual([2, 1]);
    expect(counted("D2")).toEqual([1, 2]);
    expect(b.panel.samples).toEqual(["D1", "D3", "D2"]);
    const chart = b.data.config!.chart as FigureChartData;
    // D3 is left out of the composition, and named in the panel's note.
    expect(chart.proportions!.perSample.map((row) => row.unit)).toEqual(["D1", "D2"]);
    const pitch = summaryFrame(b.panel, SIZE)!.columns!.pitch;
    const centres = barCentres(b);
    expect(centres).toHaveLength(2);
    // Columns 1 and 3: two pitches apart, as with every file drawn.
    expect(centres[1] - centres[0]).toBeCloseTo(2 * pitch, 1);
    // D1's and D2's bars are their counted shares of all events: 2 of 4 and 1 of 4 CD8_positive.
    const cd8 = [...host.querySelectorAll(".gl-figure-chart svg.gl-prop-panel rect.gl-prop-mark title")].map((t) => t.textContent ?? "").filter((t) => t.startsWith("CD8_positive"));
    expect(cd8.map((t) => t.split(": ")[1].split(" ")[0])).toEqual(["50.0%", "25.0%"]);
    expect(chart.files).toBe(2);
    // The same columns as with every file drawn.
    const all = barCentres(build(false));
    expect(centres[0]).toBeCloseTo(all[0], 1);
    expect(centres[1]).toBeCloseTo(all[2], 1);
  });
});

describe("A stacked bar averaged over replicate units", () => {
  it("keeps an empty slot for a group whose files hold no events", () => {
    const row = (unit: string, group: string, counts: number[]) => ({ unit, group, facet: null, catCounts: counts });
    act(() =>
      root.render(
        <I18nProvider>
          <ProportionsChart
            plotType="stacked"
            model={{ catLevels: ["CD4_positive", "ungated"], hasFacet: false, perSample: [row("D1", "control", [2, 2]), row("D2", "treated", [0, 0]), row("D3", "stim", [1, 3])] }}
            catColors={["#1f77b4", "#cccccc"]}
            palette="paired"
            averagePerUnit
            populations={{}}
            fonts={{ tick: 9, axis: 10, legend: 11 }}
            containerId="stacked-chart"
          />
        </I18nProvider>,
      ),
    );
    const panel = host.querySelector("svg.gl-prop-panel")!;
    // Each text's own words, without the tooltip a <title> inside it holds.
    const ticks = [...panel.querySelectorAll("text")].map((text) => [...text.childNodes].filter((node) => node.nodeName !== "title").map((node) => node.textContent).join(""));
    expect(ticks.filter((t) => ["control", "treated", "stim"].includes(t))).toEqual(["control", "treated", "stim"]);
    // Two bars drawn, three slots: control's and stim's bars two slots apart.
    const centres = [...new Set([...panel.querySelectorAll<SVGRectElement>("rect.gl-prop-mark")].map((r) => Number(r.getAttribute("x")) + Number(r.getAttribute("width")) / 2))].sort((a, b) => a - b);
    expect(centres).toHaveLength(2);
    const marks = [...panel.querySelectorAll("rect.gl-prop-mark title")].map((t) => t.textContent ?? "");
    expect(marks.filter((t) => t.startsWith("CD4_positive")).map((t) => t.split(": ")[1].split(" ")[0])).toEqual(["50.0%", "25.0%"]);
  });
});
