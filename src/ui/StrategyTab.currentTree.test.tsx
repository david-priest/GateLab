// @vitest-environment jsdom
// The Strategy tab after another tree is made current. A workspace may hold several trees, one
// current, and every file is gated with it; the tab draws the current tree's populations and
// never a population of the tree it leaves. Synthetic file D1 and populations CD4 and CD8.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyTab, type StrategyConfig } from "./StrategyTab";
import { clearPersistedTabState } from "./tabState";
import { I18nProvider } from "./i18n";
import { coreReducer, currentHierarchyId, duplicateHierarchyFamily, initialCoreState, recomputeGating, type CoreState, type Derived } from "../store";
import { fileHierarchyId } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";

const renderer = vi.hoisted(() => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn() }));
vi.mock("../plots/loadPlots", () => ({ loadMiniPlots: () => renderer }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  clearPersistedTabState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => null });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).getContext;
});
async function flush() {
  for (let i = 0; i < 6; i++) await act(async () => { await vi.runAllTimersAsync(); });
}

const sample = new Sample({
  version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: {}, spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10, 20, 30, 40]), Float32Array.from([10, 20, 30, 40])],
} as FcsFile);

/** Tree "Main" with CD4 and CD8; a duplicate "Sort" beside it, made current. */
function twoTrees() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  const rootId = state.root_population_id!;
  for (const [name, x] of [["CD4", [0, 25]], ["CD8", [25, 50]]] as const) {
    state = coreReducer(state, { type: "addGate", gateType: "rectangle", name, xChannel: "FSC-A", yChannel: "SSC-A",
      vertices: [[x[0], 0], [x[1], 100]], createPop: { name, parentId: rootId } });
  }
  const pop = (s: CoreState, name: string) => Object.values(s.populations).find((p) => p.name === name)!.population_id;
  const main = currentHierarchyId(state);
  const copy = duplicateHierarchyFamily(state, main, "Sort")!;
  const added = coreReducer(state, { type: "addHierarchyFamily", template: copy.template, copies: copy.copies });
  const moved = coreReducer(added, { type: "makeCurrentHierarchy", id: copy.template.id });
  return { before: state, moved, cd4: pop(state, "CD4"), cd8: pop(state, "CD8"), mainName: state.hierarchies[0].name };
}

function renderTab(state: CoreState, configRef: { current: StrategyConfig | null }) {
  const derived = { masks: recomputeGating(sample, state).masks } as Derived;
  act(() => root.render(
    <I18nProvider>
      <StrategyTab state={state} sample={sample} sampleName="D1.fcs" derived={derived} globalScales={{}} configRef={configRef}
        dataRevision={0} densityColorPower={1} onDensityColorPowerChange={vi.fn()} onFitChannels={vi.fn()}
        files={[{ id: "D1", name: "D1.fcs", hierarchyId: fileHierarchyId(state.file_hierarchies.D1, state.hierarchies), sample }]}
        poolIds={null} checkedSampleIds={[]} onViewFile={vi.fn()} activeSampleId="D1" />
    </I18nProvider>,
  ));
}

describe("the Strategy tab after another tree is made current", () => {
  it("draws a population of the current tree, not the one it showed on the tree it leaves", async () => {
    const { before, moved, cd4 } = twoTrees();
    const configRef: { current: StrategyConfig | null } = { current: null };
    renderTab(before, configRef);
    await flush();
    expect(configRef.current?.popId).toBe(before.active_population_id);
    renderTab(moved, configRef);
    await flush();
    expect(moved.populations[configRef.current!.popId]).toBeDefined();
    expect(configRef.current!.popId).not.toBe(cd4);
  });

  // Fault left for a later step: a saved selection of several populations of the tree left is
  // dropped from the strategy without a word, and the workspace then saves it empty. The tab
  // should say which tree the selection was made on, as the Plotting tab and the Layout do.
  it.fails("[XF:STRAT-TREE-1] says which tree a selection of several populations was made on, rather than dropping it without a word", async () => {
    const { before, moved, cd4, cd8, mainName } = twoTrees();
    const configRef: { current: StrategyConfig | null } = { current: null };
    renderTab(before, configRef);
    await flush();
    configRef.current = { ...configRef.current!, mode: "multi", multiPops: [cd4, cd8] };
    act(() => root.unmount());
    root = createRoot(host);
    renderTab(moved, configRef);
    await flush();
    expect(host.textContent).toContain(mainName);
  });
});
