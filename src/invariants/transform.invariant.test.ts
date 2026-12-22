// @vitest-environment jsdom
// transform.invariant.test.ts — section 2 of the compensation and transform invariant harness
// (David, 2026-12-15: "same goes for the transformation e.g. arcsinh 5 of cytof data"). The
// invariant: a gate is evaluated in exactly one transform, its recorded one, applied once to linear
// values; linear channels (Time, Event_length, Cell_length, File_number, scatter) are never
// arcsinh'd; the display, gating and export of the same gate agree.
//
// A case that holds on master is `it`; one that fails on master is `it.fails`, named by its defect
// id (compensation-inventory.md, or TI-n for one found here). Hosted transform cases are in
// compensation.hosted.invariant.test.ts. Synthetic data only (compTransformFixtures.ts).

import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  ASINH5, CYTOF_GATE_RECT, N_EVENTS, TOLERANCE,
  asinhColumn, bufferOf, counted, cytofFcsBytes, cytofStored, flowStored, insideRect, keyOf, maskIndices, openBytes,
  rectGate, treeOf, worstRelative, FLOW_CHANNELS, type Rect,
} from "./compTransformFixtures";
import { CYTOF_FCS, FLOW_FCS, chorusSource, cytofGate, eventsByName, gated } from "./harness";
import type { Sample } from "../engine/sample";
import { parseFcs } from "../engine/fcs";
import { transformFromSpec } from "../engine/sample";
import type { Gate } from "../engine/models";
import { exportPopulationFcs } from "../engine/fcsExport";
import { exportGatingML } from "../engine/gatingmlExport";
import { exportChorusExperiment } from "../engine/chorusExport";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import { templateFromWorkspace } from "../gatingTemplate";
import { importGatingOnto } from "../headless/headless";
import { saveWorkspace } from "../headless/saveWorkspace";
import { coreReducer, initialCoreState } from "../store";
import { fileGateTransforms } from "../gating/cytofGateTransforms";
import { keepLegacyTransforms } from "../gating/legacyTransformChange";

const C1 = cytofStored();
const openC1 = (bytes: Uint8Array = CYTOF_FCS) => openBytes(bytes);

/** A gate drawn in the app on a CyTOF file on master: display space, no recorded transform. */
function legacyCytofGate(s: Sample, cofactor = 5): Gate {
  const x = keyOf(s, "Pr141Di"), y = keyOf(s, "Nd142Di");
  return rectGate("Nd142_low", x, y, { x: [Math.asinh(20 / cofactor), Math.asinh(1000 / cofactor)], y: [Math.asinh(-1), Math.asinh(15 / cofactor)] }, { space: "display" }, "closed");
}

/**
 * `g` as the gating holds it after keepLegacyTransforms, the step App takes before a file's cofactor
 * or instrument changes (TI-1, TI-2): the gate records the transform the file reads it in now.
 */
function keptBeforeChange(s: Sample, g: Gate, change: string): Gate {
  const tree = treeOf([g]);
  const state = coreReducer(initialCoreState(), { type: "loadWorkspace", ...tree, active_population_id: tree.root_population_id, selected_gate_id: null });
  const kept = keepLegacyTransforms(state, [], ["C1"], [fileGateTransforms("C1", "C1.fcs", s)], change);
  expect(kept.gates).toEqual([g.name]);
  expect(kept.note).toContain(g.name);
  return kept.state.gates[g.gate_id];
}

/** Events inside a gate as the plot draws it: the drawn values against the gate's drawn outline. */
function drawnInside(s: Sample, g: Gate & { vertices: [number, number][] }): number[] {
  const xi = s.index(g.x_channel)!, yi = s.index(g.y_channel)!;
  const xs = s.displayColumn(xi), ys = s.displayColumn(yi);
  const vx = g.vertices.map((v) => s.gateToDisplay(g, g.x_channel, v[0]));
  const vy = g.vertices.map((v) => s.gateToDisplay(g, g.y_channel, v[1]));
  return insideRect(xs, ys, { x: [Math.min(...vx), Math.max(...vx)], y: [Math.min(...vy), Math.max(...vy)] }, "closed");
}

