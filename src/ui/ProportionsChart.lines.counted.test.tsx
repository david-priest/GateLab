// @vitest-environment jsdom
// The line chart on a population counted through a drawn gate: each donor's line through its share
// at each time point as the gate list counts it, a reference group drawn as grey open points and
// left out of the tests, the test paired by donor, the summary mark, and the Layout legend's
// sentence. Synthetic donors D1 to D4 at d0, d7 and d28, and controls C1 and C2; nothing here is a
// real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation, type Population } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { buildProportionsModel, defaultProportionsSettings, type ProportionsSampleRef } from "../engine/proportionsModel";
import { formatP } from "../engine/layoutChart";
import { wilcoxonSignedRank } from "../engine/rankTests";
import type { ProportionsSettings } from "../engine/proportionsSettings";
import { ProportionsChart } from "./ProportionsChart";
import { comparisonDescription } from "./chart/chartComparisons";

// Gate A holds FSC below 55, in raw units.
function tree() {
  const state = initialCoreState();
  const root = newRootPopulation();
  const gate = newGate("A", "rectangle", "FSC-A", "SSC-A", [[0, 0], [55, 1000]]);
  const a = newPopulation("A", [newGateRef(gate.gate_id)], root.population_id);
  root.children = [a.population_id];
  const populations: Record<string, Population> = { [root.population_id]: root, [a.population_id]: a };
  Object.assign(state, { gates: { [gate.gate_id]: gate }, gate_order: [gate.gate_id], populations, root_population_id: root.population_id, active_population_id: root.population_id });
  return { state: state as CoreState, a: a.population_id };
}

// Twenty events a file, `inside` of them in A (FSC 10 to 48) and the rest outside it.
function file(id: string, inside: number): ProportionsSampleRef {
  const fsc = Array.from({ length: 20 }, (_, i) => (i < inside ? 10 + 2 * i : 60 + 2 * (i - inside)));
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: fsc.length,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from(fsc), Float32Array.from(fsc.map(() => 10))],
  };
  return { id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
}

const DAYS = ["control", "d0", "d7", "d28"];
const RECIPIENTS: Record<string, Record<string, number>> = {
  D1: { d0: 4, d7: 8, d28: 12 },
  D2: { d0: 6, d7: 9, d28: 10 },
  D3: { d0: 2, d7: 7, d28: 14 },
  D4: { d0: 5, d7: 11, d28: 16 },
};
const CONTROLS: Record<string, number> = { C1: 10, C2: 13 };
const FILES = [
  ...Object.entries(CONTROLS).map(([id, inside]) => file(id, inside)),
  ...Object.keys(RECIPIENTS).flatMap((donor) => ["d0", "d7", "d28"].map((day) => file(`${donor}-${day}`, RECIPIENTS[donor][day]))),
];
const METADATA: Record<string, Record<string, string>> = {
  ...Object.fromEntries(Object.keys(CONTROLS).map((id) => [id, { person: id, visit: "control" }])),
  ...Object.fromEntries(Object.keys(RECIPIENTS).flatMap((donor) => ["d0", "d7", "d28"].map((day) => [`${donor}-${day}`, { person: donor, visit: day }]))),
};

function fixture() {
  const fx = tree();
  const settings: ProportionsSettings = {
    ...defaultProportionsSettings(FILES, fx.state, []),
    selectedPops: [fx.a],
    groupSel: "visit",
    unitSel: "person",
    plotType: "lines",
    test: true,
    referenceGroups: ["control"],
  };
  const model = buildProportionsModel(settings, FILES, fx.state, METADATA, {});
  const counted = Object.fromEntries(FILES.map((entry) => [entry.id, recompute(entry.sample, fx.state).populations[fx.a].event_count ?? 0]));
  return { settings, model, counted };
}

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

function draw(model: ReturnType<typeof fixture>["model"], settings: ProportionsSettings) {
  act(() =>
    root.render(
      <ProportionsChart
        plotType={settings.plotType === "dots" ? "dots" : "lines"}
        test={settings.test}
        comparisons={settings}
        unitSel={settings.unitSel}
        model={model}
        catColors={["#2f80ed"]}
        palette="paired"
        groupLevels={DAYS}
        averagePerUnit
        populations={{}}
        fonts={{ tick: 9, axis: 10, legend: 11 }}
        appearance={{ height: 200, showGrid: true, showPoints: true, paired: false, showLegend: true, pointRadius: 2 }}
        referenceGroups={settings.referenceGroups}
        summaryMark={settings.summaryMark}
        unitTitle="person"
      />,
    ),
  );
}

const panel = () => host.querySelector("svg.gl-prop-panel")!;

