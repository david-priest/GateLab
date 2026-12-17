// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFINE_DEFAULTS, type RefinedGate, type TracePoint } from "../refine/refineGates";
import type { RefineTreeResult } from "../refine/refineTree";
import type { Gate } from "../engine/models";
import { DEFAULT_GATE_LABEL_BACKGROUND, DEFAULT_GATE_LINE_WIDTH, GateInkContext } from "../plots/gateInk";
import { RefineGatesModal, gateKey, spacedTickLabels, transposedPlane, transposedRow, type RefineGatesModalProps } from "./RefineGatesModal";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no canvas; the previews draw nothing here and the table is what is tested.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const square: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const gate = (id: string) => ({ gate_id: id }) as unknown as Gate;
const row = (gateId: string, over: Partial<RefinedGate>): RefinedGate => ({
  gateId, gate: gate(gateId), status: "moved", shift: [0.4, -0.2], vertexMoves: 0, honed: false, cuts: 0, steps: [],
  before: 1200, after: 2000, wanted: 1950, own: 1900, lowSeparation: 60, overlap: 0,
  outline: { before: square, after: square }, ...over,
});
const image = { x0: 0, y0: 0, cellX: 1, cellY: 1, nx: 2, ny: 2, counts: new Float32Array([1, 0, 0, 4]) };

// Under "Cells": a barcode plane (g1, g2) and a plane of one barcode (g3, g4). Under "Live": a second scheme's plane of one barcode (g5, g6).
const result: RefineTreeResult = {
  groups: [
    {
      parentId: "p1", parentEvents: 5500, assigned: 4900,
      gates: [row("g1", {}), row("g2", { overlap: 12 }), row("g3", { status: "kept", reason: "few-events", before: 3, after: 3, own: 0, lowSeparation: 0 })],
      planes: [{ x: "a", y: "b", gateIds: ["g1", "g2"], image }, { x: "c", y: "d", gateIds: ["g3", "g4"], image: null }],
    },
    {
      parentId: "p2", parentEvents: 3000, assigned: 2800,
      gates: [row("g5", { before: 900, after: 1000, wanted: 1000, own: 985, lowSeparation: 10 })],
      planes: [{ x: "e", y: "f", gateIds: ["g5"], image }],
    },
  ],
  proposed: { g1: gate("g1"), g2: gate("g2"), g5: gate("g5") },
};

const props = (over: Partial<RefineGatesModalProps> = {}): RefineGatesModalProps => ({
  fileNames: ["D1.fcs"],
  groups: [
    { parentId: "p1", parentName: "Cells", planes: [
      { x: "a", y: "b", xLabel: "A", yLabel: "B", gates: [{ id: "g1", name: "A-B-", color: "#123456" }, { id: "g2", name: "A+B-", color: "#654321" }] },
      { x: "c", y: "d", xLabel: "C", yLabel: "D", gates: [{ id: "g3", name: "C+", color: "#111111" }, { id: "g4", name: "C-", color: "#222222" }] },
    ] },
    { parentId: "p2", parentName: "Live", planes: [
      { x: "e", y: "f", xLabel: "E", yLabel: "F", gates: [{ id: "g5", name: "E+", color: "#333333" }, { id: "g6", name: "E-", color: "#444444" }] },
    ] },
  ],
  checked: new Set([gateKey("p1", "g1"), gateKey("p1", "g2"), gateKey("p1", "g3"), gateKey("p2", "g5"), gateKey("p2", "g6")]),
  settings: { ...REFINE_DEFAULTS },
  result,
  applyTo: "tree",
  newTreeName: "Main refined",
  treeNames: ["Main", "Sort"],
  onToggle: () => {},
  onSettingsChange: () => {},
  onApplyToChange: () => {},
  onNewTreeNameChange: () => {},
  onApply: () => {},
  onCancel: () => {},
  ...over,
});

const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
const gateRows = () => [...host.querySelectorAll("tbody tr.gl-refine-gate-row")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim()));
const headings = (name: string) => [...host.querySelectorAll(`tbody tr.${name}`)].map((tr) => tr.textContent?.trim());

