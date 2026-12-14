// @vitest-environment jsdom
// A Plotting chart's legend placed as its own Layout block ("Add panels" puts the legend below the
// panel blocks) holds no panel. The exported sheet writes it as the page shows it (LAY-1).
// Synthetic files D1, D2; populations Small, Large.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, type CoreState } from "../store";
import { BASE_PROPORTIONS_SETTINGS, type ProportionsSettings } from "../engine/proportionsSettings";
import { createLayoutSheet, type LayoutProportionsRecipe } from "../engine/layout";
import { LayoutProportionsSurface } from "../ui/LayoutProportions";
import { I18nProvider } from "../ui/i18n";
import { composeLayoutSVG } from "./layoutExport";

let root: Root;
let canvas: HTMLElement;
let restoreRect: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

function fixture() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const gate = (name: string, from: number, to: number) => ({ ...newGate(name, "rectangle", "FSC-A", "SSC-A", [[from, 0], [to, 1000]]), space: "raw" as const });
  const gates = [gate("Small", 0, 25), gate("Large", 25, 1000)];
  const pops = gates.map((g) => newPopulation(g.name, [newGateRef(g.gate_id)], rootPop.population_id));
  rootPop.children = pops.map((p) => p.population_id);
  Object.assign(state, {
    gates: Object.fromEntries(gates.map((g) => [g.gate_id, g])),
    gate_order: gates.map((g) => g.gate_id),
    populations: Object.fromEntries([rootPop, ...pops].map((p) => [p.population_id, p])),
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const file = (id: string, fsc: number[]) => {
    const fcs: FcsFile = {
      version: "FCS3.1", nEvents: fsc.length, instrument: "flow", keywords: {}, spillover: null,
      channels: [
        { index: 0, name: "SSC-A", marker: null, bits: 32, range: 262144 },
        { index: 1, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      ],
      columns: [Float32Array.from(fsc.map(() => 100)), Float32Array.from(fsc)],
    };
    return { id, name: `${id}.fcs`, fileName: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
  };
  const settings: ProportionsSettings = {
    ...BASE_PROPORTIONS_SETTINGS,
    valueKind: "cells",
    plotType: "violin",
    channel: "FSC-A",
    files: ["D1", "D2"],
    hierarchy: state.active_hierarchy_id,
    parent: rootPop.population_id,
    selectedPops: pops.map((p) => p.population_id),
    groupSel: "condition",
    xAxis: "groups",
  };
  return { state: state as CoreState, samples: [file("D1", [10, 20, 30, 40, 50]), file("D2", [15, 18, 35, 45])], settings };
}

const METADATA = { D1: { condition: "control" }, D2: { condition: "treated" } };

describe("Layout export of a Plotting legend block", () => {
  it("writes the legend the block shows on the page", () => {
    const fx = fixture();
    const recipe: LayoutProportionsRecipe = { kind: "proportions", settings: fx.settings, panel: { legend: true }, textSize: "sheet" };
    const item = document.createElement("article");
    item.className = "gl-layout-item";
    item.dataset.title = "Legend";
    const body = document.createElement("div");
    item.appendChild(body);
    canvas.appendChild(item);
    root = createRoot(body);
    act(() =>
      root.render(
        <I18nProvider>
          <LayoutProportionsSurface recipe={recipe} samples={fx.samples as never} state={fx.state} metadataById={METADATA} divisionProfiles={{}} width={300} height={120} containerId="legend-block" globalScales={{ "FSC-A": [0, 100] }} />
        </I18nProvider>,
      ),
    );
    // On the page: the legend, naming both groups (control, treated), and no panel.
    const legend = item.querySelector<HTMLElement>(".gl-prop-legend");
    expect(legend).not.toBeNull();
    expect(legend!.hidden).toBe(false);
    const shownLabels = [...item.querySelectorAll(".gl-prop-legend-label")].map((el) => el.textContent);
    expect(shownLabels).toEqual(["control", "treated"]);

    const { root: svg } = composeLayoutSVG(canvas, createLayoutSheet("Sheet 1"), { dpi: 300, zoom: 1 });
    const written = [...svg.querySelectorAll("text")].map((t) => t.textContent?.trim() ?? "");
    // The legend's labels are in the exported page, as on screen.
    expect(written).toEqual(expect.arrayContaining(["control", "treated"]));
  });
});
