// @vitest-environment jsdom
// The Strategy tab traces a tailored file through its own tree, as the Gating tab counts it, and a
// pool through its reference file's tree (STRAT-1, STRAT-3). The live tree stays the tree while a
// tailored file is viewed, so reading the live tree drew the tree's gates over the file's events.
//
// Synthetic flow files D1 and D2, four events each: FSC-A = 10, 20, 30, 40; SSC-A = 50.
// Tree "main": All Events -> Cells (FSC-A 0..100: all 4 events) -> CD4_positive (FSC-A 0..25:
// 10 and 20, 2 events). D1 is on its own copy "c1", where CD4_positive is tailored to FSC-A
// 0..35: 10, 20 and 30, 3 events of Cells' 4 (75%). D2 follows the tree.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyTab, type StrategyConfig } from "./StrategyTab";
import { clearPersistedTabState } from "./tabState";
import { I18nProvider } from "./i18n";
import { coreReducer, initialCoreState, recomputeGating, type CoreState, type Derived } from "../store";
import { cloneHierarchyTree, storeHierarchy, type StoredHierarchy } from "../engine/hierarchies";
import type { FigureSample } from "../engine/figure";
import type { MultiStrategyNode } from "../engine/multiStrategy";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import type { StrategyTreeRow } from "./strategyTree";

const renderer = vi.hoisted(() => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn() }));
vi.mock("../plots/loadPlots", () => ({ loadMiniPlots: () => renderer }));
const arrowsDrawn = vi.hoisted(() => vi.fn());
vi.mock("./strategyArrows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./strategyArrows")>();
  return { ...actual, drawStrategyArrows: (...args: Parameters<typeof actual.drawStrategyArrows>) => arrowsDrawn(args[1]) };
});
const treePages = vi.hoisted(() => vi.fn());
vi.mock("./strategyTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./strategyTree")>();
  return { ...actual, composeStrategyTree: (rows: StrategyTreeRow[]) => { treePages(rows); return { root: null, width: 1, height: 1 }; } };
});
vi.mock("../plots/gridExport", () => ({
  exportGridPDF: vi.fn(async () => {}), exportGridPNG: vi.fn(async () => {}), exportGridSVG: vi.fn(),
  exportComposedPNG: vi.fn(async () => {}), exportComposedSVG: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  clearPersistedTabState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  // One cell per step, keyed by its gate, as mini_plot keys them.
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

const fcs = (): FcsFile => ({
  version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: {}, spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10, 20, 30, 40]), Float32Array.from([50, 50, 50, 50])],
});

function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "Cells", xChannel: "FSC-A", yChannel: "SSC-A",
    vertices: [[0, 0], [100, 100]], createPop: { name: "Cells", parentId: state.root_population_id! } });
  const cellsId = state.active_population_id!;
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "CD4_positive", xChannel: "FSC-A", yChannel: "SSC-A",
    vertices: [[0, 0], [25, 100]], createPop: { name: "CD4_positive", parentId: cellsId } });
  const cd4Id = Object.values(state.populations).find((p) => p.name === "CD4_positive")!.population_id;
  const template = storeHierarchy(state.hierarchies[0], state);
  const c = cloneHierarchyTree(template.populations, template.root_population_id!, template.gates, template.gate_order);
  const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));
  const copy: StoredHierarchy = { id: "c1", name: "D1 · Main", owner_sample_id: "D1", structure_locked: true, source_hierarchy_id: template.id,
    source_gate_ids: invert(c.gateIdMap), source_population_ids: invert(c.idMap),
    gates: c.gates, gate_order: c.gate_order, populations: c.populations, root_population_id: c.root_population_id,
    active_population_id: c.root_population_id, selected_pop_ids: [] };
  state = coreReducer(state, { type: "addHierarchyCopies", copies: [copy], activeHierarchyId: "c1", assignments: { D1: "c1", D2: template.id } });
  const copyCd4Gate = copy.gate_order[1];
  state = coreReducer(state, { type: "editGate", gateId: copyCd4Gate, vertices: [[0, 0], [35, 100]] });
  state = coreReducer(state, { type: "switchHierarchy", id: template.id });
  state = coreReducer(state, { type: "setActivePopulation", popId: cd4Id });
  const d1 = new Sample(fcs());
  const d2 = new Sample(fcs());
  // The live tree's gating of D1, as Derived would hold it were the file on the tree: CD4_positive 2 events.
  const liveMasks = recomputeGating(d1, state).masks;
  return { state, mainId: template.id, cellsId, cd4Id, copyCd4Gate, d1, d2, liveMasks };
}
type Fixture = ReturnType<typeof fixture>;