describe("transform invariant: linear channels are never arcsinh'd", () => {
  it("T2: CyTOF Time, Event_length, Cell_length and File_number, and flow FSC-A, SSC-A and Time, display and gate on their stored values", () => {
    const channels = [
      { name: "Time", desc: "" }, { name: "Event_length", desc: "" }, { name: "Cell_length", desc: "" }, { name: "File_number", desc: "" },
      { name: "In113Di", desc: "CD3" }, { name: "Pr141Di", desc: "CD4" }, { name: "Nd142Di", desc: "" },
    ];
    const stored = [C1[0], C1[1], C1[1].map((v) => v + 3), new Float32Array(N_EVENTS).fill(2), C1[2], C1[3], C1[4]];
    const s = openBytes(cytofFcsBytes({ stored, channels }));
    expect(s.instrument).toBe("cytof");
    for (const [k, name] of ["Time", "Event_length", "Cell_length", "File_number"].entries()) {
      const key = keyOf(s, name);
      expect(s.transformSpec(key)).toEqual({ kind: "identity" });
      expect(s.displayColumn(s.index(key)!)).toEqual(Float32Array.from(stored[k]));
      expect(s.gatingColumn(s.index(key)!)).toEqual(Float32Array.from(stored[k]));
    }
    const f = openBytes(FLOW_FCS);
    const fs = flowStored();
    for (const name of ["FSC-A", "SSC-A", "Time"]) {
      const key = keyOf(f, name);
      expect(f.transformSpec(key)).toEqual({ kind: "identity" });
      expect(f.displayColumn(f.index(key)!)).toEqual(fs[FLOW_CHANNELS.findIndex((c) => c.name === name)]);
    }
  });

  // Fixed by deciding the CyTOF linear channels on $PnN (sample.ts transform).
  it("T-D2: a CyTOF Time channel whose $PnS differs from its $PnN stays linear", () => {
    const channels = [{ name: "Time", desc: "acq_time" }, { name: "Event_length", desc: "" }, { name: "In113Di", desc: "CD3" }, { name: "Pr141Di", desc: "CD4" }, { name: "Nd142Di", desc: "" }];
    const s = openBytes(cytofFcsBytes({ stored: [C1[0], C1[1], C1[2], C1[3], C1[4]], channels }));
    const key = keyOf(s, "Time");
    expect(key).toBe("acq_time");
    expect(s.transformSpec(key)).toEqual({ kind: "identity" });
    expect(s.displayColumn(s.index(key)!)).toEqual(C1[0]);
  });
});

