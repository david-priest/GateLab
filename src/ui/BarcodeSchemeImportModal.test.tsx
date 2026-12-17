// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarcodeSchemeImportModal, qcOnlyTableOf, type BarcodeImportDraft } from "./BarcodeSchemeImportModal";
import { I18nProvider } from "./i18n";
import { buildBarcodeGating, parseBarcodeTable, previewQcChain, resolveBarcodeScheme, type BarcodeChannelLike, type BarcodePlane } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import type { CoreState } from "../store";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const CHANNELS: BarcodeChannelLike[] = [
  { key: "Event_length", pnn: "Event_length", marker: null },
  { key: "103Rh_DNA", pnn: "103Rh_DNA", marker: null },
  { key: "89Y_CD45", pnn: "89Y_CD45", marker: null },
  { key: "194Pt_CD45", pnn: "194Pt_CD45", marker: null },
  { key: "195Pt_CD45", pnn: "195Pt_CD45", marker: null },
];

function stateWith(): CoreState {
  return {
    gates: {},
    gate_order: [],
    populations: {
      root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["cells"], event_count: null, percent_of_parent: 100 },
      cells: { population_id: "cells", name: "CellsB", gate_refs: [], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
    },
    root_population_id: "root",
    active_population_id: "cells",
  } as unknown as CoreState;
}

function draftFor(text: string, planes: BarcodePlane[] | null = null): BarcodeImportDraft {
  return {
    fileName: "scheme.csv",
    table: parseBarcodeTable(text),
    planes,
    template: DEFAULT_BARCODE_TEMPLATE,
    templateLabel: "GateLab default",
    parentId: "cells",
    sampleId: "s1",
    qc: true,
    reuse: true,
    qcFitCoverage: 0.95,
  };
}

function mount(draft: BarcodeImportDraft, handlers: Partial<Parameters<typeof BarcodeSchemeImportModal>[0]> = {}) {
  const scheme = resolveBarcodeScheme(draft.table, CHANNELS, draft.planes ?? undefined);
  const props = {
    draft,
    scheme,
    channels: CHANNELS,
    state: stateWith(),
    canLearn: false,
    qcPreview: previewQcChain(draft.template.qc, CHANNELS),
    reusePreview: { reused: 4, created: 6 },
    onPlanesChange: vi.fn(),
    onParentChange: vi.fn(),
    onQcChange: vi.fn(),
    onReuseChange: vi.fn(),
    onQcFitCoverageChange: vi.fn(),
    onTemplateDefault: vi.fn(),
    onTemplateLearn: vi.fn(),
    onTemplateFile: vi.fn(),
    onDownloadTemplateCsv: vi.fn(),
    onCancel: vi.fn(),
    onImport: vi.fn(),
    ...handlers,
  };
  act(() => {
    root.render(<I18nProvider><BarcodeSchemeImportModal {...props} /></I18nProvider>);
  });
  return props;
}

const importButton = () => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Import")!;