describe("the tick labels of a preview's axis", () => {
  it("leaves out a label that would run into one already placed, zero first", () => {
    const major = [-100, 0, 100, 1000, 10000].map((at) => ({ at, label: at === 0 ? "0" : String(at) }));
    // Places 10 pixels apart for the first three, then 60 and 120; each label needs 12 pixels either side.
    const place = (at: number) => ({ "-100": 0, 0: 10, 100: 20, 1000: 60, 10000: 120 })[String(at)]!;
    expect([...spacedTickLabels(major, place, () => 12)].sort()).toEqual([1, 3, 4]);
    expect([...spacedTickLabels(major, place, () => 4)].sort()).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("a plane drawn the other way round", () => {
  it("swaps the image's rows and columns and every outline's coordinates", () => {
    // Two rows of three cells: row 0 holds 1 2 3, row 1 holds 4 5 6.
    const wide = { x: "a", y: "b", gateIds: ["g1"], image: { x0: 10, y0: 20, cellX: 1, cellY: 2, nx: 3, ny: 2, counts: new Float32Array([1, 2, 3, 4, 5, 6]) } };
    const turned = transposedPlane(wide);
    expect([turned.x, turned.y]).toEqual(["b", "a"]);
    expect(turned.image).toMatchObject({ x0: 20, y0: 10, cellX: 2, cellY: 1, nx: 2, ny: 3 });
    // Row r, column c of the turned image is row c, column r of the plane's.
    expect(Array.from(turned.image!.counts)).toEqual([1, 4, 2, 5, 3, 6]);
    const moved: [number, number][] = [[1, 5], [2, 5], [2, 7]];
    const turnedRow = transposedRow(row("g1", { shift: [0.4, -0.2], outline: { before: square, after: moved }, steps: [{ step: "moved", outline: moved }] }));
    expect(turnedRow.shift).toEqual([-0.2, 0.4]);
    expect(turnedRow.outline.after).toEqual([[5, 1], [5, 2], [7, 2]]);
    expect(turnedRow.steps[0].outline).toEqual([[5, 1], [5, 2], [7, 2]]);
  });

  it("is drawn with the listed plane's first channel along the bottom", () => {
    const groups = props().groups.map((g, k) => (k === 0 ? { ...g, planes: [{ ...g.planes[0], x: "b", y: "a", xLabel: "B", yLabel: "A" }, g.planes[1]] } : g));
    act(() => root.render(<RefineGatesModal {...props({ groups })} />));
    expect(headings("gl-refine-plane-row")[0]).toBe("A by B");
    expect(host.querySelector("canvas")!.getAttribute("aria-label")).toBe("A by B · all 5,500 events");
  });
});

describe("RefineGatesModal", () => {
  it("offers the honing amount, and replays the steps of the fit", () => {
    vi.useFakeTimers();
    try {
      const changed: number[] = [];
      const moved: [number, number][] = [[1, 1], [2, 1], [2, 2], [1, 2]];
      const stepped: RefineTreeResult = { ...result, groups: [{ ...result.groups[0], gates: [row("g1", { steps: [{ step: "moved", outline: moved }, { step: "honed", outline: moved.slice(0, 3) }, { step: "axes", outline: moved }] }), row("g2", { steps: [{ step: "apart", outline: moved }] })] }, result.groups[1]] };
      act(() => root.render(<RefineGatesModal {...props({ result: stepped, onSettingsChange: (s) => changed.push(s.hone) })} />));
      const honing = [...host.querySelectorAll("label.gl-refine-setting")].find((l) => l.textContent === "Honing")!.querySelector("input")!;
      expect(honing.value).toBe(String(REFINE_DEFAULTS.hone));
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(honing, "0.5");
        honing.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(changed).toEqual([0.5]);

      const caption = () => host.querySelector(".gl-refine-replay span")?.textContent ?? null;
      expect(caption()).toBeNull();
      act(() => button("Show the steps").click());
      expect(caption()).toBe("The gates as they are");
      expect(button("Show the steps").disabled).toBe(true);
      const seen = new Set<string>();
      for (let k = 0; k < 200 && caption() !== null; k++) { seen.add(caption()!); act(() => { vi.advanceTimersByTime(40); }); }
      // Four kinds of step changed a gate: they are shown in the order they ran, then the plots return to the proposal.
      expect([...seen]).toEqual(["The gates as they are", "Step 1 of 4: moved onto their events", "Step 2 of 4: edges drawn in to their events", "Step 3 of 4: cut back from one another", "Step 4 of 4: edges along the axes set below zero"]);
      expect(button("Show the steps").disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers Honing, Below zero and Gap between gates only, and no steps where no step changed a gate", () => {
    act(() => root.render(<RefineGatesModal {...props()} />));
    expect(button("Show the steps")).toBeUndefined();
    expect([...host.querySelectorAll("label.gl-refine-setting")].map((l) => l.textContent)).toEqual(["Honing", "Below zero", "Gap between gates"]);
    // No file list, no tailoring scope to choose, no other checkbox outside the gate list.
    expect(host.querySelector(".gl-refine-files")).toBeNull();
    expect(host.querySelectorAll(".gl-refine-settings input[type=checkbox], .gl-refine-settings input[type=radio]")).toHaveLength(0);
    expect(host.textContent).not.toMatch(/tailoring|Least separation|Reach|Then refine edges|Leave gates/);
  });

  it("offers no choice of method and says nothing of populations found on the plot", () => {
    act(() => root.render(<RefineGatesModal {...props()} />));
    expect(host.querySelector("select")).toBeNull();
    expect(host.textContent).not.toMatch(/by population|by barcoding scheme|of its population|population it holds/);
  });

  it("lists the gates under each population and plane, and what each would hold on the file shown", () => {
    act(() => root.render(<RefineGatesModal {...props()} />));
    expect(headings("gl-refine-group-row")).toEqual(["Under Cells · 4,900 of 5,500 events given to a sample", "Under Live · 2,800 of 3,000 events given to a sample"]);
    expect(headings("gl-refine-plane-row")).toEqual(["B by A", "D by C", "F by E"]);
    expect(gateRows()).toEqual([
      ["A-B-", "1,200 to 2,000", "95.0%", "3.0% low separation"],
      ["A+B-", "1,200 to 2,000", "95.0%", "3.0% low separation 12 shared"],
      ["C+", "too few events of its own"],
      ["C-", "left as it is"],
      ["E+", "900 to 1,000", "98.5%", "1.0% low separation"],
      ["E-", ""],
    ]);
    // A plane is drawn when it has an image and a gate with a row, and says how many events it draws.
    expect([...host.querySelectorAll("figcaption")].map((f) => f.textContent)).toEqual(["All 5,500 events", "All 3,000 events"]);
    expect([...host.querySelectorAll("canvas")].map((c) => c.getAttribute("aria-label"))).toEqual(["B by A · all 5,500 events", "F by E · all 3,000 events"]);
  });

  it("says which files the fit uses", () => {
    act(() => root.render(<RefineGatesModal {...props()} />));
    expect(host.querySelector(".gl-refine-files-used")!.textContent).toBe("Fitted to the events of D1.fcs.");
    act(() => root.render(<RefineGatesModal {...props({ fileNames: ["D1.fcs", "D2.fcs", "D3.fcs"] })} />));
    expect(host.querySelector(".gl-refine-files-used")!.textContent).toBe("Fitted to the events of D1.fcs, D2.fcs and D3.fcs.");
  });

  it("applies once a gate would move, and says so", () => {
    const onApply = vi.fn(), onCancel = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ onApply, onCancel })} />));
    expect(host.textContent).toContain("Apply moves 3 gate(s), as one step that Undo takes back.");
    act(() => button("Apply").click());
    expect(onApply).toHaveBeenCalledTimes(1);
    act(() => button("Cancel").click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    act(() => root.render(<RefineGatesModal {...props({ result: { groups: [], proposed: {} } })} />));
    expect(host.textContent).toContain("No gate would move.");
    expect(button("Apply").disabled).toBe(true);
    act(() => root.render(<RefineGatesModal {...props({ result: null })} />));
    expect(host.textContent).toContain("Working out the proposal…");
    expect(button("Apply").disabled).toBe(true);
  });

  it("ticks one gate or a whole plane, under the population it is listed under", () => {
    const onToggle = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ onToggle })} />));
    const boxes = [...host.querySelectorAll<HTMLInputElement>("tbody input[type=checkbox]")];
    // Plane B by A, g1, g2, plane D by C, g3, g4, plane F by E, g5, g6.
    expect(boxes.map((b) => b.checked)).toEqual([true, true, true, false, true, false, true, true, true]);
    act(() => boxes[1].click());
    expect(onToggle).toHaveBeenLastCalledWith("p1", ["g1"], false);
    act(() => boxes[3].click());
    expect(onToggle).toHaveBeenLastCalledWith("p1", ["g3", "g4"], true);
    act(() => boxes[6].click());
    expect(onToggle).toHaveBeenLastCalledWith("p2", ["g5", "g6"], false);
  });

  it("changes the settings and keeps each within its range", () => {
    const onSettingsChange = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ onSettingsChange })} />));
    const input = (text: string) => [...host.querySelectorAll<HTMLLabelElement>(".gl-refine-settings label")].find((l) => l.textContent === text)!.querySelector("input")!;
    expect(input("Below zero").value).toBe(String(REFINE_DEFAULTS.belowZero));
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(input("Below zero"), "0.25");
      input("Below zero").dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSettingsChange).toHaveBeenLastCalledWith({ ...REFINE_DEFAULTS, belowZero: 0.25 });
    act(() => {
      setValue.call(input("Honing"), "7");
      input("Honing").dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSettingsChange).toHaveBeenLastCalledWith({ ...REFINE_DEFAULTS, hone: 1 });
  });

  it("draws no colour swatch when gates are shown without colour", () => {
    act(() => root.render(<RefineGatesModal {...props()} />));
    expect(host.querySelectorAll(".gl-refine-swatch")).toHaveLength(6);
    const ink = { coloured: false, lineWidth: DEFAULT_GATE_LINE_WIDTH, labelBackground: DEFAULT_GATE_LABEL_BACKGROUND, setColoured: () => undefined, setLineWidth: () => undefined, setLabelBackground: () => undefined };
    act(() => root.render(<GateInkContext.Provider value={ink}><RefineGatesModal {...props()} /></GateInkContext.Provider>));
    expect(host.querySelectorAll(".gl-refine-swatch")).toHaveLength(0);
  });

  it("applies to this tree by default, or to a new tree under the name typed", () => {
    const onApplyToChange = vi.fn(), onNewTreeNameChange = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ onApplyToChange, onNewTreeNameChange })} />));
    const choice = host.querySelector(".gl-apply-to-tree")!;
    expect(choice.textContent).toBe("Apply to:this treea new tree named");
    const [thisTree, newTree] = [...choice.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect([thisTree.checked, newTree.checked]).toEqual([true, false]);
    const name = choice.querySelector<HTMLInputElement>("input.gl-apply-to-tree-name")!;
    expect(name.value).toBe("Main refined");
    expect(host.textContent).toContain("Apply moves 3 gate(s), as one step that Undo takes back.");
    act(() => newTree.click());
    expect(onApplyToChange).toHaveBeenLastCalledWith("new");
    // Typing a name chooses a new tree.
    onApplyToChange.mockClear();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(name, "D1 barcodes");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onNewTreeNameChange).toHaveBeenLastCalledWith("D1 barcodes");
    expect(onApplyToChange).toHaveBeenLastCalledWith("new");
  });

  it("with a new tree, says what Apply does, and an empty or taken name disables Apply with the reason", () => {
    const onApply = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ applyTo: "new", newTreeName: " Main refined ", onApply })} />));
    expect(host.textContent).toContain("Apply copies this tree as Main refined, moves 3 gate(s) in the copy and makes the copy the current tree, as one step that Undo takes back.");
    expect(button("Apply").disabled).toBe(false);
    act(() => button("Apply").click());
    expect(onApply).toHaveBeenCalledTimes(1);

    act(() => root.render(<RefineGatesModal {...props({ applyTo: "new", newTreeName: "  ", onApply })} />));
    expect(button("Apply").disabled).toBe(true);
    expect(button("Apply").title).toBe("Name the new tree to apply.");
    expect(host.textContent).toContain("Name the new tree to apply.");

    act(() => root.render(<RefineGatesModal {...props({ applyTo: "new", newTreeName: "Sort", onApply })} />));
    expect(button("Apply").disabled).toBe(true);
    expect(host.textContent).toContain("A tree is already named Sort: choose another name for the new one.");

    // On this tree the name is not used.
    act(() => root.render(<RefineGatesModal {...props({ applyTo: "tree", newTreeName: "", onApply })} />));
    expect(button("Apply").disabled).toBe(false);
  });

  it("explains itself when the tree holds no barcode gate to refine", () => {
    const onCancel = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ groups: [], result: null, onCancel })} />));
    expect(host.textContent).toContain("This tree has no barcode gate to refine on D1.fcs");
    expect(host.querySelector("table")).toBeNull();
    act(() => button("Close").click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("a gate of a plane that no sample uses", () => {
  it("is listed under its plane with no tick, left as it is and the reason given", () => {
    const groups = props().groups.map((g, k) => (k === 0 ? { ...g, planes: [{ ...g.planes[0], unused: [{ id: "g7", name: "A+B+", color: "#777777" }] }, g.planes[1]] } : g));
    const withUnused: RefineTreeResult = {
      ...result,
      groups: result.groups.map((g, k) => (k === 0 ? { ...g, gates: [...g.gates, row("g7", { status: "kept", reason: "unused" })], planes: [{ ...g.planes[0], unused: ["g7"] }, g.planes[1]] } : g)),
    };
    act(() => root.render(<RefineGatesModal {...props({ groups, result: withUnused })} />));
    const unused = host.querySelector<HTMLElement>("tr.gl-refine-unused")!;
    expect(unused).not.toBeNull();
    expect(unused.querySelector("input")).toBeNull();
    expect([...unused.querySelectorAll("td")].map((td) => td.textContent?.trim())).toEqual(["A+B+", "no sample uses it: left as it is, the other gates kept off it"]);
    // Listed after the plane's other gates, before the next plane.
    const names = gateRows().map((cells) => cells[0]);
    expect(names.indexOf("A+B+")).toBe(names.indexOf("A+B-") + 1);
    // The plane's tick covers the gates it can refine only.
    const toggled: string[][] = [];
    act(() => root.render(<RefineGatesModal {...props({ groups, result: withUnused, onToggle: (_p, ids) => toggled.push(ids) })} />));
    act(() => host.querySelector<HTMLInputElement>("tr.gl-refine-plane-row input")!.click());
    expect(toggled).toEqual([["g1", "g2"]]);
  });
});

describe("the dialog's diagnostics", () => {
  const point = (stage: TracePoint["stage"], f1: number, outline: [number, number][], taken = true): TracePoint =>
    ({ stage, inside: 100, own: Math.round(100 * f1), f1, purity: f1, capture: f1, taken, outline });
  const moved: [number, number][] = [[0.2, 0], [1.2, 0], [1.2, 1], [0.2, 1]];
  const traced: RefineTreeResult = {
    ...result,
    groups: result.groups.map((g, k) => (k === 0 ? {
      ...g,
      gates: g.gates.map((r) => (r.gateId === "g1" ? { ...r, ownBefore: 1100, trace: [point("written", 0.8, square), point("coarse", 0.9, moved), point("fine", 0.92, moved), point("vertex", 0.91, moved, false)] } : r)),
      diagnostics: {
        separation: { from: -1, width: 0.05, counts: Array.from({ length: 60 }, (_, i) => (i === 10 ? 600 : i === 40 ? 4300 : 0)), threshold: 0.3, below: 600, events: 4900 },
        samples: [{ populationId: "s1", name: "D1", before: 600, after: 700 }, { populationId: "s2", name: "D2", before: 650, after: 690 }],
      },
    } : g)),
  };

  it("offer only Save diagnostics CSV…, no charts in the dialog", () => {
    act(() => root.render(<RefineGatesModal {...props({ result: traced })} />));
    expect(host.querySelector("section.gl-refine-diagnostics")).toBeNull();
    expect(host.querySelector("svg.gl-refine-trace")).toBeNull();
    // No host export: the button is there but off.
    const save = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save diagnostics CSV…")!;
    expect(save().disabled).toBe(true);
    const exported = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ result: traced, onExportDiagnostics: exported })} />));
    act(() => save().click());
    expect(exported).toHaveBeenCalledTimes(1);
    expect(host.querySelector("svg.gl-refine-trace")).toBeNull();
  });
});

