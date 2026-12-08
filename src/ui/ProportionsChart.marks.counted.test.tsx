// @vitest-environment jsdom
// A proportion chart's marks by metadata columns on a population counted through a drawn gate:
// each donor's points in the shape of its value of a column, with the key; a dashed line between
// adjacent groups of two blocks; each stacked bar's events written above it, in red below a floor;
// and each group's composition as a ring. Synthetic donors D1 to D4 at d0, d7 and d28, and
// controls C1 and C2; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newGateRef, newPopulation, newRootPopulation, type Population } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { buildProportionsModel, defaultProportionsSettings, type ProportionsSampleRef } from "../engine/proportionsModel";
import type { ProportionsSettings } from "../engine/proportionsSettings";
import { ProportionsChart } from "./ProportionsChart";
import { plottingColumnBy } from "./plottingColours";
import type { UnitShapes } from "./chart/pointShapes";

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
  D2: { d0: 6, d7: 5, d28: 10 },
  D3: { d0: 2, d7: 7, d28: 14 },
  D4: { d0: 5, d7: 11, d28: 16 },
};
const CONTROLS: Record<string, number> = { C1: 10, C2: 13 };
const SEX: Record<string, string> = { D1: "F", D2: "M", D3: "F", D4: "M", C1: "F", C2: "M" };
const FILES = [
  ...Object.entries(CONTROLS).map(([id, inside]) => file(id, inside)),
  ...Object.keys(RECIPIENTS).flatMap((donor) => ["d0", "d7", "d28"].map((day) => file(`${donor}-${day}`, RECIPIENTS[donor][day]))),
];
const METADATA: Record<string, Record<string, string>> = {
  ...Object.fromEntries(Object.keys(CONTROLS).map((id) => [id, { person: id, visit: "control", arm: "control", sex: SEX[id] }])),
  ...Object.fromEntries(Object.keys(RECIPIENTS).flatMap((donor) => ["d0", "d7", "d28"].map((day) => [`${donor}-${day}`, { person: donor, visit: day, arm: "transfer", sex: SEX[donor] }]))),
};

