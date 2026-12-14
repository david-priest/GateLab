// @vitest-environment jsdom
// A summary heatmap whose files or panels the browser could not compute ("Array buffer allocation
// failed", as on a 3.2M-event file debarcoded into 96 samples): the rows say "not computed" where
// their event count would be, never a row of grey cells over 0 events, the page names the failure
// with a Retry, and Retry computes them. Synthetic files D1 and D2 gated by a drawn quadrant;
// nothing here is a real experiment.
//
// Events (FSC-A, SSC-A): D1 (10, 90), (90, 90), (90, 10), (10, 10), (20, 80); D2 the same less the
// last. The quadrant's centre is (50, 50): Q1 (upper left) holds 2 events in D1 and 1 in D2.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IllustrationTab } from "./IllustrationTab";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, migrateFigure, type FigureSample } from "../engine/figure";
import type { IllustrationConfig } from "../engine/workspace";
import { defaultIllustrationConfig } from "../engine/figureDefaults";

const failing = vi.hoisted(() => ({ files: new Set<string>(), panels: new Set<string>(), built: [] as string[] }));
vi.mock("../engine/figure", async (original) => {
  const real = await original<typeof import("../engine/figure")>();
  return {
    ...real,
    prepareFigureSource: (...args: Parameters<typeof real.prepareFigureSource>) => {
      if (failing.files.delete(args[0].id)) throw new RangeError("Array buffer allocation failed");
      return real.prepareFigureSource(...args);
    },
    buildFigurePanel: (...args: Parameters<typeof real.buildFigurePanel>) => {
      failing.built.push(args[0].key);
      if (failing.panels.delete(args[0].key)) throw new RangeError("Array buffer allocation failed");
      return real.buildFigurePanel(...args);
    },
  };
});
vi.mock("../plots/figurePlot", () => ({ drawFigurePlot: () => undefined }));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  failing.files.clear();
  failing.panels.clear();
  failing.built.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function flush() {
  for (let i = 0; i < 6; i++)
    await act(async () => {
      await vi.runAllTimersAsync();
    });
}

const EVENTS: Record<string, [number, number][]> = {
  D1: [[10, 90], [90, 90], [90, 10], [10, 10], [20, 80]],
  D2: [[10, 90], [90, 90], [90, 10], [10, 10]],
};

function fixture() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 5 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "FSC-A", yChannel: "SSC-A",
    center: [50, 50], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["Q1", "Q2", "Q3", "Q4"],
  });
  const core = state as CoreState;
  // New Sample objects in every test, so no file comes from another test's prepared cache.
  const samples: FigureSample[] = ["D1", "D2"].map((id) => {
    const fcs: FcsFile = {
      version: "FCS3.1",
      nEvents: EVENTS[id].length,
      instrument: "flow",
      keywords: {},
      spillover: null,
      channels: [
        { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
        { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
      ],
      columns: [Float32Array.from(EVENTS[id].map((e) => e[0])), Float32Array.from(EVENTS[id].map((e) => e[1]))],
    };
    return { id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs), metadata: {} };
  });
  const trees = figureHierarchies(core);
  const figure = migrateFigure(null, samples, trees, core.active_hierarchy_id, "FSC-A", "SSC-A");
  const q1 = Object.values(core.populations).find((p) => p.name === "Q1")!;
  figure.populations = [{ hierarchyId: core.active_hierarchy_id, populationId: q1.population_id, label: "Q1" }];
  figure.plots = [{ id: "heat", name: "Heatmap", x: "FSC-A", y: "", type: "heatmap", channels: ["FSC-A", "SSC-A"] }];
  figure.rows = ["populations", "plots"];
  figure.columns = ["samples"];
  const configRef: { current: IllustrationConfig | null } = {
    current: { ...defaultIllustrationConfig(), xChannels: ["FSC-A"], yChannel: "SSC-A", figure },
  };
  return {
    samples,
    props: {
      samples,
      state: core,
      configRef,
      checkedSampleIds: samples.map((s) => s.id),
      defaultX: "FSC-A",
      defaultY: "SSC-A",
      presets: [],
      onSavePreset: vi.fn(),
      onDeletePreset: vi.fn(),
      onConfigChange: vi.fn(),
      onOpenGating: vi.fn(),
      dataRevision: "initial",
    },
  };
}

/** The heatmap's count column, row by row: a count, or the words in its place. */
const counts = () => [...host.querySelectorAll(".gl-heatmap-bars > g > text, .gl-heatmap-bars > text")].map((t) => t.childNodes[t.childNodes.length - 1].textContent).filter((t) => t !== "events");
const banner = () => host.querySelector(".gl-figure-retry");
const retry = () => [...host.querySelectorAll<HTMLButtonElement>(".gl-figure-retry button")].find((b) => b.textContent === "Retry")!;

describe("Illustration heatmap rows that could not be computed", () => {
  it("draws each row's count when nothing fails", async () => {
    const fx = fixture();
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    expect(counts()).toEqual(["2", "1"]);
    expect(banner()).toBeNull();
  });

  it("says a file's rows were not computed, not 0 events, and Retry prepares the file again", async () => {
    const fx = fixture();
    failing.files.add("D1");
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    expect(counts()).toEqual(["not computed", "1"]);
    expect(banner()?.textContent).toContain("1 of the figure's files could not be prepared, so 1 panels were not computed: Array buffer allocation failed");
    act(() => retry().click());
    await flush();
    expect(counts()).toEqual(["2", "1"]);
    expect(banner()).toBeNull();
  });

  it("builds again only the panel that was not computed", async () => {
    const fx = fixture();
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const keys = [...new Set(failing.built)];
    expect(keys).toHaveLength(2);
    // The page built again with the first panel failing (Refresh builds every panel).
    failing.panels.add(keys[0]);
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Refresh")!.click());
    await flush();
    expect(counts()).toEqual(["not computed", "1"]);
    expect(banner()?.textContent).toContain("1 panels were not computed: Array buffer allocation failed");
    failing.built.length = 0;
    act(() => retry().click());
    await flush();
    expect(failing.built).toEqual([keys[0]]);
    expect(counts()).toEqual(["2", "1"]);
    expect(banner()).toBeNull();
  });
});
