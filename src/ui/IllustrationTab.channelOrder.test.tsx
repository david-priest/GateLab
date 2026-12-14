// @vitest-environment jsdom
// The Illustration tab puts a plot's channels in order as it puts the populations in order: a
// heatmap's columns, a histogram's panels and a biplot's channels are listed under the plot's
// channels, chosen with a click and moved with the arrows, a drag or a sort. The order is the
// plot's own channel list, so it is saved and opened with the workspace, a channel ticked later
// joins at the end, an unticked one leaves the order, and the exported page draws it. Synthetic
// files D1 and D2 with made-up channels Ch3-A to Ch6-A (markers MarkerA to MarkerD); nothing here
// is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IllustrationTab } from "./IllustrationTab";
import { coreReducer, initialCoreState, recompute, type CoreState } from "../store";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { figureHierarchies, migrateFigure, type FigurePlot, type FigurePopulation, type FigureSample } from "../engine/figure";
import type { IllustrationConfig, WorkspaceFile } from "../engine/workspace";
import { readWorkspaceEnvelope } from "../engine/workspace";
import { migrateWorkspaceToV3, migrateWorkspaceV2ToV3, packWorkspaceV3Reference } from "../engine/workspaceV3";
import { stampHostedWorkspace } from "../engine/workspaceFeatures";
import { defaultIllustrationConfig } from "../engine/figureDefaults";

vi.mock("../plots/figurePlot", () => ({
  drawFigurePlot: (node: HTMLElement) => {
    node.innerHTML = '<svg aria-label="Rendered plot"></svg>';
  },
}));

// Each export format composes the page as the real export does and keeps the composed SVG, in
// place of the download.
const exported = vi.hoisted(() => ({ files: [] as { format: string; svg: string }[] }));
vi.mock("../plots/gridExport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../plots/gridExport")>();
  const keep = (format: string, id: string, dpi?: number) => {
    const composed = actual.composeGridSVG(id, dpi ?? 300);
    exported.files.push({ format, svg: composed ? new XMLSerializer().serializeToString(composed.root) : "" });
  };
  return {
    ...actual,
    exportGridSVG: (id: string, _name: string, dpi?: number) => keep("svg", id, dpi),
    exportGridPNG: async (id: string, _name: string, dpi?: number) => keep("png", id, dpi),
    exportGridPDF: async (id: string, _name: string, dpi?: number) => keep("pdf", id, dpi),
  };
});

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  exported.files = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function flush() {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await vi.runAllTimersAsync();
    });
}

const MARKERS = ["MarkerA", "MarkerB", "MarkerC", "MarkerD"];

/**
 * Eight events a file, two in each quadrant of a quadrant gate on FSC-A and SSC-A. Each made-up
 * channel holds its own scale of values (MarkerA ten times the event's place, MarkerB a hundred,
 * and so on), so each column of the heatmap has values of its own.
 */
function file(id: string, scale: number): FigureSample {
  const fsc = [10, 20, 90, 80, 90, 80, 10, 20];
  const ssc = [90, 80, 90, 80, 10, 20, 10, 20];
  const fcs: FcsFile = {
    version: "FCS3.1",
    nEvents: 8,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
      ...MARKERS.map((marker, m) => ({ index: m + 2, name: `Ch${m + 3}-A`, marker, bits: 32, range: 262144 })),
    ],
    columns: [
      Float32Array.from(fsc),
      Float32Array.from(ssc),
      ...MARKERS.map((_, m) => Float32Array.from(fsc.map((_, i) => (i + 1) * 10 ** (m + 1) * scale))),
    ],
  };
  return { id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs), metadata: {} };
}

