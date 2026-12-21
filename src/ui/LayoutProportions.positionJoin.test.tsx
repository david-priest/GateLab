// @vitest-environment jsdom
// Position-join properties (proposal B2) of a proportion line chart's replicate units, drawn by
// the Plotting tab and by its Layout block (LayoutProportionsSurface, through PlottingChartView).
// The second code review's PLOT-5: the block ordered, coloured and named the units otherwise than
// the tab, a file unit by its internal id. A unit's colour is by design its place among the units
// (the column's levels where it has them, else the file list's order; levelOrder.ts), so without
// levels it follows the file list; what must hold is that the block draws each unit with the
// tab's name and colour, never an id, and, with the column's levels given, that the files' order
// changes no unit's colour. Synthetic files with ids unlike their names (id-...), D1.fcs to
// D6.fcs, conditions day0/day7, donors A to C; nothing here is a real experiment.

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
import { forCases, type Rng } from "../positionJoin/prop";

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

const DONORS = ["A", "B", "C"];

function tree() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("CD4_positive", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  return { state: state as CoreState, tree: { hierarchy: state.active_hierarchy_id, parent: rootPop.population_id, selectedPops: [child.population_id] } };
}
const T = tree();

interface FileSpec {
  id: string;
  name: string;
  n: number;
  meta: { condition: string; donor: string };
}

function files(rng: Rng): FileSpec[] {
  const n = rng.int(2, 6);
  return Array.from({ length: n }, (_, j) => ({
    id: `id-${(0x1000 * (j + 1) + rng.int(0, 0xfff)).toString(16)}`,
    name: `D${j + 1}.fcs`,
    n: rng.int(2, 6),
    meta: { condition: rng.pick(["day0", "day7"]), donor: rng.pick(DONORS) },
  }));
}

function workspace(specs: readonly FileSpec[]) {
  const samples = specs.map((f) => ({ id: f.id, name: f.name, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs(f.n)), metadata: f.meta }));
  return { samples, metadata: Object.fromEntries(specs.map((f) => [f.id, f.meta])), ids: specs.map((f) => f.id) };
}

const legend = () => [...host.querySelectorAll('.gl-prop-legend[aria-label="Replicate units"] .gl-prop-legend-label')].map((l) => l.textContent ?? "");
const legendColours = () => [...host.querySelectorAll<HTMLElement>('.gl-prop-legend[aria-label="Replicate units"] .gl-prop-swatch')].map((s) => s.style.background);
const drawnLegend = () => {
  const labels = legend();
  const colours = legendColours();
  return labels.map((label, i) => [label, colours[i]] as const);
};

const LINES = { valueKind: "proportion", plotType: "lines", groupSel: "condition", facetSel: "", test: false, legend: true } as const;

function tabLegend(specs: readonly FileSpec[], settings: Partial<ProportionsSettings>, levels: string[] | undefined) {
  const ws = workspace(specs);
  clearPersistedTabState();
  writeProportionsSettings({ files: ws.ids, ...T.tree, ...settings } as ProportionsSettings);
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={ws.samples}
          activeSampleId={ws.ids[0]}
          state={T.state}
          derived={recompute(ws.samples[0].sample, T.state)}
          metadata={ws.metadata}
          metadataColumns={[{ name: "condition" }, levels ? { name: "donor", levels } : { name: "donor" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
  const out = drawnLegend();
  act(() => root.render(<></>));
  return out;
}

function blockLegend(specs: readonly FileSpec[], settings: Partial<ProportionsSettings>, levels: string[] | undefined) {
  const ws = workspace(specs);
  const recipe = { kind: "proportions" as const, settings: normalizeProportionsSettings({ files: ws.ids, ...T.tree, ...settings }) };
  act(() =>
    root.render(
      <I18nProvider>
        <LayoutProportionsSurface recipe={recipe} samples={ws.samples} state={T.state} metadataById={ws.metadata} divisionProfiles={{}} width={2000} height={2000} containerId="block-chart" metadataLevels={levels ? { donor: levels } : {}} />
      </I18nProvider>,
    ),
  );
  const out = drawnLegend();
  act(() => root.render(<></>));
  return out;
}

describe("A line chart's units: the Layout block as the Plotting tab, by unit identity", () => {
  it.each(["donor", "__sample__"])("unit %s: the block draws each unit with the tab's name and colour, never an id", (unitSel) => {
    forCases(12, unitSel === "donor" ? 71 : 72, ({ rng, tag }) => {
      const specs = files(rng);
      const levels = unitSel === "donor" && rng.bool() ? rng.shuffle(DONORS) : undefined;
      const settings = { ...LINES, unitSel };
      const tab = tabLegend(specs, settings, levels);
      expect(tab.length, `${tag} the tab draws a legend`).toBeGreaterThan(0);
      const block = blockLegend(specs, settings, levels);
      expect(block, `${tag} levels ${levels?.join(",") ?? "none"}`).toEqual(tab);
      for (const [label] of block) for (const spec of specs) expect(label === spec.id, `${tag} ${label} is an id`).toBe(false);
      if (unitSel === "__sample__") expect(block.map(([label]) => label).sort(), tag).toEqual(specs.map((s) => s.name).sort());
    });
  });

  it("with the donor column's levels, the files' order changes no unit's colour, in the tab or the block", () => {
    forCases(10, 73, ({ rng, tag }) => {
      const specs = files(rng);
      const levels = rng.shuffle(DONORS);
      const settings = { ...LINES, unitSel: "donor" };
      const permuted = rng.permute(specs);
      expect(tabLegend(permuted, settings, levels), `${tag} tab`).toEqual(tabLegend(specs, settings, levels));
      expect(blockLegend(permuted, settings, levels), `${tag} block`).toEqual(blockLegend(specs, settings, levels));
    });
  });
});