describe("transform invariant: one transform, the recorded one, applied once", () => {
  it("T-D6 / T3: transformSpec mirrors the display transform on every channel (flow D1, CyTOF C1 at cofactors 5 and 10)", () => {
    const flow = openBytes(FLOW_FCS);
    flow.applyFluorArcsinhKeys([keyOf(flow, "FL4-A")]);
    const c5 = openC1();
    const c10 = openC1();
    c10.setCytofCofactor(10);
    for (const s of [flow, c5, c10]) {
      for (const ch of s.channels) {
        const idx = s.index(ch.key)!;
        const t = transformFromSpec(s.transformSpec(ch.key));
        const raw = s.rawColumnData(idx);
        const mirrored = new Float32Array(raw.length);
        for (let i = 0; i < raw.length; i++) mirrored[i] = t.kind === "identity" ? raw[i] : t.forward(raw[i]);
        expect(mirrored, `${s.instrument} ${ch.key}`).toEqual(s.displayColumn(idx));
      }
    }
  });

  it("T27: a gate recorded in arcsinh 5 is evaluated on asinh(stored / 5), once, at the file's cofactor 5 and at cofactor 10", () => {
    const s = openC1();
    const g = cytofGate(s);
    const display = [asinhColumn(C1[3], 5), asinhColumn(C1[4], 5)];
    const inside = insideRect(display[0], display[1], CYTOF_GATE_RECT, "closed");
    const check = () => {
      const data = s.gateAssayData().forGate(g);
      expect(worstRelative([data.column(g.x_channel)!, data.column(g.y_channel)!], display)).toBeLessThanOrEqual(TOLERANCE);
      expect(counted(s, g)).toEqual(inside);
    };
    check();
    s.setCytofCofactor(10); // a cofactor on top of the recorded transform changes nothing
    check();
  });

  it("T27: a gate's drawn region equals its counted region, at the recorded cofactor and at another", () => {
    const s = openC1();
    const g = cytofGate(s) as Gate & { vertices: [number, number][] };
    expect(drawnInside(s, g)).toEqual(counted(s, g));
    s.setCytofCofactor(10);
    expect(drawnInside(s, g)).toEqual(counted(s, g));
    const legacy = legacyCytofGate(s, 10) as Gate & { vertices: [number, number][] };
    expect(drawnInside(s, legacy)).toEqual(counted(s, legacy));
  });

  // Fixed by keepLegacyTransforms (gating/legacyTransformChange.ts): before the change, the gate records the transform it is read in.
  it("TI-1: a cofactor change does not move a legacy CyTOF gate's membership (T7)", () => {
    const s = openC1();
    const g = legacyCytofGate(s);
    const before = counted(s, g);
    const kept = keptBeforeChange(s, g, "setting C1.fcs to cofactor 10");
    s.setCytofCofactor(10);
    expect(counted(s, kept)).toEqual(before);
  });

  // Fixed by keepLegacyTransforms (gating/legacyTransformChange.ts): before the change, the gate records the transform it is read in.
  it("TI-2: an instrument override does not move a legacy CyTOF gate's membership (T4)", () => {
    const s = openC1();
    const g = legacyCytofGate(s);
    const before = counted(s, g);
    const kept = keptBeforeChange(s, g, "switching C1.fcs to Flow");
    s.setInstrumentMode("flow");
    expect(counted(s, kept)).toEqual(before);
  });
});

describe("transform invariant: values already transformed", () => {
  it("T5: GateLab's display FCS export holds asinh(x / 5) of the metals, linear channels as stored, and says GATELAB_ASSAY=display", () => {
    const s = openC1();
    // Read as an FCS file: GateLab refuses to open it as a sample (T-D1).
    const r = parseFcs(bufferOf(exportPopulationFcs(s, null, "display")));
    expect(r.keywords.GATELAB_ASSAY).toBe("display");
    expect(worstRelative([2, 3, 4].map((i) => r.columns[i]), [2, 3, 4].map((i) => asinhColumn(C1[i], 5)))).toBeLessThanOrEqual(TOLERANCE);
    expect(r.columns[0]).toEqual(C1[0]);
  });

  // Fixed by recording each channel's transform in the display export and drawing the values as
  // stored on reopening (Sample constructor; decision 6, 2026-12-16). An export without the record is refused.
  it("T-D1: GateLab's display FCS export reopened is not arcsinh'd a second time", () => {
    const s = openC1();
    const r = openBytes(exportPopulationFcs(s, null, "display"));
    expect(r.storedDisplayCofactor).toBe(5);
    // Drawn and gated as stored, channel by channel; never asinh(asinh(x / 5) / 5).
    for (const ch of s.channels) {
      const i = r.index(ch.key)!, j = s.index(ch.key)!;
      expect(r.displayColumn(i), ch.key).toEqual(s.displayColumn(j));
      expect(r.gatingColumn(i), ch.key).toEqual(s.gatingColumn(j));
    }
    expect(worstRelative([r.displayColumn(r.index(keyOf(r, "Pr141Di"))!)], [asinhColumn(C1[3], 5)])).toBeLessThanOrEqual(TOLERANCE);
    // A gate recorded in display space holds the same events on the reopened file.
    const g = cytofGate(s);
    expect(counted(r, g)).toEqual(counted(s, g));
  });
});