function draw(fx: Fixture, opts: {
  config?: Partial<StrategyConfig>;
  files: FigureSample[];
  pooled?: boolean;
  viewed?: "D1" | "D2";
  onOpenStep?: (...args: unknown[]) => void;
  onGateLabelMove?: (...args: unknown[]) => void;
}) {
  const viewed = opts.viewed ?? "D1";
  act(() => root.render(
    <I18nProvider>
      <StrategyTab
        state={fx.state as CoreState}
        sample={viewed === "D1" ? fx.d1 : fx.d2}
        sampleName={`${viewed}.fcs`}
        derived={{ masks: fx.liveMasks } as unknown as Derived}
        globalScales={{}}
        configRef={{ current: (opts.config ?? null) as StrategyConfig | null }}
        dataRevision={0}
        densityColorPower={1}
        onDensityColorPowerChange={vi.fn()}
        onFitChannels={vi.fn()}
        files={opts.files}
        poolIds={opts.pooled ? opts.files.map((f) => f.id) : null}
        checkedSampleIds={opts.files.map((f) => f.id)}
        onViewFile={vi.fn()}
        activeSampleId={viewed}
        onOpenStep={opts.onOpenStep}
        onGateLabelMove={opts.onGateLabelMove}
      />
    </I18nProvider>,
  ));
}
const d1File = (fx: Fixture): FigureSample => ({ id: "D1", name: "D1.fcs", hierarchyId: "c1", sample: fx.d1 });
const d2File = (fx: Fixture): FigureSample => ({ id: "D2", name: "D2.fcs", hierarchyId: fx.mainId, sample: fx.d2 });

type StripStep = { gate_id: string; gate_name: string; n_before: number; n_after: number; x: number[]; vertices: [number, number][] };
const lastStrip = () => renderer.renderStrategyGrid.mock.calls.at(-1)![1] as { steps: StripStep[]; gate_style: { on_label_move: (gateId: string, offset: [number, number]) => void } };
const lastGrid = () => (renderer.renderMultiStrategyGrid.mock.calls.at(-1)![1] as { nodes: MultiStrategyNode[] }).nodes;

