// @vitest-environment jsdom
// A proportion chart of categories from a source other than the tree: a Layout block takes the
// model, colours, value title and stack order its provider gives; says so when nothing provides
// the source; and draws again when the provider says what it holds has changed. A provider made
// here gives each file's events split at a threshold of FSC into two categories. Synthetic files
// D1 and D2; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, type CoreState } from "../store";
import { BASE_PROPORTIONS_SETTINGS, type ProportionsSettings } from "../engine/proportionsSettings";
import type { ProportionsModel } from "../engine/proportionsModel";
import { LayoutProportionsSurface } from "./LayoutProportions";
import { categorySourceChart, categorySourcesChanged, registerCategorySource } from "./chart/categorySources";
import { I18nProvider } from "./i18n";

let root: Root;
let host: HTMLDivElement;
let unregister: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  unregister?.();
  unregister = null;
  vi.unstubAllGlobals();
});

function fixture() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  Object.assign(state, { populations: { [rootPop.population_id]: rootPop }, root_population_id: rootPop.population_id, active_population_id: rootPop.population_id });
  const file = (id: string, fsc: number[]) => {
    const fcs: FcsFile = {
      version: "FCS3.1", nEvents: fsc.length, instrument: "flow", keywords: {}, spillover: null,
      channels: [{ index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 }],
      columns: [Float32Array.from(fsc)],
    };
    return { id, name: `${id}.fcs`, fileName: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
  };
  const settings: ProportionsSettings = {
    ...BASE_PROPORTIONS_SETTINGS,
    valueKind: "proportion",
    plotType: "stacked",
    files: ["D1", "D2"],
    groupSel: "condition",
    averagePerUnit: false,
    categorySource: { kind: "threshold", id: "t1", level: "25", grouping: "none", order: "number" },
  };
  return { state: state as CoreState, samples: [file("D1", [10, 20, 30, 40, 50]), file("D2", [15, 18, 35, 45])], settings };
}

const METADATA = { D1: { condition: "control" }, D2: { condition: "treated" } };

// Each file's events below the threshold the source's level names, and from it.
function thresholdProvider(threshold: { at: number }, held: { ids: string[] }) {
  return {
    chart: (source: { id: string; level: string }, settings: ProportionsSettings, files: readonly { id: string; sample: Sample }[], metadata: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>) => {
      if (!held.ids.includes(source.id)) return null;
      const at = threshold.at;
      const model: ProportionsModel = {
        catLevels: [`below ${at}`, `from ${at}`],
        hasFacet: false,
        excluded: [],
        perSample: files.filter((entry) => settings.files.includes(entry.id)).map((entry) => {
          const fsc = entry.sample.fcs.columns[0];
          const below = fsc.filter((v) => v < at).length;
          return { unit: entry.id, group: metadata[entry.id]?.condition ?? "NA", facet: null, catCounts: [below, fsc.length - below] };
        }),
      };
      return { model, colours: ["#111111", "#222222"], valueTitle: `% of events (threshold ${at})`, stackFirstOnTop: true };
    },
  };
}

function draw(fx: ReturnType<typeof fixture>, settings: ProportionsSettings = fx.settings) {
  act(() =>
    root.render(
      <I18nProvider>
        <LayoutProportionsSurface
          recipe={{ kind: "proportions", settings }}
          samples={fx.samples as never}
          state={fx.state}
          metadataById={METADATA}
          divisionProfiles={{}}
          width={600}
          height={400}
          containerId="block"
        />
      </I18nProvider>,
    ),
  );
}

const segments = () => [...host.querySelectorAll("svg.gl-prop-panel rect.gl-prop-mark")].map((rect) => [rect.getAttribute("fill"), rect.querySelector("title")!.textContent]);

describe("A Layout block of categories from a source", () => {
  it("draws the provider's categories, colours, title and stack order", () => {
    const fx = fixture();
    unregister = registerCategorySource("threshold", thresholdProvider({ at: 25 }, { ids: ["t1"] }));
    draw(fx);
    // D1 holds 2 of 5 below 25, D2 2 of 4; the first category at the top, so drawn last.
    expect(segments()).toEqual([
      ["#222222", "from 25: 60.0% (5 events)"],
      ["#111111", "below 25: 40.0% (5 events)"],
      ["#222222", "from 25: 50.0% (4 events)"],
      ["#111111", "below 25: 50.0% (4 events)"],
    ]);
    expect([...host.querySelectorAll("svg.gl-prop-panel text")].some((text) => text.textContent === "% of events (threshold 25)")).toBe(true);
    expect([...host.querySelectorAll(".gl-prop-legend-item")].map((item) => item.textContent)).toEqual(["below 25", "from 25"]);
  });

  it("says so when nothing provides the source, or its provider no longer holds it", () => {
    const fx = fixture();
    draw(fx);
    expect(host.textContent).toContain("The chart's categories are not in this workspace.");
    const held = { ids: ["t1"] };
    unregister = registerCategorySource("threshold", thresholdProvider({ at: 25 }, held));
    draw(fx);
    expect(segments()).toHaveLength(4);
    held.ids = [];
    act(() => categorySourcesChanged());
    expect(host.textContent).toContain("The chart's categories are not in this workspace.");
  });

  it("draws again when the provider says what it holds has changed", () => {
    const fx = fixture();
    const threshold = { at: 25 };
    unregister = registerCategorySource("threshold", thresholdProvider(threshold, { ids: ["t1"] }));
    draw(fx);
    threshold.at = 40;
    act(() => categorySourcesChanged());
    expect(segments()[1]).toEqual(["#111111", "below 40: 60.0% (5 events)"]);
  });

  it("takes no source for a chart that names none, and none for a per-cell chart", () => {
    const fx = fixture();
    expect(categorySourceChart({ ...fx.settings, categorySource: null }, [], METADATA)).toBeUndefined();
    expect(categorySourceChart({ ...fx.settings, valueKind: "cells" }, [], METADATA)).toBeUndefined();
    expect(categorySourceChart(fx.settings, [], METADATA)).toBeNull();
  });
});