describe("transform invariant: templates and imports keep linear channels linear", () => {
  /** A CyTOF workspace with legacy gates on Event_length (20-40, as #1036 reproduced) and on Time. */
  function cytofWorkspaceWithLinearGates() {
    const s = openC1();
    const el = keyOf(s, "Event_length"), time = keyOf(s, "Time"), cd4 = keyOf(s, "Pr141Di");
    const lengthGate = rectGate("Singlets", el, el, { x: [20, 40], y: [20, 40] }, { space: "display" }, "closed");
    const timeGate = rectGate("Early", time, cd4, { x: [0, 1200], y: [Math.asinh(-1), Math.asinh(500 / 5)] }, { space: "display" }, "closed");
    const tree = treeOf([lengthGate, timeGate]);
    const saved = saveWorkspace([{ gated: gated(s, tree, "C1.fcs"), bytes: CYTOF_FCS, name: "C1.fcs" }], { portable: false, renames: [], app: "GateLab test" });
    return { s, tree, saved, lengthGate, timeGate };
  }

  // Fixed by #1036: a template gives raw CyTOF channels the identity transform.
  it("T-D3: a template from a CyTOF workspace keeps Time and Event_length linear, and its gates hold the same events", () => {
    const { s, saved, tree } = cytofWorkspaceWithLinearGates();
    const before = eventsByName(s, tree);
    expect(before.P_Singlets.length).toBeGreaterThan(0);
    const template = templateFromWorkspace(JSON.parse(JSON.stringify({ ...saved.workspace, samples: saved.workspace.samples.map((x) => ({ ...x, instrumentMode: "cytof" })) })), bufferOf(CYTOF_FCS), "C1.fcs");
    for (const g of Object.values(template.tree.gates)) {
      for (const [ch, spec] of Object.entries(g.transforms ?? {})) {
        if (/^(Time|Event_length)$/.test(ch)) expect(spec, `${g.name} ${ch}`).toEqual({ kind: "identity" });
      }
    }
    expect(eventsByName(s, { ...tree, gates: template.tree.gates })).toEqual(before);
  });

  // Fixed by reading an arcsinh scale linear on the channels GateLab shows linear (barcodeScheme.ts linearOnLinearChannels).
  it("TI-3: a hierarchy CSV's 'display' scale on a Time x Event_length gate is refused, or read linear on both axes (T15)", () => {
    const s = openC1();
    const csv = "# gate: Early | rectangle | Time x Event_length | display | x 0..1200 | y 20..40\n# population: P_early = Early\n";
    const scheme = resolveBarcodeScheme(parseBarcodeTable(csv), s.channels);
    if (scheme.problems.length) {
      expect(scheme.problems.join(" ")).toMatch(/Time|Event_length/);
      return;
    }
    const built = buildBarcodeGating(scheme, { ...DEFAULT_BARCODE_TEMPLATE, qc: [] }, s.arcsinhCofactor, { qc: true, channels: s.channels });
    expect(eventsByName(s, built).P_early).toEqual(insideRect(C1[0], C1[1], { x: [0, 1200], y: [20, 40] }, "closed"));
  });

  // David, 2026-12-16 (decision 4, "Yes, all of it"): a transform a Gating-ML gate declares is
  // honoured, on Time and Event_length too; the channel is still shown linear.
  it("TI-4: a Gating-ML gate declaring arcsinh on Event_length or Time keeps it and holds the events inside its asinh(x / 5) bounds; the channel stays linear (T9)", () => {
    const src = openC1();
    const time = keyOf(src, "Time"), el = keyOf(src, "Event_length"), cd4 = keyOf(src, "Pr141Di");
    const singlets: Rect = { x: [Math.asinh(20 / 5), Math.asinh(40 / 5)], y: [Math.asinh(-1), Math.asinh(500 / 5)] };
    const early: Rect = { x: [Math.asinh(100 / 5), Math.asinh(600 / 5)], y: [Math.asinh(-1), Math.asinh(500 / 5)] };
    const gates = [
      rectGate("Singlets", el, cd4, singlets, { space: "display", transforms: { [el]: ASINH5, [cd4]: ASINH5 } }, "closed"),
      rectGate("Early", time, cd4, early, { space: "display", transforms: { [time]: ASINH5, [cd4]: ASINH5 } }, "closed"),
    ];
    const xml = exportGatingML({ ...treeOf(gates), sample: src, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
    const imported = importGatingOnto(openC1(), "C1.fcs", xml, "el.xml");
    const byName = Object.fromEntries(Object.values(imported.tree.gates).map((g) => [g.name, g]));
    expect(byName.Singlets.transforms?.[el]).toEqual(ASINH5);
    expect(byName.Early.transforms?.[time]).toEqual(ASINH5);
    const events = eventsByName(imported.sample, imported.tree);
    const cd4Display = asinhColumn(C1[3], 5);
    expect(events.P_Singlets).toEqual(insideRect(asinhColumn(C1[1], 5), cd4Display, singlets, "closed"));
    expect(events.P_Early).toEqual(insideRect(asinhColumn(C1[0], 5), cd4Display, early, "closed"));
    expect(events.P_Singlets.length).toBeGreaterThan(0);
    expect(events.P_Early.length).toBeGreaterThan(0);
    // The display of the channels stays linear: drawn on the stored values.
    for (const [k, key] of [[0, time], [1, el]] as const) {
      expect(imported.sample.transformSpec(key)).toEqual({ kind: "identity" });
      expect(imported.sample.displayColumn(imported.sample.index(key)!)).toEqual(Float32Array.from(C1[k]));
    }
  });

  it("TI-4: on a Time channel keyed by its $PnS (acq_time, decided linear by $PnN since T-D2), a declared arcsinh is kept and the display stays linear", () => {
    const channels = [{ name: "Time", desc: "acq_time" }, { name: "Event_length", desc: "" }, { name: "In113Di", desc: "CD3" }, { name: "Pr141Di", desc: "CD4" }, { name: "Nd142Di", desc: "" }];
    const bytes = cytofFcsBytes({ stored: [C1[0], C1[1], C1[2], C1[3], C1[4]], channels });
    const src = openBytes(bytes);
    const time = keyOf(src, "Time"), cd4 = keyOf(src, "Pr141Di");
    expect(time).toBe("acq_time");
    const early: Rect = { x: [Math.asinh(100 / 5), Math.asinh(600 / 5)], y: [Math.asinh(-1), Math.asinh(500 / 5)] };
    const g = rectGate("Early", time, cd4, early, { space: "display", transforms: { [time]: ASINH5, [cd4]: ASINH5 } }, "closed");
    const xml = exportGatingML({ ...treeOf([g]), sample: src, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
    const imported = importGatingOnto(openBytes(bytes), "C1.fcs", xml, "time.xml");
    expect(Object.values(imported.tree.gates)[0].transforms?.[time]).toEqual(ASINH5);
    expect(eventsByName(imported.sample, imported.tree).P_Early).toEqual(insideRect(asinhColumn(C1[0], 5), asinhColumn(C1[3], 5), early, "closed"));
    expect(imported.sample.transformSpec(time)).toEqual({ kind: "identity" });
    expect(imported.sample.displayColumn(imported.sample.index(time)!)).toEqual(Float32Array.from(C1[0]));
  });
});

describe("transform invariant: display, gating and export agree", () => {
  it("T11: a legacy CyTOF gate exported to Gating-ML (at cofactor 5, and from a file at cofactor 10) imports with the same events", () => {
    for (const cofactor of [5, 10]) {
      const s = openC1();
      s.setCytofCofactor(cofactor);
      const g = legacyCytofGate(s, cofactor);
      const tree = treeOf([g]);
      const before = eventsByName(s, tree);
      const xml = exportGatingML({ ...tree, sample: s, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
      const imported = importGatingOnto(openC1(), "C1.fcs", xml, "legacy.xml");
      // Since #1042 (COMP-2) the import keeps the file's own cofactor; each imported gate carries the
      // transform it was written in, so the events are the same either way.
      expect(imported.sample.arcsinhCofactor).toBe(openC1().arcsinhCofactor);
      expect(eventsByName(imported.sample, imported.tree)).toEqual(before);
    }
  });

  // Fixed by writing a gate's unrecorded axes through the file's gating transform (chorusExport unrecordedTransform), and leaving it out, named, without one.
  it("T-D4: FACSChorus export of a legacy CyTOF gate writes its vertices as raw values, 5 sinh(v)", () => {
    const s = openC1();
    const x = keyOf(s, "Pr141Di"), y = keyOf(s, "Nd142Di");
    const vertices: [number, number][] = [[2, 0.2], [5, 0.2], [5, 1.5], [2, 1.5]];
    const g = { gate_id: "poly", name: "CD4_poly", gate_type: "polygon", x_channel: x, y_channel: y, vertices, color: "#377eb8", label_offset: null, space: "display" } as Gate;
    const tree = treeOf([g]);
    const input = {
      source: chorusSource(), channels: s.channels.map((c) => ({ key: c.key, pnn: c.pnn })), keywords: s.fcs.keywords,
      gates: tree.gates, populations: tree.populations, root_population_id: tree.root_population_id,
    };
    // Without the file's reading, the gate is left out by name, never written as raw.
    const refused = exportChorusExperiment(input);
    expect(refused.written).toBe(0);
    expect(refused.skipped.map((k) => k.why).join(" ")).toMatch(/CD4_poly/);
    const out = exportChorusExperiment({ ...input, unrecordedTransform: (ch: string) => (s.gatingSpace === "raw" ? { kind: "identity" as const } : s.transformSpec(ch)) });
    const doc = JSON.parse(strFromU8(unzipSync(out.bytes)["experiment.json"])) as { experiment: { panels: { analysis: { gates: { name: string; vertices?: { x: number; y: number }[] }[] } }[] } };
    const written = doc.experiment.panels[0].analysis.gates.find((w) => w.name === "CD4_poly");
    expect(written?.vertices?.length).toBeGreaterThanOrEqual(4);
    const want = vertices.map(([vx, vy]) => [5 * Math.sinh(vx), 5 * Math.sinh(vy)]);
    for (const [vx, vy] of want) {
      expect(written!.vertices!.some((p) => Math.abs(p.x - vx) < 1e-6 * Math.max(1, vx) && Math.abs(p.y - vy) < 1e-6 * Math.max(1, Math.abs(vy)))).toBe(true);
    }
  });

  it("T27: a recorded gate's mask equals its region on the expected values, by event index", () => {
    const s = openC1();
    const g = cytofGate(s);
    const display = [asinhColumn(C1[3], 5), asinhColumn(C1[4], 5)];
    const mask = s.gateAssayData().forGate(g);
    expect(maskIndices(Uint8Array.from({ length: N_EVENTS }, (_, i) => {
      const xv = mask.column(g.x_channel)![i], yv = mask.column(g.y_channel)![i];
      return xv >= CYTOF_GATE_RECT.x[0] && xv <= CYTOF_GATE_RECT.x[1] && yv >= CYTOF_GATE_RECT.y[0] && yv <= CYTOF_GATE_RECT.y[1] ? 1 : 0;
    }))).toEqual(insideRect(display[0], display[1], CYTOF_GATE_RECT, "closed"));
  });
});