function fixture(plot: (keys: string[]) => FigurePlot) {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 8 });
  state = coreReducer(state, {
    type: "addQuadrant", xChannel: "FSC-A", yChannel: "SSC-A",
    center: [50, 50], space: "raw", prefix: "", parentId: state.root_population_id!,
    names: ["Q1", "Q2", "Q3", "Q4"],
  });
  const core = state as CoreState;
  const samples = [file("D1", 1), file("D2", 2)];
  const keys = samples[0].sample.channels.slice(2).map((c) => c.key);
  const labels = keys.map((key) => samples[0].sample.labelForKey(key));
  const trees = figureHierarchies(core);
  const ref = (name: string): FigurePopulation => ({
    hierarchyId: core.active_hierarchy_id,
    populationId: Object.values(core.populations).find((p) => p.name === name)!.population_id,
    label: name,
  });
  const figure = migrateFigure(null, samples, trees, core.active_hierarchy_id, "FSC-A", "SSC-A");
  figure.populations = [ref("Q1"), ref("Q2")];
  figure.plots = [plot(keys)];
  figure.rows = ["populations", "plots"];
  figure.columns = ["samples"];
  figure.panelSize = 120;
  const configRef: { current: IllustrationConfig | null } = {
    current: { ...defaultIllustrationConfig(), xChannels: ["FSC-A"], yChannel: "SSC-A", figure },
  };
  return {
    core,
    samples,
    keys,
    labels,
    ref,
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

const heatmapOf = (keys: string[]): FigurePlot => ({ id: "heat", name: "Heat", type: "heatmap", x: keys[0], y: "", channels: keys.slice(0, 3) });

const openSection = (name: string) =>
  act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === name)!.click());
