// @vitest-environment jsdom
// A pooled strategy is framed on its reference file's display transforms, the ones every pooled
// file's events are drawn on (onReferenceAxes, E14), whichever file is viewed app-wide (STRAT-2).
//
// Synthetic CyTOF D1 and D2 hold the same three events, CD3 = CD4 = raw 10, 100 and 200. D1 is
// shown at arcsinh cofactor 5, D2 at 50. The pool is D1, D2, so D1 is the reference: raw 10, 100
// and 200 are drawn at asinh(2) = 1.444, asinh(20) = 3.690 and asinh(40) = 4.382 from both files.
// The gate CD3_positive is a raw rectangle, 50 to 150 on both channels: it holds raw 100 of each
// file, 2 of the 6 events, and is drawn from asinh(10) = 2.998 to asinh(30) = 4.095.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyTab, type StrategyConfig } from "./StrategyTab";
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

const fcs = (): FcsFile => ({
  version: "FCS3.1", nEvents: 3, instrument: "cytof", keywords: {}, spillover: null,
  channels: [
    { index: 0, name: "Nd142Di", marker: "CD3", bits: 32, range: 1e6 },
    { index: 1, name: "Nd144Di", marker: "CD4", bits: 32, range: 1e6 },
  ],
  columns: [Float32Array.from([10, 100, 200]), Float32Array.from([10, 100, 200])],
});

function fixture() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const d1 = new Sample(fcs(), { cytofCofactor: 5 });
  const d2 = new Sample(fcs(), { cytofCofactor: 50 });
  const [x, y] = d1.channels.map((c) => c.key);
  const gate = { ...newGate("CD3_positive", "rectangle", x, y, [[50, 50], [150, 150]]), space: "raw" as const };
  const pop = newPopulation("CD3_positive", [{ gate_id: gate.gate_id, include: true }], rootPop.population_id);
  rootPop.children = [pop.population_id];
  Object.assign(state, {
    gates: { [gate.gate_id]: gate },
    gate_order: [gate.gate_id],
    populations: { [rootPop.population_id]: rootPop, [pop.population_id]: pop },
    root_population_id: rootPop.population_id,
    active_population_id: pop.population_id,
    active_hierarchy_id: DEFAULT_HIERARCHY_ID,
  });
  const files: FigureSample[] = [
    { id: "D1", name: "D1.fcs", hierarchyId: DEFAULT_HIERARCHY_ID, sample: d1 },
    { id: "D2", name: "D2.fcs", hierarchyId: DEFAULT_HIERARCHY_ID, sample: d2 },
  ];
  return { state, files, d1, d2, popId: pop.population_id };
}
type Fixture = ReturnType<typeof fixture>;

function draw(fx: Fixture, viewed: "D1" | "D2", config: Partial<StrategyConfig> | null = null) {
  act(() => root.render(
    <I18nProvider>
      <StrategyTab
        state={fx.state as CoreState}
        sample={viewed === "D1" ? fx.d1 : fx.d2}
        sampleName={`${viewed}.fcs`}
        derived={{ masks: {} } as unknown as Derived}
        globalScales={{}}
        configRef={{ current: config as StrategyConfig | null }}
        dataRevision={0}
        densityColorPower={1}
        onDensityColorPowerChange={vi.fn()}
        onFitChannels={vi.fn()}
        files={fx.files}
        poolIds={["D1", "D2"]}
        checkedSampleIds={["D1", "D2"]}
        onViewFile={vi.fn()}
        activeSampleId={viewed}
      />
    </I18nProvider>,
  ));
}

type Step = { x: number[]; x_range: [number, number]; y_range: [number, number]; vertices: [number, number][]; n_before: number; n_after: number };
const lastStep = () => (renderer.renderStrategyGrid.mock.calls.at(-1)![1] as { steps: Step[] }).steps[0];
type Node = { x: number[]; x_range: [number, number]; n_events: number; gates: { percent_of_parent: number | null; vertices: [number, number][] }[] };
const lastNodes = () => (renderer.renderMultiStrategyGrid.mock.calls.at(-1)![1] as { nodes: Node[] }).nodes;
const inside = (values: number[], [lo, hi]: [number, number]) => values.every((v) => v >= lo && v <= hi);

describe("a pooled strategy viewed from a file that is not its reference", () => {
  it("frames the strip on the reference's transforms: every point and the gate inside the panel", async () => {
    const fx = fixture();
    draw(fx, "D2");
    await flush();
    const step = lastStep();
    // The gate counted: raw 100 of each file, 2 of 6.
    expect([step.n_before, step.n_after]).toEqual([6, 2]);
    const xs = [...step.x].sort((a, b) => a - b);
    [2, 2, 20, 20, 40, 40].forEach((ratio, i) => expect(xs[i]).toBeCloseTo(Math.asinh(ratio), 4));
    const gateXs = step.vertices.map(([vx]) => vx);
    expect(Math.min(...gateXs)).toBeCloseTo(Math.asinh(10), 4);
    expect(Math.max(...gateXs)).toBeCloseTo(Math.asinh(30), 4);
    expect(inside(step.x, step.x_range)).toBe(true);
    expect(inside(gateXs, step.x_range)).toBe(true);
    // The counted events, raw 100 at asinh(20), lie inside the drawn gate.
    expect(xs.filter((v) => v >= Math.asinh(10) && v <= Math.asinh(30))).toHaveLength(2);
  });

  it("frames the strip as it does when the reference file is viewed", async () => {
    const fx = fixture();
    draw(fx, "D1");
    await flush();
    const fromReference = lastStep().x_range;
    act(() => root.unmount());
    root = createRoot(host);
    clearPersistedTabState();
    draw(fx, "D2");
    await flush();
    expect(lastStep().x_range).toEqual(fromReference);
  });

  it("frames the multi-population grid on the reference's transforms", async () => {
    const fx = fixture();
    draw(fx, "D2", { mode: "multi", multiPops: [fx.popId] });
    await flush();
    const [node] = lastNodes();
    expect(node.n_events).toBe(6);
    expect(node.gates.map((g) => g.percent_of_parent)).toEqual([33.3]);
    expect(Math.max(...node.x)).toBeCloseTo(Math.asinh(40), 4);
    expect(inside(node.x, node.x_range)).toBe(true);
    expect(inside(node.gates[0].vertices.map(([vx]) => vx), node.x_range)).toBe(true);
  });
});
