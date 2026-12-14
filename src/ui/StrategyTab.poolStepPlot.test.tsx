// @vitest-environment jsdom
// "Add this plot to the Layout tab" on a step of a pooled strategy sends the step as drawn: the
// pooled files, the first of them the reference file, as "Add the strategy to the Layout tab"
// does (STRAT-7). Before, it sent a plot of the file viewed app-wide, here not even in the pool.
//
// Synthetic flow files D1, D2 and D3, three events each, FSC-A = 10, 20, 30 and SSC-A = 30, 20, 10.
// Tree: All Events -> Lymphocytes (FSC-A 0..15, SSC-A 0..35): the event (10, 30), 1 of each file's 3.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyTab } from "./StrategyTab";
import { clearPersistedTabState } from "./tabState";
import { I18nProvider } from "./i18n";
import { initialCoreState, type CoreState, type Derived } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newGate, newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import type { FigureSample } from "../engine/figure";

const renderer = vi.hoisted(() => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn() }));
vi.mock("../plots/loadPlots", () => ({ loadMiniPlots: () => renderer }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  clearPersistedTabState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  renderer.renderStrategyGrid.mockImplementation((containerId: string, payload: { steps: { gate_id: string }[] }) => {
    const container = document.getElementById(containerId)!;
    container.replaceChildren();
    for (const step of payload.steps) {
      const cell = document.createElement("div");
      cell.className = "mini-plot-cell";
      cell.dataset.plotKey = step.gate_id;
      container.appendChild(cell);
    }
  });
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
});
async function flush() {
  for (let i = 0; i < 8; i++) await act(async () => { await vi.runAllTimersAsync(); });
}

function fixture() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const lymph = newPopulation("Lymphocytes", [], rootPop.population_id);
  const gate = newGate("Lymph_gate", "rectangle", "FSC-A", "SSC-A", [[0, 0], [15, 35]]);
  lymph.gate_refs = [{ gate_id: gate.gate_id, include: true }];
  rootPop.children = [lymph.population_id];
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations: { [rootPop.population_id]: rootPop, [lymph.population_id]: lymph },
    root_population_id: rootPop.population_id,
    active_population_id: lymph.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from([10, 20, 30]), Float32Array.from([30, 20, 10])],
  };
  const files: FigureSample[] = ["D1", "D2", "D3"].map((id) => ({ id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) }));
  return { state, files, rootId: rootPop.population_id };
}

function draw(fx: ReturnType<typeof fixture>, poolIds: string[] | null, onAddToLayout: (...args: unknown[]) => void) {
  act(() => root.render(
    <I18nProvider>
      <StrategyTab
        state={fx.state as CoreState}
        sample={fx.files[2].sample}
        sampleName="D3.fcs"
        derived={{ masks: {} } as unknown as Derived}
        globalScales={{}}
        configRef={{ current: null }}
        dataRevision={0}
        densityColorPower={1}
        onDensityColorPowerChange={vi.fn()}
        onFitChannels={vi.fn()}
        files={fx.files}
        poolIds={poolIds}
        checkedSampleIds={poolIds ?? ["D3"]}
        onViewFile={vi.fn()}
        activeSampleId="D3"
        onAddToLayout={onAddToLayout}
      />
    </I18nProvider>,
  ));
}
function addStepPlot(onAddToLayout: ReturnType<typeof vi.fn>) {
  const cell = host.querySelector<HTMLElement>(".mini-plot-cell")!;
  act(() => { cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
  const item = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Add this plot to the Layout tab")!;
  act(() => item.click());
  return onAddToLayout.mock.calls.at(-1)![0] as { kind: string; sampleId: string; populationId: string; pool?: { sampleIds: string[] } };
}

describe("a step's plot sent to the Layout tab", () => {
  it("pooled: the pooled files' plot, the first of them the reference, not the viewed file's", async () => {
    const fx = fixture();
    const onAddToLayout = vi.fn();
    draw(fx, ["D1", "D2"], onAddToLayout);
    await flush();
    const step = (renderer.renderStrategyGrid.mock.calls.at(-1)![1] as { steps: { n_before: number; n_after: number }[] }).steps[0];
    // D1 and D2, not D3: 6 events, 2 in the gate.
    expect([step.n_before, step.n_after]).toEqual([6, 2]);
    const recipe = addStepPlot(onAddToLayout);
    expect(recipe).toMatchObject({ kind: "biplot", sampleId: "D1", populationId: fx.rootId, pool: { sampleIds: ["D1", "D2"] } });
  });

  it("one file: the viewed file's plot, with no pool", async () => {
    const fx = fixture();
    const onAddToLayout = vi.fn();
    draw(fx, null, onAddToLayout);
    await flush();
    const recipe = addStepPlot(onAddToLayout);
    expect(recipe.sampleId).toBe("D3");
    expect(recipe.pool).toBeUndefined();
  });
});