describe("one tailored file: its own tree", () => {
  it("counts the step with the file's own gate: 4 events before, 3 after", async () => {
    const fx = fixture();
    draw(fx, { files: [d1File(fx), d2File(fx)] });
    await flush();
    const step = lastStrip().steps.find((s) => s.gate_name === "CD4_positive")!;
    expect([step.n_before, step.n_after]).toEqual([4, 3]);
    // The file's own boundary, at FSC-A 35, not the tree's at 25.
    expect(Math.max(...step.vertices.map(([x]) => x))).toBe(35);
  });

  it("back-gates the file's own population: the 3 events of FSC-A 10, 20 and 30", async () => {
    const fx = fixture();
    draw(fx, { files: [d1File(fx), d2File(fx)], config: { gateView: ["back"] } });
    await flush();
    const step = lastStrip().steps.find((s) => s.gate_name === "CD4_positive")!;
    expect([...step.x].sort((a, b) => a - b)).toEqual([10, 20, 30]);
  });

  it("control: a file on the tree is counted with the tree's gate, 4 before and 2 after", async () => {
    const fx = fixture();
    draw(fx, { files: [d1File(fx), d2File(fx)], viewed: "D2" });
    await flush();
    const step = lastStrip().steps.find((s) => s.gate_name === "CD4_positive")!;
    expect([step.n_before, step.n_after]).toEqual([4, 2]);
  });

  it("draws the multi-population grid from the file's own gates and masks, laid out and joined by its tree", async () => {
    const fx = fixture();
    draw(fx, { files: [d1File(fx), d2File(fx)], config: { mode: "multi", multiPops: [fx.cd4Id], layout: "tree" } });
    await flush();
    const nodes = lastGrid();
    const cells = nodes.find((n) => n.parent_pop_name === "Cells")!;
    expect(cells.n_events).toBe(4);
    expect(cells.gates.map((g) => g.percent_of_parent)).toEqual([75]);
    expect(Object.fromEntries(nodes.map((n) => [n.parent_pop_name, [n.row, n.col]]))).toEqual({ "All Events": [0, 0], Cells: [0, 1] });
    expect(arrowsDrawn.mock.calls.at(-1)![0]).toHaveLength(1);
  });

  it("writes the tree page with the file's own counts: CD4_positive 3 of Cells' 4", async () => {
    const fx = fixture();
    draw(fx, { files: [d1File(fx), d2File(fx)], config: { exportTree: true } });
    await flush();
    const pdf = [...host.querySelectorAll("button")].find((b) => b.textContent === "PDF")!;
    await act(async () => { pdf.click(); });
    const rows = treePages.mock.calls.at(-1)![0] as StrategyTreeRow[];
    expect(rows.map((r) => [r.name, r.count, r.percentOfParent])).toEqual([
      ["All Events", 4, null], ["Cells", 4, 100], ["CD4_positive", 3, 75],
    ]);
  });

  it("opens a step of the file's own gates on the Gating tab as the tree's population", async () => {
    const fx = fixture();
    const onOpenStep = vi.fn();
    draw(fx, { files: [d1File(fx), d2File(fx)], onOpenStep });
    await flush();
    const cell = host.querySelector<HTMLElement>(`.mini-plot-cell[data-plot-key="${fx.copyCd4Gate}"]`)!;
    expect(cell).not.toBeNull();
    act(() => { cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem], button")].find((el) => el.textContent?.includes("Show this step on the Gating tab"));
    expect(item).toBeTruthy();
    act(() => item!.click());
    // The step shows the gate's parent, Cells, by its id in the live tree.
    expect(onOpenStep).toHaveBeenCalledWith(fx.cellsId, "FSC-A", "SSC-A");
  });

  it("sends a moved label to the gate in the file's own tree", async () => {
    const fx = fixture();
    const onGateLabelMove = vi.fn();
    draw(fx, { files: [d1File(fx), d2File(fx)], onGateLabelMove });
    await flush();
    lastStrip().gate_style.on_label_move(fx.copyCd4Gate, [1, 2]);
    expect(onGateLabelMove).toHaveBeenCalledWith("c1", fx.copyCd4Gate, [1, 2], undefined);
  });
});

describe("a pool whose reference file is tailored: the reference file's tree", () => {
  it("lays out the panels and draws the arrow by the reference file's tree", async () => {
    const fx = fixture();
    draw(fx, { files: [d1File(fx), d2File(fx)], pooled: true, config: { mode: "multi", multiPops: [fx.cd4Id], layout: "tree" } });
    await flush();
    const nodes = lastGrid();
    expect(nodes).toHaveLength(2);
    // Cells pools 8 events over the two files; CD4_positive differs between them, so its gate is not drawn.
    const cells = nodes.find((n) => n.parent_pop_name === "Cells")!;
    expect(cells.n_events).toBe(8);
    expect(cells.gates).toHaveLength(0);
    expect(Object.fromEntries(nodes.map((n) => [n.parent_pop_name, [n.row, n.col]]))).toEqual({ "All Events": [0, 0], Cells: [0, 1] });
    expect(arrowsDrawn.mock.calls.at(-1)![0]).toHaveLength(1);
  });

  it("control: with the file on the tree first, the same layout and one arrow", async () => {
    const fx = fixture();
    draw(fx, { files: [d2File(fx), d1File(fx)], pooled: true, viewed: "D2", config: { mode: "multi", multiPops: [fx.cd4Id], layout: "tree" } });
    await flush();
    const nodes = lastGrid();
    expect(Object.fromEntries(nodes.map((n) => [n.parent_pop_name, [n.row, n.col]]))).toEqual({ "All Events": [0, 0], Cells: [0, 1] });
    expect(arrowsDrawn.mock.calls.at(-1)![0]).toHaveLength(1);
  });
});
