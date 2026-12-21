// @vitest-environment jsdom
// Position-join properties (proposal B2) of the Strategy tab's hand-off to the Layout tab: "Add
// this plot to the Layout tab" on a step of a pooled strategy sends the step as drawn, the pooled
// files with the first of them the reference file (the second code review's STRAT-7: it sent the
// file viewed app-wide). Checked here over random pools: the plot sent names the pooled files, by
// id, in the file list's order, the first of them as its file, whatever the order the pool was
// given in and whichever file is viewed; and the step drawn counts the pooled files' events and
// no other file's. The pool's order is the file list's by design (StrategyTab, poolKey), so the
// reference file follows the file list. Synthetic files f1 to f6 (D1.fcs to D6.fcs), each with
// its own number of events; nothing here is a real experiment.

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
import { forCasesAsync, type Rng } from "../positionJoin/prop";

const renderer = vi.hoisted(() => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn() }));
vi.mock("../plots/loadPlots", () => ({ loadMiniPlots: () => renderer }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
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
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function flush() {
  for (let i = 0; i < 8; i++) await act(async () => { await vi.runAllTimersAsync(); });
}

/** All Events -> Lymphocytes (FSC-A 0..15, SSC-A 0..35), as the tab's own pooled tests. */
function tree() {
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
  return { state: state as CoreState, rootId: rootPop.population_id };
}

interface FileSpec {
  id: string;
  /** Events in the gate, and outside it. */
  inside: number;
  outside: number;
}

function fileOf(spec: FileSpec): FigureSample {
  const n = spec.inside + spec.outside;
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [Float32Array.from({ length: n }, (_, i) => (i < spec.inside ? 10 : 30)), Float32Array.from({ length: n }, (_, i) => (i < spec.inside ? 20 : 30))],
  };
  return { id: spec.id, name: `D${spec.id.slice(1)}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) };
}

interface Case {
  specs: FileSpec[];
  /** The file list, in its order. */
  files: FigureSample[];
  pool: string[];
  viewed: string;
}

function draw(rng: Rng): Case {
  const n = rng.int(3, 6);
  const specs = Array.from({ length: n }, (_, j) => ({ id: `f${j + 1}`, inside: rng.int(0, 4), outside: rng.int(1, 4) }));
  const files = rng.shuffle(specs).map(fileOf);
  const pool = rng.shuffle(rng.subset(specs.map((s) => s.id), 2));
  return { specs, files, pool, viewed: rng.pick(specs).id };
}

type Recipe = { kind: string; sampleId: string; populationId: string; pool?: { sampleIds: string[] } };

/** Mounts the tab on a case, draws it, sends the first step's plot to the Layout tab: the recipe sent and the step drawn. */
async function sendStep(t: ReturnType<typeof tree>, c: Case, poolIds: string[]): Promise<{ recipe: Recipe; step: { n_before: number; n_after: number } }> {
  clearPersistedTabState();
  renderer.renderStrategyGrid.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const onAddToLayout = vi.fn();
  const viewed = c.files.find((f) => f.id === c.viewed)!;
  try {
    act(() => root.render(
      <I18nProvider>
        <StrategyTab
          state={t.state}
          sample={viewed.sample}
          sampleName={viewed.name}
          derived={{ masks: {} } as unknown as Derived}
          globalScales={{}}
          configRef={{ current: null }}
          dataRevision={0}
          densityColorPower={1}
          onDensityColorPowerChange={vi.fn()}
          onFitChannels={vi.fn()}
          files={c.files}
          poolIds={poolIds}
          checkedSampleIds={poolIds}
          onViewFile={vi.fn()}
          activeSampleId={c.viewed}
          onAddToLayout={onAddToLayout}
        />
      </I18nProvider>,
    ));
    await flush();
    const step = (renderer.renderStrategyGrid.mock.calls.at(-1)![1] as { steps: { n_before: number; n_after: number }[] }).steps[0];
    const cell = host.querySelector<HTMLElement>(".mini-plot-cell")!;
    act(() => { cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
    const item = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Add this plot to the Layout tab")!;
    act(() => item.click());
    return { recipe: onAddToLayout.mock.calls.at(-1)![0] as Recipe, step };
  } finally {
    act(() => root.unmount());
    host.remove();
  }
}

describe("Strategy tab: a pooled step's plot sent to the Layout tab, by file identity", () => {
  it("sends the pooled files in the file list's order, the first as its file, whatever the pool's order and the viewed file", async () => {
    await forCasesAsync(20, 61, async ({ rng, tag }) => {
      const c = draw(rng);
      const t = tree();
      const listed = c.files.map((f) => f.id).filter((id) => c.pool.includes(id));
      const a = await sendStep(t, c, c.pool);
      expect(a.recipe.kind, tag).toBe("biplot");
      expect(a.recipe.populationId, `${tag} the step's parent`).toBe(t.rootId);
      expect(a.recipe.pool?.sampleIds, `${tag} pool ${c.pool.join(",")}, viewing ${c.viewed}`).toEqual(listed);
      expect(a.recipe.sampleId, `${tag} the reference file`).toBe(listed[0]);
      // The step drawn is the pooled files' events, and no other file's.
      const mine = c.specs.filter((s) => c.pool.includes(s.id));
      expect([a.step.n_before, a.step.n_after], `${tag} the step's counts`).toEqual([mine.reduce((t, s) => t + s.inside + s.outside, 0), mine.reduce((t, s) => t + s.inside, 0)]);
      // The pool given in another order sends the same plot.
      const b = await sendStep(t, c, rng.permute(c.pool));
      expect(b.recipe, `${tag} pool permuted`).toEqual(a.recipe);
      expect(b.step, `${tag} pool permuted: the step`).toEqual(a.step);
    });
  }, 60_000);
});