describe("BarcodeSchemeImportModal", () => {
  it("summarises a clean scheme, lists the populations, and enables Import", () => {
    const props = mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    expect(host.textContent).toContain("2 sample(s), 3 barcode channel(s), 2 plane(s)");
    expect(host.textContent).toContain("Sample populations to create: 01, 02");
    expect(host.textContent).toContain("drawn against 103Rh_DNA");
    expect(importButton().disabled).toBe(false);
    act(() => importButton().click());
    expect(props.onImport).toHaveBeenCalledTimes(1);
    const select = host.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("cells");
  });

  it("offers a new tree beside Import, named after the scheme file, and an empty or taken name disables Import with the reason", () => {
    const text = "name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n";
    const onApplyToChange = vi.fn(), onNewTreeNameChange = vi.fn();
    const handlers = { treeNames: ["Main"], onApplyToChange, onNewTreeNameChange };
    mount({ ...draftFor(text), applyTo: "tree", newTreeName: "scheme" }, handlers);
    // The choice sits in its own row just above the dialog's buttons.
    const target = host.querySelector(".gl-barcode-import-target")!;
    expect(target.nextElementSibling?.classList.contains("gl-barcode-import-actions")).toBe(true);
    expect(target.textContent).toBe("Apply to:this treea new tree named");
    const [thisTree, newTree] = [...target.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect([thisTree.checked, newTree.checked]).toEqual([true, false]);
    expect(target.querySelector<HTMLInputElement>("input.gl-apply-to-tree-name")!.value).toBe("scheme");
    expect(importButton().disabled).toBe(false);
    act(() => newTree.click());
    expect(onApplyToChange).toHaveBeenLastCalledWith("new");

    mount({ ...draftFor(text), applyTo: "new", newTreeName: "scheme" }, handlers);
    expect(importButton().disabled).toBe(false);
    // The attach point and reuse do not apply to a tree of its own.
    expect((host.querySelector("select") as HTMLSelectElement).disabled).toBe(true);
    expect(host.textContent).toContain("A new tree takes the scheme under its own All events.");
    expect(host.querySelector<HTMLInputElement>(".gl-modal-field input[type=checkbox]")!.disabled).toBe(true);

    mount({ ...draftFor(text), applyTo: "new", newTreeName: " " }, handlers);
    expect(importButton().disabled).toBe(true);
    expect(host.querySelector(".gl-barcode-import-why")!.textContent).toBe("Name the new tree to apply.");

    mount({ ...draftFor(text), applyTo: "new", newTreeName: "Main" }, handlers);
    expect(importButton().disabled).toBe(true);
    expect(host.querySelector(".gl-barcode-import-why")!.textContent).toBe("A tree is already named Main: choose another name for the new one.");
  });

  it("offers no choice of tree without its callbacks", () => {
    mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    expect(host.querySelector(".gl-barcode-import-target")).toBeNull();
  });

  it("shows the table's problems and keeps Import disabled", () => {
    mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,1,0,0\n"));
    expect(host.textContent).toContain("share the same barcode combination");
    expect(importButton().disabled).toBe(true);
  });

  it("shows the template's QC chain read-only and names what it cannot place", () => {
    mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    // The test channel list has event length and DNA, so only the singlets gate can be placed.
    expect(host.textContent).toContain("QC chain: Cells = SingletsGate");
    expect(host.textContent).toContain("Cells / CenterGate: no channel matches Time.");
    expect(host.textContent).toContain("Live / Live: no channel matches Live.");
    // Nothing to tick: the chain is created when the scheme goes under All events.
    expect([...host.querySelectorAll("label")].some((l) => l.textContent?.startsWith("Create the QC populations"))).toBe(false);
    mount({ ...draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"), qc: false });
    expect(host.textContent).toContain("QC chain: not created: the scheme goes under");
  });

  it("marks the default's Gaussian gates as fitted to the central 95%, with no share to set", () => {
    const qcChannels: BarcodeChannelLike[] = ["Time", "Amplitude", "Center", "Offset", "Residual", "Width"].map((k) => ({ key: k, pnn: k, marker: null }));
    const draft = draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n");
    mount(draft, { qcPreview: previewQcChain(draft.template.qc, [...CHANNELS, ...qcChannels]) });
    expect(host.textContent).toContain("AmplitudeGate [fitted], CenterGate [fitted], OffsetGate [fitted], ResidualGate [fitted], WidthGate [fitted]");
    expect(host.textContent).toContain("each holding the central 95% of them");
    expect(host.textContent).toContain("Tweak any of them in the Gating tab after Import.");
    expect(host.querySelector("input[type=number]")).toBeNull();
    expect(importButton().disabled).toBe(false);
  });

  it("shows no fit setting when the QC chain has no fitted gate", () => {
    mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    expect(host.querySelector("input[type=number]")).toBeNull();
    expect(host.textContent).not.toContain("Each fitted gate holds the central");
  });

  it("offers to reuse existing gates and shows the count", () => {
    const props = mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    expect(host.textContent).toContain("Reuse gates this workspace already has, matched by name and channels: 4 reused, 6 to create");
    const box = Array.from(host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).find((b) =>
      b.parentElement?.textContent?.includes("Reuse gates"),
    )!;
    expect(box.checked).toBe(true);
    act(() => box.click());
    expect(props.onReuseChange).toHaveBeenCalledWith(false);
  });

  it("imports a hierarchy-only file without planes, and not when its populations are off", () => {
    const text = "# gate: Cells | rectangle | 89Y x 194Pt | asinh | x 0..1 | y 0..1\n# population: Cells = Cells\n";
    const props = mount(draftFor(text), {
      qcPreview: { populations: [{ name: "Cells", gates: [{ name: "Cells", x: "89Y_CD45", y: "194Pt_CD45" }] }], skipped: [], source: "file" },
    });
    expect(host.textContent).toContain("scheme.csv: a hierarchy of 1 population(s) and no sample table.");
    expect(host.textContent).toContain("Populations: Cells = Cells");
    expect(host.querySelector(".gl-barcode-planes")).toBeNull();
    expect(importButton().disabled).toBe(false);
    act(() => importButton().click());
    expect(props.onImport).toHaveBeenCalledTimes(1);
    mount({ ...draftFor(text), qc: false }, {
      qcPreview: { populations: [{ name: "Cells", gates: [{ name: "Cells", x: "89Y_CD45", y: "194Pt_CD45" }] }], skipped: [], source: "file" },
    });
    expect(importButton().disabled).toBe(true);
  });

  it("lists the planes read-only, proposed from the column order, with nothing to edit", () => {
    mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    expect(host.textContent).toContain("Planes (proposed from the column order)");
    expect(host.querySelectorAll(".gl-barcode-import-planes li")).toHaveLength(2);
    expect(host.querySelector(".gl-barcode-planes")).toBeNull();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Remove");
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Reset to proposed");
  });

  it("imports the QC populations alone when the barcode columns do not match the sample", () => {
    // 113In is not a channel of the sample: the barcode part has problems, the QC part has none.
    const text = "# gate: SingletsGate | rectangle | Event_length x 103Rh | linear, asinh | x 0..60 | y 1..8\n" +
      "# population: Cells = SingletsGate\n" +
      "name,89Y,113In,194Pt\nD1,1,0,0\nD2,0,1,0\n";
    const draft = { ...draftFor(text, [{ x: "89Y_CD45", y: "194Pt_CD45", xIsBarcode: false, yIsBarcode: false }]), qcTable: qcOnlyTableOf(text) };
    const qcScheme = resolveBarcodeScheme(draft.qcTable, CHANNELS);
    expect(qcScheme.problems).toEqual([]);
    const props = mount(draft, {
      qcPreview: { populations: [{ name: "Cells", gates: [{ name: "SingletsGate", x: "Event_length", y: "103Rh_DNA" }] }], skipped: [], source: "file" },
      qcOnlyProblems: qcScheme.problems,
      onImportQcOnly: vi.fn(),
    });
    expect(importButton().disabled).toBe(true);
    const qcOnly = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Import QC populations only")!;
    expect(qcOnly.disabled).toBe(false);
    act(() => qcOnly.click());
    expect(props.onImportQcOnly).toHaveBeenCalledTimes(1);
    expect(props.onImport).not.toHaveBeenCalled();

    const built = buildBarcodeGating(qcScheme, DEFAULT_BARCODE_TEMPLATE, 5, { qc: true, channels: CHANNELS as never });
    expect(Object.values(built.populations).map((p) => p.name).sort()).toEqual(["All Events", "Cells"].sort());
    expect(built.nPopulations).toBe(0);
  });

  it("reads the QC hierarchy alone: declarations above the header, their line numbers, the template's chain when none", () => {
    const declared = qcOnlyTableOf("\uFEFF# population: Cells = G1\n# gate: bad\nname,89Y\nD1,1\n# population: Late = G2\n");
    expect(declared.hierarchyOnly).toBe(true);
    expect(declared.rows).toEqual([]);
    expect(declared.populationDeclarations.map((p) => p.name)).toEqual(["Cells"]);
    expect(declared.problems).toHaveLength(1);
    expect(declared.problems[0]).toMatch(/^Line 2:/);
    const quoted = qcOnlyTableOf('"# population: Cells = G1"\nname,89Y\nD1,1\n');
    expect(quoted.populationDeclarations.map((p) => p.name)).toEqual(["Cells"]);
    const none = qcOnlyTableOf("name,89Y\nD1,1\n");
    expect(none.hierarchyOnly).toBe(true);
    expect(none.problems).toEqual([]);
  });

  it("offers no QC-only import without its callback, or for a hierarchy-only file", () => {
    mount(draftFor("name,89Y,194Pt,195Pt\n01,1,0,0\n02,0,1,0\n"));
    expect(Array.from(host.querySelectorAll("button")).some((b) => b.textContent === "Import QC populations only")).toBe(false);
  });
});
