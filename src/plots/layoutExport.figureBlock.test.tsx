// @vitest-environment jsdom
// A Layout sheet holding an Illustration figure with a violin panel per file must export every
// panel and every file heading. The figure is drawn by the real FigureGrid and FigureChartPanel,
// placed in a Layout block, and composed by the sheet exporter. Synthetic files D1 and D2.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, layoutFigure, migrateFigure, prepareFigureSource, type FigurePopulation, type FigureSample, type FigureSpec } from "../engine/figure";
import { defaultIllustrationConfig } from "../engine/figureDefaults";
import type { IllustrationConfig } from "../engine/workspace";
import { buildFigureChartPanel } from "../ui/figureChartData";
import { FigureGrid } from "../ui/FigureGrid";
import { composeLayoutSVG } from "../plots/layoutExport";
import { createLayoutSheet } from "../engine/layout";

let root: Root;
let canvas: HTMLElement;
let restoreRect: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no layout: every element is given a box, so nothing is skipped as zero-sized.
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const page = this.classList?.contains("gl-layout-canvas");
    const [left, top, width, height] = page ? [0, 0, 1123, 794] : [20, 20, 200, 200];
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
  };
  restoreRect = () => { Element.prototype.getBoundingClientRect = original; };
  canvas = document.createElement("section");
  canvas.className = "gl-layout-canvas";
  document.body.appendChild(canvas);
});

afterEach(() => {
  act(() => root.unmount());
  canvas.remove();
  restoreRect();
  vi.unstubAllGlobals();
});

// Each event is [FITC-A (CD4), PE-A (CD8), FSC-A]; the quadrant's centre is 1000, 1000.
const LOW = 100;
const HIGH = 5000;
const EVENTS: Record<string, [number, number, number][]> = {
  D1: [[LOW, HIGH, 10], [HIGH, LOW, 50], [HIGH, LOW, 60], [HIGH, LOW, 70]],
  D2: [[LOW, HIGH, 15], [HIGH, LOW, 55], [HIGH, LOW, 65], [LOW, LOW, 90]],
};

function file(id: string): FigureSample {
  const events = EVENTS[id];
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "PE-A", marker: "CD8", bits: 32, range: 262144 },
    { index: 2, name: "FSC-A", marker: null, bits: 32, range: 262144 },
  ];
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: events.length, instrument: "flow", keywords: {}, spillover: null, channels,
    columns: channels.map((_, c) => Float32Array.from(events.map((event) => event[c]))),
  };
  return { id, name: `${id}.fcs`, sample: new Sample(fcs), hierarchyId: DEFAULT_HIERARCHY_ID, metadata: {} };
}

function figureSheet() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "CD4", yChannel: "CD8", center: [1000, 1000], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["CD8_positive", "double_positive", "CD4_positive", "double_negative"],
  });
  const core = state as CoreState;
  const trees = figureHierarchies(core);
  const samples = ["D1", "D2"].map(file);
  const sources = samples.map((entry) => prepareFigureSource(entry, trees[entry.hierarchyId], core));
  const ref = (name: string): FigurePopulation => ({ hierarchyId: DEFAULT_HIERARCHY_ID, populationId: Object.values(core.populations).find((p) => p.name === name)!.population_id, label: name });
  const figure: FigureSpec = {
    ...migrateFigure(null, samples, trees, DEFAULT_HIERARCHY_ID, "FSC-A", "FSC-A"),
    sampleIds: ["D1", "D2"],
    populations: [ref("CD4_positive")],
    plots: [{ id: "chart", name: "Chart", x: "FSC-A", y: "FSC-A", type: "chart", chart: { valueKind: "cells", plotType: "violin" }, populations: [ref("CD8_positive"), ref("CD4_positive")] }],
    rows: ["plots"],
    columns: ["samples"],
    pages: [],
    composition: "separate",
    panelSize: 200,
  };
  const config: IllustrationConfig = { ...defaultIllustrationConfig(), figure };
  const page = layoutFigure(figure, samples, trees)[0];
  const data = Object.fromEntries(page.panels.filter((panel) => panel.samples.length).map((panel) => [panel.key, buildFigureChartPanel(panel, figure, sources, trees, { state: core })]));
  return { page, data, config };
}

describe("Layout export of an Illustration figure block", () => {
  it("writes each file's chart panel and heading", () => {
    const { page, data, config } = figureSheet();
    // The Layout block: an item holding the figure host, as LayoutTab places a "+ Illustration figure".
    const item = document.createElement("article");
    item.className = "gl-layout-item";
    item.dataset.title = "Figure";
    const host = document.createElement("div");
    host.className = "gl-layout-plot-host gl-layout-figure-host";
    item.appendChild(host);
    canvas.appendChild(item);
    root = createRoot(host);
    act(() => root.render(<FigureGrid page={page} panels={data} config={config} size={200} showGates={false} />));

    // What the page shows: two chart panels and the headings D1.fcs and D2.fcs.
    const shownPanels = host.querySelectorAll(".gl-figure-chart svg.gl-prop-panel").length;
    const shownText = host.textContent ?? "";
    expect(shownPanels).toBe(2);
    expect(shownText).toContain("D1.fcs");
    expect(shownText).toContain("D2.fcs");

    const { root: svg } = composeLayoutSVG(canvas, createLayoutSheet("Sheet 1"), { dpi: 300, zoom: 1 });
    // Every panel the page shows is in the file, as the figure branch names them, and each file's heading.
    const written = new XMLSerializer().serializeToString(svg);
    const texts = [...svg.querySelectorAll("text")].map((t) => t.textContent?.trim() ?? "");
    expect.soft([...svg.querySelectorAll(":scope > g")].map((g) => g.id)).toEqual(expect.arrayContaining(["figure-1-Figure-chart-1", "figure-1-Figure-chart-2"]));
    expect.soft(svg.querySelectorAll("svg.gl-prop-panel").length).toBe(shownPanels);
    expect.soft(texts.filter((t) => t.endsWith(".fcs"))).toEqual(expect.arrayContaining(["D1.fcs", "D2.fcs"]));
    expect(written.length).toBeGreaterThan(0);
  });
});
