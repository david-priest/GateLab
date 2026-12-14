// @vitest-environment jsdom
// A legend highlight is a way of looking at the chart, not part of it: a line chart exported while
// one donor is pinned in the legend has every line and every point at full opacity, while the chart
// on screen keeps the other donors faded. Synthetic donors A and B at day0 and day7; nothing here is
// a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "./i18n";
import { composeProportionsChartSvg, ProportionsChart } from "./ProportionsChart";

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

const row = (unit: string, group: string, cd4: number) => ({ unit, group, facet: null, catCounts: [cd4, 10 - cd4] });
const faded = (scope: ParentNode, selector: string) =>
  [...scope.querySelectorAll(selector)].filter((p) => p.getAttribute("opacity") !== null && Number(p.getAttribute("opacity")) < 1).map((p) => p.querySelector("title")?.textContent);

describe("An exported line chart carries no legend highlight", () => {
  it("exports every line and point at full opacity after donor A is pinned", () => {
    act(() =>
      root.render(
        <I18nProvider>
          <ProportionsChart
            plotType="lines"
            model={{ catLevels: ["CD4_positive", "ungated"], hasFacet: false, perSample: [row("A", "day0", 4), row("A", "day7", 6), row("B", "day0", 3), row("B", "day7", 7)] }}
            catColors={["#1f77b4", "#cccccc"]}
            palette="paired"
            averagePerUnit={false}
            populations={{}}
            fonts={{ tick: 9, axis: 10, legend: 11 }}
            unitSel="donor"
            containerId="lines-chart"
          />
        </I18nProvider>,
      ),
    );
    const entryA = [...host.querySelectorAll<HTMLButtonElement>(".gl-prop-legend-item")].find((b) => b.textContent?.trim() === "A")!;
    act(() => entryA.click());
    // On screen, in each population's panel, B's two points and its line are faded.
    expect(host.querySelectorAll(".gl-prop-point")).toHaveLength(8);
    expect(faded(host, ".gl-prop-point").sort()).toEqual(["B · day0: 30.0%", "B · day0: 70.0%", "B · day7: 30.0%", "B · day7: 70.0%"]);
    expect(faded(host, "polyline.gl-prop-unit-line")).toEqual(["B", "B"]);
    const composed = composeProportionsChartSvg("lines-chart")!;
    expect(composed.root.querySelectorAll(".gl-prop-point")).toHaveLength(8);
    expect(faded(composed.root, ".gl-prop-point")).toEqual([]);
    expect(faded(composed.root, "polyline.gl-prop-unit-line")).toEqual([]);
  });
});
