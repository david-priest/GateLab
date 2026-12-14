// @vitest-environment jsdom
// A line chart's Layout block draws its replicate units in the order and colours the Plotting tab
// gives them (the donor column's workspace order), and names a unit that is a file by its file name,
// not its internal id: PlottingChartView passes the unit levels and names to the chart. The tab and
// the block are given the same settings. Synthetic files D1 to D4, donors A and B; nothing here is
// a real experiment.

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
import { LayoutProportionsSurface } from "./LayoutProportions";
import { clearPersistedTabState, writeProportionsSettings } from "./tabState";
import { normalizeProportionsSettings, type ProportionsSettings } from "../engine/proportionsSettings";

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

const fcs = (n: number): FcsFile => ({
  version: "FCS3.1",
  nEvents: n,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from({ length: n }, (_, i) => 10 + i), Float32Array.from({ length: n }, (_, i) => 50 - i)],
});

function workspace() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("CD4_positive", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  // Internal ids, as the app gives files (crypto.randomUUID), and their file names.
  const files = [
    { id: "id-7f3a", name: "D1.fcs", meta: { condition: "day0", donor: "A" } },
    { id: "id-19c2", name: "D2.fcs", meta: { condition: "day7", donor: "A" } },
    { id: "id-c0de", name: "D3.fcs", meta: { condition: "day0", donor: "B" } },
    { id: "id-55aa", name: "D4.fcs", meta: { condition: "day7", donor: "B" } },
  ];
  const samples = files.map((f, i) => ({ id: f.id, name: f.name, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs(3 + i)), metadata: f.meta }));
  const metadata = Object.fromEntries(files.map((f) => [f.id, f.meta]));
  return { state: state as CoreState, samples, metadata, ids: files.map((f) => f.id), tree: { hierarchy: state.active_hierarchy_id, parent: rootPop.population_id, selectedPops: [child.population_id] } };
}

const legend = () => [...host.querySelectorAll('.gl-prop-legend[aria-label="Replicate units"] .gl-prop-legend-label')].map((l) => l.textContent);
const legendColours = () => [...host.querySelectorAll<HTMLElement>('.gl-prop-legend[aria-label="Replicate units"] .gl-prop-swatch')].map((s) => s.style.background);

function tabLegend(settings: Partial<ProportionsSettings>) {
  const ws = workspace();
  writeProportionsSettings({ files: ws.ids, ...ws.tree, ...settings } as ProportionsSettings);
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={ws.samples}
          activeSampleId={ws.ids[0]}
          state={ws.state}
          derived={recompute(ws.samples[0].sample, ws.state)}
          metadata={ws.metadata}
          metadataColumns={[{ name: "condition" }, { name: "donor", levels: ["B", "A"] }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
  const out = { labels: legend(), colours: legendColours() };
  act(() => root.render(<></>));
  return out;
}

function blockLegend(settings: Partial<ProportionsSettings>) {
  const ws = workspace();
  const recipe = { kind: "proportions" as const, settings: normalizeProportionsSettings({ files: ws.ids, ...ws.tree, ...settings }) };
  act(() =>
    root.render(
      <I18nProvider>
        <LayoutProportionsSurface recipe={recipe} samples={ws.samples} state={ws.state} metadataById={ws.metadata} divisionProfiles={{}} width={2000} height={2000} containerId="block-chart" metadataLevels={{ donor: ["B", "A"] }} />
      </I18nProvider>,
    ),
  );
  return { labels: legend(), colours: legendColours() };
}

const LINES = { valueKind: "proportion", plotType: "lines", groupSel: "condition", facetSel: "", test: false, legend: true } as const;

describe("A line chart's Layout block draws its units as the Plotting tab does", () => {
  it("donors: the workspace order B, A and the same colours", () => {
    const tab = tabLegend({ ...LINES, unitSel: "donor" });
    expect(tab.labels).toEqual(["B", "A"]);
    const block = blockLegend({ ...LINES, unitSel: "donor" });
    expect(block.labels).toEqual(tab.labels);
    expect(block.colours).toEqual(tab.colours);
  });

  it("files as the unit: the block names each file, not its internal id", () => {
    const tab = tabLegend({ ...LINES, unitSel: "__sample__" });
    expect(tab.labels).toEqual(["D1.fcs", "D2.fcs", "D3.fcs", "D4.fcs"]);
    const block = blockLegend({ ...LINES, unitSel: "__sample__" });
    expect(block.labels).toEqual(tab.labels);
  });
});