describe("the dialog's Start, status bar and Cancel", () => {
  it("works nothing out until Start, shows the plane and step in progress, and cancels the run", () => {
    const onStart = vi.fn(), onStopRun = vi.fn();
    act(() => root.render(<RefineGatesModal {...props({ result: null, run: { status: "idle" }, onStart, onStopRun })} />));
    expect(host.textContent).toContain("Start works out where the ticked gates go: nothing is worked out until then.");
    expect(host.textContent).not.toContain("working…");
    act(() => host.querySelector<HTMLButtonElement>("button.gl-refine-start")!.click());
    expect(onStart).toHaveBeenCalledTimes(1);
    act(() => root.render(<RefineGatesModal {...props({ result: null, run: { status: "running", progress: { step: "honing", plane: { x: "b", y: "a" }, planeIndex: 0, planes: 2 } }, onStart, onStopRun })} />));
    const bar = host.querySelector<HTMLElement>(".gl-refine-run")!;
    expect(bar.getAttribute("role")).toBe("status");
    expect(bar.querySelector(".gl-refine-run-text")!.textContent).toBe("Plane 1 of 2, B by A: honing");
    expect(Number(bar.querySelector("progress")!.getAttribute("value"))).toBeGreaterThan(0);
    expect(host.querySelector<HTMLButtonElement>("button.gl-refine-start")!.disabled).toBe(true);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Cancel the run"]')!.click());
    expect(onStopRun).toHaveBeenCalledTimes(1);
    act(() => root.render(<RefineGatesModal {...props({ result: null, run: { status: "failed", message: "no column" }, onStart, onStopRun })} />));
    expect(host.querySelector(".gl-refine-run-text.is-failed")!.textContent).toBe("The run failed: no column");
  });
});
