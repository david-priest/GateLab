// @vitest-environment jsdom
// A per-cell or statistic chart of several channels, the groups along x, where one group's files
// lack a channel: each group keeps its legend's colour in every channel's panels, and a group only
// a later channel holds is in the legend with a colour of its own. Synthetic files: D1 control,
// D2 treated (no CD3-A), D3 stim; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { I18nProvider } from "./i18n";
import { PlottingTab } from "./PlottingTab";
import { clearPersistedTabState, writeProportionsSettings } from "./tabState";
import type { ProportionsSettings } from "../engine/proportionsSettings";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearPersistedTabState();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function fcs(withCd3: boolean, shift: number): FcsFile {
  const n = 6;
  const channels = [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ...(withCd3 ? [{ index: 2, name: "CD3-A", marker: null, bits: 32, range: 262144 }] : []),
  ];
  return {
    version: "FCS3.1",
    nEvents: n,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels,
    columns: channels.map((_, c) => Float32Array.from({ length: n }, (_, i) => 1000 * (c + 1) + 100 * i + shift)),
  };
}

function render(valueKind: "cells" | "statistic", channels = ["FSC-A", "CD3-A"]) {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("CD4", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const metadata = { D1: { condition: "control" }, D2: { condition: "treated" }, D3: { condition: "stim" } };
  const samples = [
    { id: "D1", name: "D1.fcs", hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs(true, 0)) },
    { id: "D2", name: "D2.fcs", hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs(false, 30)) },
    { id: "D3", name: "D3.fcs", hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs(true, 60)) },
  ];
  writeProportionsSettings({
    files: ["D1", "D2", "D3"],
    valueKind,
    plotType: "box",
    groupSel: "condition",
    unitSel: "__sample__",
    facetSel: "",
    xAxis: "groups",
    cellRange: "fit",
    channel: channels[0],
    channels,
    selectedPops: [child.population_id],
    legend: true,
  } as unknown as ProportionsSettings);
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={samples}
          activeSampleId="D1"
          state={state as CoreState}
          derived={recompute(samples[0].sample, state as CoreState)}
          metadata={metadata}
          metadataColumns={[{ name: "condition" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
}

const norm = (colour: string | null | undefined) => {
  const c = (colour ?? "").trim().toLowerCase();
  const rgb = c.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  return rgb ? "#" + rgb.slice(1).map((v) => Number(v).toString(16).padStart(2, "0")).join("") : c;
};

/** The legend's colour of each group. */
function legendColours(): Record<string, string> {
  return Object.fromEntries(
    [...host.querySelectorAll<HTMLElement>(".gl-prop-legend .gl-prop-legend-item")].map((item) => [
      item.querySelector(".gl-prop-legend-label")!.textContent!.trim(),
      norm(item.querySelector<HTMLElement>(".gl-prop-swatch")!.style.background),
    ]),
  );
}

/** Each group's fill in the panel whose title names the channel: the box (or violin) at each x label. */
function panelColours(channelLabel: string): Record<string, string> {
  const panel = [...host.querySelectorAll<SVGSVGElement>("svg.gl-prop-panel")].find((svg) => (svg.textContent ?? "").includes(channelLabel))!;
  expect(panel).toBeTruthy();
  const marks = [...panel.querySelectorAll<SVGElement>(".gl-prop-mark")].filter((m) => m.getAttribute("fill") && m.getAttribute("fill") !== "none");
  // Each mark's tooltip names its group: "CD4 · <group>…".
  return Object.fromEntries(marks.map((mark) => [(mark.querySelector("title")?.textContent ?? "").split("·")[1]?.split(":")[0].trim(), norm(mark.getAttribute("fill"))]));
}

describe("Several channels: each group's marks take its own colour", () => {
  for (const valueKind of ["cells", "statistic"] as const) {
    it(`${valueKind}: stim in the CD3-A panel is drawn in stim's legend colour`, () => {
      render(valueKind);
      const legend = legendColours();
      expect(Object.keys(legend)).toEqual(["control", "treated", "stim"]);
      // The first channel: every group in its own colour.
      const fsc = panelColours("FSC-A");
      expect(fsc.stim).toBe(legend.stim);
      // The second channel holds control and stim only (treated's file has no CD3-A).
      const cd3 = panelColours("CD3-A");
      expect(Object.keys(cd3).sort()).toEqual(["control", "stim"]);
      expect(cd3.stim).toBe(legend.stim);
    });
  }
  for (const valueKind of ["cells", "statistic"] as const) {
    it(`${valueKind}: a group only the second channel holds is in the legend, in its own colour`, () => {
      render(valueKind, ["CD3-A", "FSC-A"]);
      const legend = legendColours();
      expect(Object.keys(legend)).toEqual(["control", "treated", "stim"]);
      expect(new Set(Object.values(legend)).size).toBe(3);
      const cd3 = panelColours("CD3-A");
      expect(Object.keys(cd3).sort()).toEqual(["control", "stim"]);
      expect(cd3.stim).toBe(legend.stim);
      const fsc = panelColours("FSC-A");
      expect(fsc).toEqual({ control: legend.control, treated: legend.treated, stim: legend.stim });
    });
  }
});
