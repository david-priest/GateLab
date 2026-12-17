// @vitest-environment jsdom
// STRAT-5: a population made by two gates on different channel pairs is drawn on two panels of the
// multi-population Strategy grid, and each panel labels it with that panel's gate's share of the
// parent (GateLabR's per-panel convention), not the population's. The share is kept; the label
// says it is the gate's ("50.0% in this gate") on both panels, on screen and in the exported SVG.
// A population made by two gates on one panel is marked the same way on both its labels there, with
// a tooltip of its own. A population of one gate keeps its label as it was.
//
// Synthetic flow file D1, four events:
//   event:  0    1    2    3
//   FSC-A:  10   20   30   40
//   SSC-A:  10   20   30   40
//   CD4:    100  100  900  900
//   CD3:    900  100  900  100
// Under All Events (4 events):
//   CD4_positive = Scatter_gate (FSC-A 0..25, SSC-A 0..25: events 0, 1 = 50%)
//                AND CD3_gate (CD4 0..1000, CD3 500..1000: events 0, 2 = 50%)
//                = event 0 alone, 1 of 4 = 25%: neither panel's 50% is its share.
//   CD4_negative = Low_gate (CD4 0..500, CD3 0..500: event 1 = 25%), one gate, drawn on the
//                CD4/CD3 panel beside CD3_gate.
// The same-panel case (sameDrawn), under All Events:
//   CD4_positive = CD3_gate (CD4 0..1000, CD3 500..1000: events 0, 2 = 50%)
//                AND CD4_low_gate (CD4 0..500, CD3 0..1000: events 0, 1 = 50%), both on CD4/CD3
//                = event 0 alone, 1 of 4 = 25%: neither label's 50% is its share.
//   CD4_negative = Low_gate as above, one gate on the same panel (25%).
import { beforeEach, describe, expect, it } from "vitest";
import type { FcsFile } from "../engine/fcs";
import { newGate, newPopulation, newRootPopulation, type PopulationMap } from "../engine/models";
import { applyGatingStrategy } from "../engine/populations";
import { buildMultiStrategyPayload, computeMultiPopStrategy, tidyLayout } from "../engine/multiStrategy";
import { Sample } from "../engine/sample";
import { loadMiniPlots } from "../plots/loadPlots";
import { composeGridSVG } from "../plots/gridExport";
import { markPerPanelShares, PER_PANEL_SHARE_SCOPE, perPanelShareHint, samePanelShareHint, type ScopedStrategyGate } from "./strategyShareScope";

const fcs = (): FcsFile => ({
  version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: { $FIL: "D1.fcs" }, spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    { index: 2, name: "CD4", marker: null, bits: 32, range: 262144 },
    { index: 3, name: "CD3", marker: null, bits: 32, range: 262144 },
  ],
  columns: [
    Float32Array.from([10, 20, 30, 40]),
    Float32Array.from([10, 20, 30, 40]),
    Float32Array.from([100, 100, 900, 900]),
    Float32Array.from([900, 100, 900, 100]),
  ],
});