const button = (name: string) => {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name);
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
const click = (element: HTMLElement, init: MouseEventInit = {}) =>
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
const orderList = (name: string) => host.querySelector<HTMLElement>(`[role="listbox"][aria-label="${name}"]`);
const orderRows = (name: string) => [...(orderList(name)?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].map((el) => el.textContent?.trim());
const option = (name: string, label: string) =>
  [...orderList(name)!.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.trim() === label)!;
const columnsIn = (scope: ParentNode) => [...scope.querySelectorAll(".gl-heatmap-column-labels text")].map((el) => el.textContent);
const columns = () => columnsIn(host.querySelector(".gl-figure-preview, .gl-figure-workspace") ?? host);
/** Each cell's hover text by its row and column: the statistic and the row's events travel with the cell. */
const cells = (scope: ParentNode = host) =>
  Object.fromEntries(
    [...scope.querySelectorAll(".gl-heatmap-cells title")].map((title) => {
      const [row, column, ...rest] = (title.textContent ?? "").split("\n");
      return [`${row} | ${column}`, rest.join("\n")];
    }),
  );
const savedChannels = (props: { configRef: { current: IllustrationConfig | null } }) => props.configRef.current!.figure!.plots[0].channels;

describe("Illustration: the order of a heatmap's channels", () => {
  it("moves the chosen channels with the arrows, a drag or a sort, each column keeping its values", async () => {
    const fx = fixture(heatmapOf);
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const [a, b, c] = fx.keys;
    expect(columns()).toEqual([a, b, c]);
    const before = cells();
    // Two populations in two files: four rows of three cells, each channel's values its own.
    expect(Object.keys(before)).toHaveLength(12);
    const values = (column: string) => Object.entries(before).filter(([key]) => key.endsWith(` | ${column}`)).map(([, v]) => v.split("\n")[0]);
    expect(new Set([...values(a), ...values(b), ...values(c)]).size).toBe(12);
    // Each row's events are the gate's: two events in each quadrant of each file, by construction.
    for (const entry of fx.samples) {
      const counted = recompute(entry.sample, fx.core).populations;
      expect(counted[fx.ref("Q1").populationId].event_count).toBe(2);
      expect(counted[fx.ref("Q2").populationId].event_count).toBe(2);
    }
    expect(Object.values(before).every((text) => text.endsWith("events: 2"))).toBe(true);

    openSection("Plot");
    const list = "Channel order · Heat";
    expect(orderRows(list)).toEqual(fx.labels.slice(0, 3));
    // The third channel, chosen and moved up twice, leads.
    click(option(list, fx.labels[2]));
    click(button("Move the chosen channel order · heat earlier"));
    click(button("Move the chosen channel order · heat earlier"));
    await flush();
    expect(savedChannels(fx.props)).toEqual([c, a, b]);
    expect(fx.props.configRef.current!.figure!.plots[0].x).toBe(c);
    expect(orderRows(list)).toEqual([fx.labels[2], fx.labels[0], fx.labels[1]]);
    expect(columns()).toEqual([c, a, b]);
    // The same cells, under their own channels: moving a column changes no value and no count.
    expect(cells()).toEqual(before);

    // A drag: the first two chosen (the first is still chosen; Cmd adds the second) and dropped below the last.
    click(option(list, fx.labels[0]), { metaKey: true });
    const rows = [...orderList(list)!.querySelectorAll<HTMLElement>('[role="option"]')];
    const last = rows[2];
    last.getBoundingClientRect = () => ({ top: 0, height: 20, left: 0, width: 100, right: 100, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
    const drag = (type: string, target: HTMLElement, clientY = 0) => {
      const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown; clientY: number };
      const data = new Map<string, string>();
      Object.assign(event, { clientY, dataTransfer: { effectAllowed: "", setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "" } });
      act(() => { target.dispatchEvent(event); });
    };
    drag("dragstart", rows[0]);
    drag("dragover", last, 15);
    drag("drop", last, 15);
    await flush();
    expect(savedChannels(fx.props)).toEqual([b, c, a]);
    expect(columns()).toEqual([b, c, a]);
    expect(cells()).toEqual(before);

    // Data order puts them back as the files list them; A→Z sorts by name.
    click(button("Data order"));
    await flush();
    expect(savedChannels(fx.props)).toEqual([a, b, c]);
    expect(columns()).toEqual([a, b, c]);
    click(button("Move the chosen channel order · heat later"));
    await flush();
    expect(savedChannels(fx.props)).not.toEqual([a, b, c]);
    click(button("A→Z"));
    await flush();
    expect(savedChannels(fx.props)).toEqual([...fx.keys.slice(0, 3)].sort((x, y) => fx.samples[0].sample.labelForKey(x).localeCompare(fx.samples[0].sample.labelForKey(y))));
  });

  it("adds a channel ticked later at the end of the order and drops one unticked from it", async () => {
    const fx = fixture(heatmapOf);
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const [a, b, c, d] = fx.keys;
    openSection("Plot");
    const list = "Channel order · Heat";
    click(option(list, fx.labels[2]));
    click(button("Move the chosen channel order · heat earlier"));
    click(button("Move the chosen channel order · heat earlier"));
    await flush();
    expect(columns()).toEqual([c, a, b]);
    const checkbox = (label: string) =>
      [...host.querySelectorAll<HTMLLabelElement>('fieldset[aria-label="Heatmap channels · Heat"] label')].find((el) => el.textContent?.trim() === label)!.querySelector<HTMLInputElement>("input")!;
    // MarkerD ticked: it joins at the end, the order before it kept.
    act(() => checkbox(fx.labels[3]).click());
    await flush();
    expect(savedChannels(fx.props)).toEqual([c, a, b, d]);
    expect(orderRows(list)).toEqual([fx.labels[2], fx.labels[0], fx.labels[1], fx.labels[3]]);
    expect(columns()).toEqual([c, a, b, d]);
    // MarkerA unticked: it leaves the order, the others keep their places.
    act(() => checkbox(fx.labels[0]).click());
    await flush();
    expect(savedChannels(fx.props)).toEqual([c, b, d]);
    expect(orderRows(list)).toEqual([fx.labels[2], fx.labels[1], fx.labels[3]]);
    expect(columns()).toEqual([c, b, d]);
    // Down to one channel there is nothing to order, and the list goes.
    act(() => checkbox(fx.labels[1]).click());
    act(() => checkbox(fx.labels[3]).click());
    await flush();
    expect(savedChannels(fx.props)).toEqual([c]);
    expect(orderList(list)).toBeNull();
  });

  it("keeps the order through a workspace saved to a file and to a hosting SCE, and opened again", async () => {
    const fx = fixture(heatmapOf);
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const [a, b, c] = fx.keys;
    openSection("Plot");
    click(option("Channel order · Heat", fx.labels[2]));
    click(button("Move the chosen channel order · heat earlier"));
    click(button("Move the chosen channel order · heat earlier"));
    await flush();
    expect(columns()).toEqual([c, a, b]);
    const before = cells();
    const illustration = fx.props.configRef.current!;
    act(() => root.unmount());

    const v2 = {
      format: "gatelab-workspace",
      version: 2,
      savedAt: "2026-01-01T00:00:00.000Z",
      app: "GateLab",
      samples: fx.samples.map((entry, index) => ({ fileName: entry.name, dataPath: `data/${index}_${entry.name}`, logicleW: {}, compensationOn: false })),
      activeSample: 0,
      gating: {
        gates: fx.core.gates,
        gate_order: fx.core.gate_order,
        populations: fx.core.populations,
        root_population_id: fx.core.root_population_id,
        active_population_id: fx.core.active_population_id,
        selected_gate_id: null,
      },
      scales: { globalScales: {} },
      display: { xChannel: "FSC-A", yChannel: "SSC-A", mode: "contour", maxEvents: 20000, contourThreshold: 10 },
      illustration,
    } as unknown as WorkspaceFile;
    const v3 = migrateWorkspaceV2ToV3(v2);
    // A workspace file, and the JSON a hosting SCE keeps (GateLabR stores the string as given).
    const fromFile = await migrateWorkspaceToV3(readWorkspaceEnvelope(packWorkspaceV3Reference(v3)).raw);
    const fromHost = await migrateWorkspaceToV3(JSON.parse(JSON.stringify(stampHostedWorkspace(v3))));
    for (const opened of [fromFile, fromHost]) {
      expect(opened.illustration!.figure!.plots[0].channels).toEqual([c, a, b]);
      host.remove();
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      const props = { ...fx.props, configRef: { current: opened.illustration! as IllustrationConfig } };
      act(() => root.render(<IllustrationTab {...props} />));
      await flush();
      expect(columns()).toEqual([c, a, b]);
      expect(cells()).toEqual(before);
      openSection("Plot");
      expect(orderRows("Channel order · Heat")).toEqual([fx.labels[2], fx.labels[0], fx.labels[1]]);
      act(() => root.unmount());
    }
    root = createRoot(host);
  });

  it("exports the page as SVG, PNG and PDF with the columns in the chosen order", async () => {
    const fx = fixture(heatmapOf);
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const [a, b, c] = fx.keys;
    openSection("Plot");
    click(option("Channel order · Heat", fx.labels[2]));
    click(button("Move the chosen channel order · heat earlier"));
    click(button("Move the chosen channel order · heat earlier"));
    await flush();
    expect(columns()).toEqual([c, a, b]);
    const before = cells();
    openSection("Export");
    const format = host.querySelector<HTMLSelectElement>("#figure-section-export select")!;
    for (const value of ["svg", "png", "pdf"]) {
      act(() => {
        format.value = value;
        format.dispatchEvent(new Event("change", { bubbles: true }));
      });
      click(button("Export current page"));
      await flush();
    }
    expect(exported.files.map((f) => f.format)).toEqual(["svg", "png", "pdf"]);
    for (const { svg } of exported.files) {
      // Read as markup, as a browser opens the file; the cloned heatmap is inside it.
      const doc = document.createElement("div");
      doc.innerHTML = svg;
      expect(columnsIn(doc)).toEqual([c, a, b]);
      expect(cells(doc)).toEqual(before);
    }
  });

  it("orders a histogram's channels, a panel each, as it orders a heatmap's columns", async () => {
    const fx = fixture((keys) => ({ id: "hist", name: "Hist", type: "histogram", x: keys[0], y: keys[0], channels: keys.slice(0, 3) }));
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const [a, b, c] = fx.keys;
    const panelChannels = () =>
      [...new Set([...host.querySelectorAll<HTMLElement>("[data-figure-panel]")].map((cell) => cell.dataset.figurePanel ?? "").flatMap((key) => fx.keys.filter((k) => key.includes(k))))];
    expect(panelChannels()).toEqual([a, b, c]);
    openSection("Plot");
    click(option("Channel order · Hist", fx.labels[2]));
    click(button("Move the chosen channel order · hist earlier"));
    click(button("Move the chosen channel order · hist earlier"));
    await flush();
    expect(fx.props.configRef.current!.figure!.plots[0].channels).toEqual([c, a, b]);
    expect(panelChannels()).toEqual([c, a, b]);
  });

  it("orders a biplot's several x channels within the axis's channel list", async () => {
    const fx = fixture((keys) => ({ id: "bi", name: "Bi", type: "biplot", x: keys[0], y: "FSC-A", channels: keys.slice(0, 3) }));
    act(() => root.render(<IllustrationTab {...fx.props} />));
    await flush();
    const [a, b, c] = fx.keys;
    openSection("Plot");
    click(option("X channel order · Bi", fx.labels[1]));
    click(button("Move the chosen x channel order · bi later"));
    await flush();
    const plot = fx.props.configRef.current!.figure!.plots[0];
    expect(plot.channels).toEqual([a, c, b]);
    expect(plot.x).toBe(a);
    click(button("A→Z"));
    click(option("X channel order · Bi", fx.labels[2]));
    click(button("Move the chosen x channel order · bi earlier"));
    click(button("Move the chosen x channel order · bi earlier"));
    await flush();
    expect(fx.props.configRef.current!.figure!.plots[0].channels).toEqual([c, a, b]);
    expect(fx.props.configRef.current!.figure!.plots[0].x).toBe(c);
  });
});