describe("A line chart on a drawn gate", () => {
  it("joins each recipient's counted shares across the visits and draws the controls as grey points beside them", () => {
    const { settings, model, counted } = fixture();
    expect(counted["D3-d28"]).toBe(14);
    draw(model, settings);
    const lines = [...panel().querySelectorAll("polyline.gl-prop-unit-line")];
    expect(lines.map((line) => line.querySelector("title")!.textContent)).toEqual(["D1", "D2", "D3", "D4"]);
    // Each line has a point at d0, d7 and d28, in that order along x, highest where the count is.
    const yOf = (unit: string) => lines.find((line) => line.querySelector("title")!.textContent === unit)!.getAttribute("points")!.split(" ").map((xy) => Number(xy.split(",")[1]));
    const xOf = (unit: string) => lines.find((line) => line.querySelector("title")!.textContent === unit)!.getAttribute("points")!.split(" ").map((xy) => Number(xy.split(",")[0]));
    for (const unit of Object.keys(RECIPIENTS)) {
      expect(xOf(unit)).toHaveLength(3);
      expect(xOf(unit)[0]).toBeLessThan(xOf(unit)[1]);
      expect(xOf(unit)[1]).toBeLessThan(xOf(unit)[2]);
    }
    // A share twice another is twice as far above the floor: D3 at d28 holds 14 of 20, at d0 2 of 20.
    const floor = Number(panel().querySelectorAll("line")[0].getAttribute("y1"));
    const [d0, , d28] = yOf("D3");
    expect((floor - d28) / (floor - d0)).toBeCloseTo(14 / 2, 6);
    const titles = [...panel().querySelectorAll("circle.gl-prop-point")].map((point) => point.querySelector("title")!.textContent);
    expect(titles).toContain("D3 · d28: 70.0%");
    const references = [...panel().querySelectorAll("circle.gl-prop-reference")];
    expect(references.map((point) => point.querySelector("title")!.textContent)).toEqual(["C1 · control: 50.0%", "C2 · control: 65.0%"]);
    expect(references.every((point) => point.getAttribute("fill") === "none")).toBe(true);
    // The legend is the recipients, titled by what the unit is.
    expect(host.querySelector(".gl-prop-legend-title")!.textContent).toBe("person");
    expect([...host.querySelectorAll(".gl-prop-legend-item")].map((item) => item.textContent)).toEqual(["D1", "D2", "D3", "D4"]);
  });

  it("tests the visits paired by recipient and leaves the controls out", () => {
    const { settings, model, counted } = fixture();
    draw(model, { ...settings, comparisons: "pairwise" });
    const share = (donor: string, day: string) => counted[`${donor}-${day}`] / 20;
    const expected = wilcoxonSignedRank(Object.keys(RECIPIENTS).map((d) => share(d, "d0")), Object.keys(RECIPIENTS).map((d) => share(d, "d28")))!;
    const bracket = [...panel().querySelectorAll(".gl-prop-bracket")].find((g) => g.querySelector("title")!.textContent!.startsWith("Wilcoxon signed-rank, d0 against d28"))!;
    expect(bracket.querySelector("title")!.textContent).toContain(`${formatP(expected.p)}`);
    expect([...panel().querySelectorAll(".gl-prop-bracket title")].some((title) => title.textContent!.includes("control"))).toBe(false);
    expect(comparisonDescription({ ...settings, comparisons: "pairwise" }, 4)).toBe(
      "Wilcoxon signed-rank test of each pair of groups on the persons' shares of the parent, each person paired with itself across the groups, Holm-adjusted over 3 pairs; no overall test is made for paired groups; the reference group is not tested",
    );
  });

  it("draws the median or the mean at each visit when asked, and none by default", () => {
    const { settings, model } = fixture();
    draw(model, settings);
    expect(panel().querySelectorAll(".gl-prop-summary")).toHaveLength(0);
    draw(model, { ...settings, summaryMark: "median" });
    const medians = [...panel().querySelectorAll("line.gl-prop-summary")].map((line) => line.querySelector("title")!.textContent);
    expect(medians).toEqual(["A · control: median 57.5%, n = 2", "A · d0: median 22.5%, n = 4", "A · d7: median 42.5%, n = 4", "A · d28: median 65.0%, n = 4"]);
    draw(model, { ...settings, summaryMark: "mean" });
    expect(panel().querySelectorAll("g.gl-prop-summary")).toHaveLength(4);
  });

  it("draws points with the median and no error bar when a points chart asks for it", () => {
    const { settings, model } = fixture();
    draw(model, { ...settings, plotType: "dots", summaryMark: "median", referenceGroups: undefined });
    expect(panel().querySelectorAll("line.gl-prop-summary")).toHaveLength(4);
    expect(panel().querySelectorAll("polyline")).toHaveLength(0);
  });
});