function drawn() {
  const root = newRootPopulation();
  const scatter = newGate("Scatter_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [25, 25]]);
  const cd3 = newGate("CD3_gate", "rectangle", "CD4", "CD3", [[0, 500], [1000, 1000]]);
  const low = newGate("Low_gate", "rectangle", "CD4", "CD3", [[0, 0], [500, 500]]);
  const positive = newPopulation("CD4_positive", [
    { gate_id: scatter.gate_id, include: true },
    { gate_id: cd3.gate_id, include: true },
  ], root.population_id);
  const negative = newPopulation("CD4_negative", [{ gate_id: low.gate_id, include: true }], root.population_id);
  root.children.push(positive.population_id, negative.population_id);
  const populations: PopulationMap = { [root.population_id]: root, [positive.population_id]: positive, [negative.population_id]: negative };
  const gates = Object.fromEntries([scatter, cd3, low].map((gate) => [gate.gate_id, gate]));
  const sample = new Sample(fcs());
  const { masks } = applyGatingStrategy(gates, structuredClone(populations), root.population_id, sample.gateAssayData());
  const nodes = computeMultiPopStrategy(sample, gates, populations, root.population_id, masks, [positive.population_id, negative.population_id], { maxEvents: 0, globalScales: {} });
  return { root, positive, negative, gates: { scatter, cd3, low }, populations, masks, nodes };
}

/** CD4_positive made by two gates on the CD4/CD3 panel, beside the one-gate CD4_negative. */
function sameDrawn(logic: "and" | "or" = "and") {
  const root = newRootPopulation();
  const cd3 = newGate("CD3_gate", "rectangle", "CD4", "CD3", [[0, 500], [1000, 1000]]);
  const cd4Low = newGate("CD4_low_gate", "rectangle", "CD4", "CD3", [[0, 0], [500, 1000]]);
  const low = newGate("Low_gate", "rectangle", "CD4", "CD3", [[0, 0], [500, 500]]);
  const positive = newPopulation("CD4_positive", [
    { gate_id: cd3.gate_id, include: true },
    { gate_id: cd4Low.gate_id, include: true },
  ], root.population_id);
  positive.gate_logic = logic;
  const negative = newPopulation("CD4_negative", [{ gate_id: low.gate_id, include: true }], root.population_id);
  root.children.push(positive.population_id, negative.population_id);
  const populations: PopulationMap = { [root.population_id]: root, [positive.population_id]: positive, [negative.population_id]: negative };
  const gates = Object.fromEntries([cd3, cd4Low, low].map((gate) => [gate.gate_id, gate]));
  const sample = new Sample(fcs());
  const { masks } = applyGatingStrategy(gates, structuredClone(populations), root.population_id, sample.gateAssayData());
  const nodes = computeMultiPopStrategy(sample, gates, populations, root.population_id, masks, [positive.population_id, negative.population_id], { maxEvents: 0, globalScales: {} });
  return { root, positive, negative, gates: { cd3, cd4Low, low }, populations, masks, nodes };
}

/** Each gate's label on the panel of the given channels: [name, share, scope, hint]. */
function labels(nodes: ReturnType<typeof markPerPanelShares>, xChannel: string) {
  const node = nodes.find((candidate) => candidate.x_channel === xChannel)!;
  return (node.gates as ScopedStrategyGate[]).map((gate) => [gate.name, gate.percent_of_parent, gate.percent_scope, gate.percent_scope_hint]);
}

describe("STRAT-5: the share on a panel of a population drawn on two panels", () => {
  it("is marked as the panel's gate's on both panels, and a one-gate population's label is not", () => {
    const g = drawn();
    // The engine: CD4_positive is event 0 alone (25% of All Events), CD4_negative event 1 (25%).
    expect(Array.from(g.masks[g.positive.population_id])).toEqual([1, 0, 0, 0]);
    expect(Array.from(g.masks[g.negative.population_id])).toEqual([0, 1, 0, 0]);
    const marked = markPerPanelShares(g.nodes, g.populations);
    const hint = perPanelShareHint("All Events", "CD4_positive", 2);
    expect(PER_PANEL_SHARE_SCOPE).toBe("in this gate");
    // Each panel's own gate share is kept: 2 of 4 events on each, not the population's 1 of 4.
    expect(labels(marked, "FSC-A")).toEqual([["CD4_positive", 50, "in this gate", hint]]);
    expect(labels(marked, "CD4").sort()).toEqual([
      ["CD4_negative", 25, undefined, undefined],
      ["CD4_positive", 50, "in this gate", hint],
    ]);
    // Nothing else moves: the unmarked nodes' gates, counts and shares are as computed.
    expect(marked.map((node) => node.gates.map((gate) => gate.percent_of_parent))).toEqual(g.nodes.map((node) => node.gates.map((gate) => gate.percent_of_parent)));
    expect(marked.map((node) => node.n_events)).toEqual([4, 4]);
    expect(g.nodes.flatMap((node) => node.gates).some((gate) => "percent_scope" in gate)).toBe(false);
  });

  it("leaves every label alone when each population is made by one gate", () => {
    const g = drawn();
    const populations: PopulationMap = { ...g.populations, [g.positive.population_id]: { ...g.positive, gate_refs: [{ gate_id: g.gates.cd3.gate_id, include: true }] } };
    const onePanel = markPerPanelShares(g.nodes.filter((node) => node.x_channel === "CD4"), populations);
    expect(onePanel.flatMap((node) => node.gates).some((gate) => "percent_scope" in gate)).toBe(false);
  });
});

describe("STRAT-5: the shares on one panel of a population made by two gates on that panel", () => {
  it("are each marked as their gate's, and the one-gate population's label is not", () => {
    const g = sameDrawn();
    // The engine: CD4_positive is event 0 alone (25% of All Events), CD4_negative event 1 (25%).
    expect(Array.from(g.masks[g.positive.population_id])).toEqual([1, 0, 0, 0]);
    expect(Array.from(g.masks[g.negative.population_id])).toEqual([0, 1, 0, 0]);
    expect(g.nodes).toHaveLength(1);
    const marked = markPerPanelShares(g.nodes, g.populations);
    const hint = samePanelShareHint("All Events", "CD4_positive", 2);
    expect(hint).toBe("The share of All Events that passes this gate. CD4_positive is the intersection of the 2 gates on this panel, so this need not be its own share of All Events.");
    // Each gate's own share is kept: 2 of 4 events for each, not the population's 1 of 4.
    expect(labels(marked, "CD4").sort()).toEqual([
      ["CD4_negative", 25, undefined, undefined],
      ["CD4_positive", 50, "in this gate", hint],
      ["CD4_positive", 50, "in this gate", hint],
    ]);
    expect(marked[0].gates.map((gate) => gate.percent_of_parent)).toEqual(g.nodes[0].gates.map((gate) => gate.percent_of_parent));
    expect(marked[0].n_events).toBe(4);
  });

  it("calls an OR population the union of its gates", () => {
    const g = sameDrawn("or");
    // The engine: CD4_positive OR is events 0, 1, 2 (75%); each gate still gives its own 50%.
    expect(Array.from(g.masks[g.positive.population_id])).toEqual([1, 1, 1, 0]);
    const hint = samePanelShareHint("All Events", "CD4_positive", 2, "or");
    expect(hint).toBe("The share of All Events that passes this gate. CD4_positive is the union of the 2 gates on this panel, so this need not be its own share of All Events.");
    const positive = labels(markPerPanelShares(g.nodes, g.populations), "CD4").filter(([name]) => name === "CD4_positive");
    expect(positive).toEqual([["CD4_positive", 50, "in this gate", hint], ["CD4_positive", 50, "in this gate", hint]]);
  });

  it("keeps the two-panel tooltip for a population with gates on two panels", () => {
    expect(perPanelShareHint("All Events", "CD4_positive", 2)).toBe("The share of All Events that passes this panel's gate. CD4_positive is made by gates on 2 panels, so this need not be its own share of All Events.");
  });
});

describe("STRAT-5: the marked label as the Strategy grid draws and exports it", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="strategy-grid-container"></div>';
    // jsdom has no canvas: the points are drawn on one, and the gates and labels are SVG.
    const noop = new Proxy({}, { get: (_target, key) => (key === "measureText" ? () => ({ width: 0 }) : () => undefined), set: () => true });
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => noop });
    Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", { configurable: true, value: () => "data:," });
  });

  const labelLines = (scope: ParentNode, gateId: string) =>
    [...scope.querySelectorAll(`[data-gate-id="${gateId}"]`)].map((label) => [...label.querySelectorAll("text tspan")].map((span) => span.textContent));

  it("says the share is the gate's on both panels and leaves the one-gate label as it was", () => {
    const g = drawn();
    const nodes = tidyLayout(markPerPanelShares(g.nodes, g.populations), g.populations);
    loadMiniPlots().renderMultiStrategyGrid("strategy-grid-container", buildMultiStrategyPayload(nodes, {
      displayMode: "scatter", plotSize: 200, contourThreshold: 5, pointAlpha: 0.6, densityColorPower: 1, pointSize: 1.2,
      kdeBandwidth: 0, pubStyle: false, gateLineWidth: 1.5, fontSizes: { tick: 9, axis_label: 10, gate_label: 9, title: 10 },
    }));
    const container = document.getElementById("strategy-grid-container")!;
    expect(labelLines(container, g.gates.scatter.gate_id)).toEqual([["CD4_positive", "50.0% in this gate"]]);
    expect(labelLines(container, g.gates.cd3.gate_id)).toEqual([["CD4_positive", "50.0% in this gate"]]);
    expect(labelLines(container, g.gates.low.gate_id)).toEqual([["CD4_negative", "25.0%"]]);
    const hint = perPanelShareHint("All Events", "CD4_positive", 2);
    for (const id of [g.gates.scatter.gate_id, g.gates.cd3.gate_id]) {
      const label = container.querySelector<SVGGElement>(`[data-gate-id="${id}"]`)!;
      expect(label.querySelector("title")?.textContent).toBe(hint);
      expect(label.style.pointerEvents).toBe("all");
    }
    expect(container.querySelector(`[data-gate-id="${g.gates.low.gate_id}"] title`)).toBeNull();

    // The SVG (and the PDF and PNG made from it) clone each panel's SVG: the marked labels go with it.
    const composed = composeGridSVG("strategy-grid-container-grid", 300)!;
    expect(composed).not.toBeNull();
    expect(labelLines(composed.root, g.gates.scatter.gate_id)).toEqual([["CD4_positive", "50.0% in this gate"]]);
    expect(labelLines(composed.root, g.gates.cd3.gate_id)).toEqual([["CD4_positive", "50.0% in this gate"]]);
    expect(labelLines(composed.root, g.gates.low.gate_id)).toEqual([["CD4_negative", "25.0%"]]);
  });

  it("says each share is its gate's when two gates of one population share a panel, on screen and in the export", () => {
    const g = sameDrawn();
    const nodes = tidyLayout(markPerPanelShares(g.nodes, g.populations), g.populations);
    loadMiniPlots().renderMultiStrategyGrid("strategy-grid-container", buildMultiStrategyPayload(nodes, {
      displayMode: "scatter", plotSize: 200, contourThreshold: 5, pointAlpha: 0.6, densityColorPower: 1, pointSize: 1.2,
      kdeBandwidth: 0, pubStyle: false, gateLineWidth: 1.5, fontSizes: { tick: 9, axis_label: 10, gate_label: 9, title: 10 },
    }));
    const container = document.getElementById("strategy-grid-container")!;
    const hint = samePanelShareHint("All Events", "CD4_positive", 2);
    for (const id of [g.gates.cd3.gate_id, g.gates.cd4Low.gate_id]) {
      expect(labelLines(container, id)).toEqual([["CD4_positive", "50.0% in this gate"]]);
      const label = container.querySelector<SVGGElement>(`[data-gate-id="${id}"]`)!;
      expect(label.querySelector("title")?.textContent).toBe(hint);
      expect(label.style.pointerEvents).toBe("all");
    }
    expect(labelLines(container, g.gates.low.gate_id)).toEqual([["CD4_negative", "25.0%"]]);
    expect(container.querySelector(`[data-gate-id="${g.gates.low.gate_id}"] title`)).toBeNull();

    const composed = composeGridSVG("strategy-grid-container-grid", 300)!;
    expect(composed).not.toBeNull();
    for (const id of [g.gates.cd3.gate_id, g.gates.cd4Low.gate_id]) {
      expect(labelLines(composed.root, id)).toEqual([["CD4_positive", "50.0% in this gate"]]);
      expect(composed.root.querySelector(`[data-gate-id="${id}"] title`)?.textContent).toBe(hint);
    }
    expect(labelLines(composed.root, g.gates.low.gate_id)).toEqual([["CD4_negative", "25.0%"]]);
  });

  it("puts the mark after the number under the percent and number label formats, and not on a name alone", () => {
    const g = drawn();
    const nodes = tidyLayout(markPerPanelShares(g.nodes, g.populations), g.populations);
    const draw = (gateLabelFormat: string) => {
      loadMiniPlots().renderMultiStrategyGrid("strategy-grid-container", buildMultiStrategyPayload(nodes, {
        displayMode: "scatter", plotSize: 200, contourThreshold: 5, pointAlpha: 0.6, densityColorPower: 1, pointSize: 1.2,
        kdeBandwidth: 0, pubStyle: true, gateLineWidth: 1.5, gateLabelFormat, fontSizes: { tick: 9, axis_label: 10, gate_label: 9, title: 10 },
      }));
      return labelLines(document.getElementById("strategy-grid-container")!, g.gates.cd3.gate_id)[0];
    };
    expect(draw("percent")).toEqual(["50.0% in this gate"]);
    expect(draw("number")).toEqual(["50.0 in this gate"]);
    expect(draw("name")).toEqual(["CD4_positive"]);
  });
});