function fixture(plotType: ProportionsSettings["plotType"]) {
  const fx = tree();
  const settings: ProportionsSettings = {
    ...defaultProportionsSettings(FILES, fx.state, []),
    selectedPops: [fx.a],
    groupSel: "visit",
    unitSel: "person",
    plotType,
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

function draw(
  { settings, model }: ReturnType<typeof fixture>,
  extra: { unitShapes?: UnitShapes; groupBlocks?: ReadonlyMap<string, string>; barCounts?: boolean; countFloor?: number },
) {
  act(() =>
    root.render(
      <ProportionsChart
        plotType={settings.plotType === "stacked" || settings.plotType === "donut" ? settings.plotType : "dots"}
        comparisons={settings}
        unitSel={settings.unitSel}
        model={model}
        catColors={["#2f80ed", "#cccccc"]}
        palette="paired"
        groupLevels={DAYS}
        averagePerUnit={settings.plotType !== "stacked" && settings.plotType !== "donut"}
        populations={{}}
        fonts={{ tick: 9, axis: 10, legend: 11 }}
        appearance={{ height: 200, showGrid: true, showPoints: true, paired: false, showLegend: true, pointRadius: 2 }}
        summaryMark="median"
        {...extra}
      />,
    ),
  );
}

const panel = () => host.querySelector("svg.gl-prop-panel")!;
const ownText = (element: Element) => [...element.childNodes].filter((node) => node.nodeName !== "title").map((node) => node.textContent).join("");

describe("A proportion chart's marks by metadata columns, on a drawn gate", () => {
  it("draws each donor's points in the shape of its sex in every visit, with a key to the shapes", () => {
    const fx = fixture("dots");
    const { byKey, levels } = plottingColumnBy(fx.settings, "unit", "sex", FILES, METADATA);
    expect(levels).toEqual(["F", "M"]);
    expect(Object.fromEntries(byKey)).toEqual(SEX);
    draw(fx, { unitShapes: { title: "sex", levels, byUnit: byKey } });
    const points = [...panel().querySelectorAll(".gl-prop-point")];
    expect(points).toHaveLength(14);
    const shapeOf = (unit: string) => [...new Set(points.filter((point) => point.querySelector("title")!.textContent!.startsWith(`${unit}:`)).map((point) => point.getAttribute("data-shape") ?? point.tagName))];
    expect(shapeOf("D1")).toEqual(["circle"]);
    expect(shapeOf("D2")).toEqual(["triangle"]);
    expect(shapeOf("C2")).toEqual(["triangle"]);
    const key = host.querySelector("svg.gl-prop-shape-key")!;
    expect([...key.querySelectorAll(":scope > text, .gl-prop-shape-key-item text")].map((text) => text.textContent)).toEqual(["sex", "F", "M"]);
    expect(key.querySelectorAll(".gl-prop-shape-key-item")[0].querySelector("circle")).not.toBeNull();
    expect(key.querySelectorAll(".gl-prop-shape-key-item")[1].querySelector("path")!.getAttribute("data-shape")).toBe("triangle");
  });

  it("calls a unit whose files disagree mixed", () => {
    const fx = fixture("dots");
    const metadata = { ...METADATA, "D3-d28": { ...METADATA["D3-d28"], sex: "M" } };
    expect(plottingColumnBy(fx.settings, "unit", "sex", FILES, metadata).byKey.get("D3")).toBe("mixed");
  });

  it("draws one dashed line, between the controls and the first visit of the transfer arm", () => {
    const fx = fixture("dots");
    const blocks = plottingColumnBy(fx.settings, "group", "arm", FILES, METADATA).byKey;
    expect(Object.fromEntries(blocks)).toEqual({ control: "control", d0: "transfer", d7: "transfer", d28: "transfer" });
    draw(fx, { groupBlocks: blocks });
    const lines = [...panel().querySelectorAll("line.gl-prop-block-sep")];
    expect(lines).toHaveLength(1);
    const ticks = [...panel().querySelectorAll("text")].filter((text) => DAYS.includes(ownText(text)));
    const x = (label: string) => Number(ticks.find((text) => ownText(text) === label)!.getAttribute("x"));
    expect(Number(lines[0].getAttribute("x1"))).toBeCloseTo((x("control") + x("d0")) / 2, 6);
    expect(lines[0].getAttribute("stroke-dasharray")).toBe("4 3");
  });

  it("writes each stacked bar's events above it, in red below the floor", () => {
    const fx = fixture("stacked");
    // Every event of a group's files: twenty a file, two control files and four at each visit.
    expect(Object.values(fx.counted).every((count) => count <= 20)).toBe(true);
    draw(fx, { barCounts: true, countFloor: 50 });
    const counts = [...panel().querySelectorAll(".gl-prop-bar-counts text")];
    expect(counts.map(ownText)).toEqual(["40", "80", "80", "80"]);
    expect(counts.map((text) => text.getAttribute("fill"))).toEqual(["#dc2626", "#334155", "#334155", "#334155"]);
    expect(counts[0].querySelector("title")!.textContent).toBe("control: 40 events in the populations shown, over 2 files, below the floor of 50");
    draw(fx, {});
    expect(panel().querySelector(".gl-prop-bar-counts")).toBeNull();
  });

  it("draws each visit's pooled composition as a ring, clockwise from the top, with no value axis", () => {
    const fx = fixture("donut");
    draw(fx, { barCounts: true });
    const rings = [...panel().querySelectorAll("path.gl-prop-donut")];
    // Two categories, A and the rest of the events, at each of the four groups.
    expect(rings).toHaveLength(8);
    const inA = (group: string) => FILES.filter((entry) => METADATA[entry.id].visit === group).reduce((total, entry) => total + fx.counted[entry.id], 0);
    const events = (group: string) => FILES.filter((entry) => METADATA[entry.id].visit === group).length * 20;
    expect(inA("d0")).toBe(17);
    const titles = rings.map((ring) => ring.querySelector("title")!.textContent);
    expect(titles).toContain(`A: ${((inA("d0") / events("d0")) * 100).toFixed(1)}% (80 events)`);
    // A's sector at d0 starts at the top of the ring and ends a share of the turn clockwise.
    const ringA = rings[titles.indexOf(`A: ${((inA("d0") / events("d0")) * 100).toFixed(1)}% (80 events)`)];
    const numbers = ringA.getAttribute("d")!.match(/-?\d+(\.\d+)?/g)!.map(Number);
    const [x0, y0, outer] = numbers;
    const [x1, y1] = numbers.slice(7, 9);
    const cx = x0;
    const cy = y0 + outer;
    const angle = Math.atan2(y1 - cy, x1 - cx) + Math.PI / 2;
    expect(angle).toBeCloseTo((inA("d0") / events("d0")) * 2 * Math.PI, 2);
    // No value axis, its ticks or its title; the groups under the rings and the counts above them.
    expect([...panel().querySelectorAll("text")].map(ownText).some((text) => /%/.test(text))).toBe(false);
    expect([...panel().querySelectorAll(".gl-prop-bar-counts text")].map(ownText)).toEqual(["40", "80", "80", "80"]);
    expect([...host.querySelectorAll(".gl-prop-legend-item")].map((item) => item.textContent)).toEqual(["A", "ungated"]);
    // The plot no taller than a ring's slot is wide, each count just above its ring.
    const plotHeight = Number(panel().getAttribute("height"));
    expect(plotHeight).toBeLessThan(200);
    const top = cy - outer;
    const count = [...panel().querySelectorAll(".gl-prop-bar-counts text")][1];
    expect(top - Number(count.getAttribute("y"))).toBeCloseTo(5, 1);
  });
});
