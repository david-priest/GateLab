// @vitest-environment jsdom
// compensation.invariant.test.ts — section 1 of the compensation and transform invariant harness
// (David, 2026-12-15). For each path that sets or carries compensation and runs without a browser,
// the values the engine gates on are the stored values compensated exactly once when compensation
// is on, and the stored values when it is off; the sample's recorded state says which. Where
// GateLab cannot tell whether its input is already compensated, the expected behaviour is a refusal
// naming the evidence.
//
// A case that holds on master is `it`; one that fails on master is `it.fails`, its name carrying
// the defect id (compensation-inventory.md, or CI-n for one found here). Path ids (C1 ...) are the
// inventory's. Synthetic data only (compTransformFixtures.ts).

import { describe, expect, it } from "vitest";
import {
  FLOW_DETECTORS, FLOW_SPILLOVER, WORKSPACE_SPILLOVER, FLOW_GATE_RECT, CYTOF_GATE_RECT,
  applyProfile, asinhColumn, bufferOf, compensateOnce, cytofCompensated, cytofProfile, flowFcsBytes, flowProfile,
  insideRect, invert, keyOf, linearColumns, openBytes, rectGate, spilloverKeyword, stateOf, treeOf, withDetectors, worstRelative,
} from "./compTransformFixtures";
import {
  COMP_M1, COMP_WS, CYTOF_COMP, CYTOF_FCS, CYTOF_STORED, FLOW_FCS, STORED, STORED_DET, chorusSource, eventsByName,
  expectCytofGatesOn, expectFlowGatesOn, flowGate, openFlow, reopen, savedV2, v3Bound,
} from "./harness";
import { packWorkspaceReference } from "../engine/workspace";
import { exportPopulationFcs } from "../engine/fcsExport";
import { exportGatingML } from "../engine/gatingmlExport";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { exportChorusExperiment } from "../engine/chorusExport";
import { chorusToGatingML, readChorusExperiment } from "../engine/chorusExperiment";
import { divaToGatingML } from "../engine/divaWorkspace";
import { fcsDeclaresCompensation, gatingMLImportOptionsFor, importGatingML, resolveGatingMLCompensation } from "../engine/gatingml";
import { buildBarcodeGating, parseBarcodeTable, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "../engine/barcodeTemplate";
import { packWorkspaceV3Reference } from "../engine/workspaceV3";
import { buildGatingTemplate, templateCompensationFor, templateFromWorkspace } from "../gatingTemplate";
import { importGatingOnto, type GatingTree } from "../headless/headless";
import { openWorkspace } from "../headless/workspace";
import { applyChorusRecordingCompensation } from "../chorusRecordingCompensation";

// ── Flow: the file and its switch ────────────────────────────────────────────────────────────

describe("compensation invariant: an FCS file and its switch (flow, M1 matrix)", () => {
  it("C1: opens on Original, gating on the stored values, the file's matrix available and not applied", () => {
    const s = openFlow();
    expect(stateOf(s)).toMatchObject({ activeLayer: "original", compensationEnabled: false, layer: null, spilloverOrigin: "fcs", instrument: "flow" });
    expectFlowGatesOn(s, STORED_DET);
  });

  it("C4: Compensated gates on the stored values x inverse(M1), once; scatter and Time stay stored", () => {
    const s = openFlow();
    s.setCompensation(true);
    expect(stateOf(s)).toMatchObject({ activeLayer: "compensated", compensationEnabled: true, layer: "legacy-embedded-fcs", spilloverOrigin: "fcs" });
    expectFlowGatesOn(s, COMP_M1);
  });

  it("C4: toggled on, off, on and off, each Compensated is compensated once and each Original is the stored values", () => {
    const s = openFlow();
    for (let round = 0; round < 2; round++) {
      s.setCompensation(true);
      s.setCompensation(true); // asked twice: no second layer
      expectFlowGatesOn(s, COMP_M1);
      s.setCompensation(false);
      expect(linearColumns(s, FLOW_DETECTORS)).toEqual(STORED_DET);
      expectFlowGatesOn(s, STORED_DET);
    }
  });

  it("C1: a workspace matrix installed over the file's compensates once, with that matrix, and says so", () => {
    const s = openFlow();
    s.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: WORKSPACE_SPILLOVER }, "Workspace matrix", { replaceEmbedded: true });
    s.setCompensation(true);
    expect(stateOf(s)).toMatchObject({ compensationEnabled: true, layer: "legacy-embedded-fcs", spilloverOrigin: "external" });
    expectFlowGatesOn(s, COMP_WS);
  });

  it("C13: re-applying the file's $SPILLOVER after a workspace matrix compensates once, with the matrix the sample records", () => {
    const s = openFlow();
    s.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: WORKSPACE_SPILLOVER }, "Workspace matrix", { replaceEmbedded: true });
    s.setCompensation(true);
    // Gates written under the file's own matrix (compensation-ref="FCS"), imported onto it.
    const own = openFlow();
    own.setCompensation(true);
    const xml = exportGatingML({ ...treeOf([flowGate(own)]), sample: own, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
    // Refused (the strategy names another matrix than the one in force), or compensated once with
    // the matrix it declares; never the two stacked.
    let refusal = "";
    let sample = s;
    try {
      sample = importGatingOnto(s, "D1.fcs", xml, "own.xml").sample;
    } catch (e) {
      refusal = String(e);
    }
    if (refusal) {
      expect(refusal).toMatch(/spillover matrix/);
      expect(stateOf(s)).toMatchObject({ compensationEnabled: true, spilloverOrigin: "external" });
      expectFlowGatesOn(s, COMP_WS);
    } else {
      expect(sample.compensationEnabled).toBe(true);
      expectFlowGatesOn(sample, COMP_M1);
    }
  });

  // Fixed: Sample.setCompensation throws when the file has a matrix it cannot be compensated with; the workspace open names the file (C-D3).
  it("C-D3: a request to compensate that cannot be honoured (a file with a matrix, no longer read as flow) says so", () => {
    const s = openFlow();
    s.setInstrumentMode("cytof");
    expect(() => s.setCompensation(true)).toThrow(/compensat/i);
  });

  it("CI-1: an instrument-mode round trip (C5) puts the file back on its compensated layer, or refuses", () => {
    const s = openFlow();
    s.setCompensation(true);
    let refused = false;
    try {
      s.setInstrumentMode("cytof");
      s.setInstrumentMode("auto");
    } catch {
      refused = true;
    }
    if (!refused) expect(stateOf(s)).toMatchObject({ compensationEnabled: true, layer: "legacy-embedded-fcs" });
    expectFlowGatesOn(s, COMP_M1);
  });
});

// ── Flow: workspaces, Revert, portable copies ────────────────────────────────────────────────

describe("compensation invariant: workspaces (flow)", () => {
  it("C7: a version 2 workspace saved compensated reopens compensated once, and records compensationOn", async () => {
    const s = openFlow();
    s.setCompensation(true);
    const saved = savedV2(s, FLOW_FCS);
    expect(saved.workspace.samples[0].compensationOn).toBe(true);
    const r = await reopen(saved.bytes, FLOW_FCS);
    expect(stateOf(r)).toMatchObject({ compensationEnabled: true, layer: "legacy-embedded-fcs", spilloverOrigin: "fcs" });
    expectFlowGatesOn(r, COMP_M1);
  });

  it("C7: a version 2 workspace with its own matrix reopens compensated once with that matrix", async () => {
    const s = openFlow();
    s.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: WORKSPACE_SPILLOVER }, "M2 matrix", { replaceEmbedded: true });
    s.setCompensation(true);
    const saved = savedV2(s, FLOW_FCS);
    expect(saved.workspace.samples[0].externalSpillover?.label).toBe("M2 matrix");
    const r = await reopen(saved.bytes, FLOW_FCS);
    expect(stateOf(r)).toMatchObject({ compensationEnabled: true, spilloverOrigin: "external" });
    expectFlowGatesOn(r, COMP_WS);
  });

  it("C7: a version 2 workspace saved on Original reopens on the stored values", async () => {
    const saved = savedV2(openFlow(), FLOW_FCS);
    expect(saved.workspace.samples[0].compensationOn).toBe(false);
    const r = await reopen(saved.bytes, FLOW_FCS);
    expect(stateOf(r)).toMatchObject({ compensationEnabled: false, activeLayer: "original" });
    expectFlowGatesOn(r, STORED_DET);
  });

  it("C12: the headless reader refuses a version 2 workspace saved compensated whose file can no longer be compensated (C-D3's case, headless)", async () => {
    const s = openFlow();
    s.setCompensation(true);
    const saved = savedV2(s, FLOW_FCS);
    // The same file without its matrix: the workspace asks for compensation the file cannot give.
    const bare = flowFcsBytes({ spillover: null });
    await expect(reopen(saved.bytes, bare)).rejects.toThrow(/compensat/i);
  });

  // David, 2026-12-16 (decision 5): a version 2 workspace saved compensated over a file with a
  // matrix it cannot be compensated with (C-D3) opens it uncompensated, and the headless reader's
  // notes say so in one line, naming the file and the reason.
  it("C-D3 (headless open): the file opens on its stored values, and one note names the file and the reason", async () => {
    const s = openFlow();
    s.setCompensation(true);
    const { workspace } = savedV2(s, FLOW_FCS);
    const bytes = packWorkspaceReference({ ...workspace, samples: workspace.samples.map((w) => ({ ...w, compensationOn: true, instrumentMode: "cytof" as const })) });
    const [opened] = await openWorkspace(bytes, "ws.gatelab", [{ name: "D1.fcs", path: "D1.fcs", bytes: FLOW_FCS }]);
    expect(opened.notes.filter((n) => n.includes("opens uncompensated"))).toEqual([
      "D1.fcs was saved compensated and opens uncompensated, so its gates count the stored values: " +
        "The spillover matrix applies to flow data, and this file is read as CyTOF (chosen by hand), so it was not compensated.",
    ]);
    expect(stateOf(opened.sample)).toMatchObject({ activeLayer: "original", compensationEnabled: false });
  });

  // Since #1031 the headless reader computes a profile layer kept by reference on opening; it was
  // refused before. The invariant holds either way: the values gated on are compensated once.
  it("C8: a version 3 workspace gated on a profile layer kept by reference reopens headless on that layer, compensated once", async () => {
    const s = openFlow();
    const profile = await flowProfile();
    const [applied] = (await applyProfile(profile, [s])).targets;
    const ws = v3Bound(openFlow(), FLOW_FCS, applied.binding, "compensated", treeOf([flowGate(s)]), "D1.fcs", profile);
    const reopened = await reopen(packWorkspaceV3Reference(ws), FLOW_FCS);
    expect(stateOf(reopened)).toMatchObject({ activeLayer: "compensated", compensationEnabled: true, layer: "profile", profileId: profile.profileId });
    expectFlowGatesOn(reopened, COMP_M1);
  });

  it("C10: Revert after Apply reopens the checkpoint taken before it on the stored values; one taken compensated, compensated once", async () => {
    const s = openFlow();
    const before = savedV2(s, FLOW_FCS);
    await applyProfile(await flowProfile(), [s]);
    expectFlowGatesOn(s, COMP_M1);
    const reverted = await reopen(before.bytes, FLOW_FCS);
    expect(stateOf(reverted)).toMatchObject({ activeLayer: "original", compensationEnabled: false });
    expectFlowGatesOn(reverted, STORED_DET);

    const switched = openFlow();
    switched.setCompensation(true);
    const afterSwitch = savedV2(switched, FLOW_FCS);
    switched.setCompensation(false);
    const back = await reopen(afterSwitch.bytes, FLOW_FCS);
    expectFlowGatesOn(back, COMP_M1);
  });
});

// ── Flow: imports, templates, exports ────────────────────────────────────────────────────────

describe("compensation invariant: imports and templates (flow)", () => {
  it("C13: Gating-ML written compensated imports onto the opened file compensated once; written on Original, on Original", () => {
    const on = openFlow();
    on.setCompensation(true);
    const xmlOn = exportGatingML({ ...treeOf([flowGate(on)]), sample: on, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
    const a = importGatingOnto(openFlow(), "D1.fcs", xmlOn, "on.xml");
    expect(stateOf(a.sample)).toMatchObject({ compensationEnabled: true, spilloverOrigin: "fcs" });
    expectFlowGatesOn(a.sample, COMP_M1);

    const off = openFlow();
    const xmlOff = exportGatingML({ ...treeOf([flowGate(off)]), sample: off, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
    const fresh = openFlow();
    fresh.setCompensation(true);
    const b = importGatingOnto(fresh, "D1.fcs", xmlOff, "off.xml");
    expect(stateOf(b.sample)).toMatchObject({ compensationEnabled: false });
    expectFlowGatesOn(b.sample, STORED_DET);
  });

  it("C14: a FlowJo workspace compensated with its own matrix imports compensated once with that matrix", () => {
    const src = openFlow();
    src.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: WORKSPACE_SPILLOVER }, "M2 matrix", { replaceEmbedded: true });
    src.setCompensation(true);
    const tree = treeOf([flowGate(src)]);
    const { xml } = exportFlowJoWorkspace({ samples: [{ sample: src, fileName: "D1.fcs", ...tree }], groups: [{ name: "treated", fileNames: ["D1.fcs"] }], now: new Date(0) });
    const g = importGatingOnto(openFlow(), "D1.fcs", xml, "ws.wsp");
    expect(stateOf(g.sample)).toMatchObject({ compensationEnabled: true, spilloverOrigin: "external" });
    expectFlowGatesOn(g.sample, COMP_WS);
  });

  it("C16: a FACSDiva tube's compensation is applied once (the tube stores the inverse)", () => {
    // Diva stores per parameter the coefficients of the compensated value: coef[p][j] = inv(M1)[j][p].
    const inv = invert(FLOW_SPILLOVER);
    const params = FLOW_DETECTORS.map((p, k) => `<parameter name="${p}"><compensation>${FLOW_DETECTORS.map((_, j) => `<compensation_coefficient>${inv[j][k]}</compensation_coefficient>`).join("")}</compensation></parameter>`).join("");
    const r = FLOW_GATE_RECT;
    const region = `<region name="r" xparm="FL2-A" yparm="FL3-A" type="RECTANGLE_REGION"><points>${[[r.x[0], r.y[0]], [r.x[1], r.y[0]], [r.x[1], r.y[1]], [r.x[0], r.y[1]]].map(([x, y]) => `<point x="${x}" y="${y}" />`).join("")}</points></region>`;
    const all = `<gate fullname="All Events" type="EventSource_Classifier"><name>All Events</name><num_events>240</num_events></gate>`;
    const gate = `<gate fullname="All Events\\CD4_CD8" type="Region_Classifier"><name>CD4_CD8</name><parent>All Events</parent><num_events>10</num_events><is_x_parameter_log>false</is_x_parameter_log><is_y_parameter_log>false</is_y_parameter_log><is_x_parameter_scaled>false</is_x_parameter_scaled><is_y_parameter_scaled>false</is_y_parameter_scaled><x_parameter_scale_value>0</x_parameter_scale_value><y_parameter_scale_value>0</y_parameter_scale_value>${region}</gate>`;
    const xml = `<bdfacs version="Version 9.1.2"><experiment name="Synth"><acquisition_worksheets name="Global Worksheets"><worksheet_template name="Sheet1"><gates>${all}</gates></worksheet_template></acquisition_worksheets><specimen name="Specimen_001"><tube name="Tube_001"><data_filename>D1.fcs</data_filename><instrument_settings><compensation_enabled>true</compensation_enabled>${params}</instrument_settings><gates>${all}${gate}</gates></tube></specimen></experiment></bdfacs>`;
    const conv = divaToGatingML(xml, 1);
    // The tube's file, without a $SPILLOVER of its own; the import installs the tube's matrix, as the app's does.
    const s = openFlow(flowFcsBytes({ spillover: null }));
    const preview = conv.spillover ? s.externalSpilloverPreview(conv.spillover.matrix).display : null;
    const res = importGatingML(conv.gatingMl, s.channelNames(), Object.fromEntries(s.channels.map((c) => [c.pnn, c.key])), "flow", gatingMLImportOptionsFor(s, preview));
    const resolved = resolveGatingMLCompensation(res.compensation, res.compensation_refs, true, preview);
    expect(resolved.target).toBe(true);
    s.installExternalSpillover(conv.spillover!.matrix, conv.spillover!.name);
    s.setCompensation(true);
    expect(stateOf(s)).toMatchObject({ compensationEnabled: true, spilloverOrigin: "external" });
    expectFlowGatesOn(s, COMP_M1);
    const tree: GatingTree = { gates: res.gates, gate_order: res.gate_order, populations: res.populations, root_population_id: res.root_population_id };
    expect(eventsByName(s, tree).CD4_CD8).toEqual(insideRect(COMP_M1[1], COMP_M1[2], FLOW_GATE_RECT, "closed"));
  });

  // Fixed: importChorusRecordings sets compensation through applyChorusRecordingCompensation, which refuses beside a profile layer (C-D2).
  it("C-D2: the FACSChorus recordings import onto a file on a profile layer refuses, and the file stays on its layer", async () => {
    const s = openFlow();
    await applyProfile(await flowProfile(), [s]); // "Enable matrix editing": the file's own matrix as a profile
    expectFlowGatesOn(s, COMP_M1);
    const src = openFlow();
    const tree = treeOf([flowGate(src)]);
    const cef = exportChorusExperiment({
      source: chorusSource(), channels: src.channels.map((c) => ({ key: c.key, pnn: c.pnn })), keywords: src.fcs.keywords,
      gates: tree.gates, populations: tree.populations, root_population_id: tree.root_population_id,
    });
    const conv = chorusToGatingML(readChorusExperiment(cef.bytes), 0, { keywords: s.fcs.keywords });
    // The steps of App.tsx importChorusRecordings for one file.
    let refused = false;
    try {
      const pnn = Object.fromEntries(s.channels.map((c) => [c.pnn, c.key]));
      const res = importGatingML(conv.gatingMl, s.channels.map((c) => c.key), pnn, s.instrument, gatingMLImportOptionsFor(s));
      const comp = resolveGatingMLCompensation(res.compensation, res.compensation_refs, s.instrument === "flow", s.spillover ?? null, { fcsHasSpillover: fcsDeclaresCompensation(s.fcs) });
      applyChorusRecordingCompensation([{ sample: s, name: "D1.fcs", target: comp.target }]);
    } catch (e) {
      refused = /profile/i.test(String(e));
    }
    expect(refused || stateOf(s).layer === "profile").toBe(true);
    expectFlowGatesOn(s, COMP_M1);
  });

  it("C17: a template from the compensated open file compensates the file it is applied to, once", () => {
    const src = openFlow();
    src.setCompensation(true);
    const template = buildGatingTemplate({ tree: { ...treeOf([flowGate(src)]), name: "Strategy" }, sample: src, globalScales: {}, app: "GateLab test", workspaceId: null, fileName: "D1.fcs", files: 1 });
    expect(template.compensation).toMatchObject({ enabled: true, origin: "fcs" });
    const target = openFlow();
    const plan = templateCompensationFor(template, target);
    expect(plan.target).toBe(true);
    target.setCompensation(plan.target!);
    expectFlowGatesOn(target, COMP_M1);
  });

  // Fixed: templateFromWorkspace reads a version 3 sample's assay.activeLayer and compensatedLayer.profileId (C-D1).
  it("C-D1: a version 3 workspace read as a template carries its compensation, and applying it keeps the file compensated", async () => {
    const s = openFlow();
    const profile = await flowProfile();
    const [applied] = (await applyProfile(profile, [s])).targets;
    const ws = v3Bound(s, FLOW_FCS, applied.binding, "compensated", treeOf([flowGate(s)]), "D1.fcs", profile);
    const template = templateFromWorkspace(JSON.parse(JSON.stringify(ws)), bufferOf(FLOW_FCS), "D1.fcs");
    const target = openFlow();
    await applyProfile(await flowProfile(), [target]);
    const plan = templateCompensationFor(template, target);
    if (plan.target === false) target.setCompensation(false); // as the import's viewed-file step does (App.tsx:7040)
    expect(template.compensation?.enabled).toBe(true);
    expectFlowGatesOn(target, COMP_M1);
  });
});

describe("compensation invariant: values already compensated (flow)", () => {
  it("C35: GateLab's Compensated FCS export holds the values compensated once, says so in GATELAB_ASSAY, and carries no $SPILLOVER", () => {
    const s = openFlow();
    s.setCompensation(true);
    const bytes = exportPopulationFcs(s, null, "compensated");
    const r = openFlow(bytes);
    expect(r.fcs.keywords.GATELAB_ASSAY).toBe("compensated");
    expect(r.spillover).toBeNull();
    expectFlowGatesOn(r, COMP_M1);
    // No matrix to stack, and turning compensation on is refused, naming the keyword
    // (Sample.storedCompensation; until then it did nothing).
    expect(() => r.setCompensation(true)).toThrow(/GATELAB_ASSAY/);
    expectFlowGatesOn(r, COMP_M1);
  });

  // Fixed: Sample.storedCompensation reads GATELAB_ASSAY on open; Apply and the Sample refuse.
  it("C-D4: a matrix applied to GateLab's Compensated FCS export reopened is refused, naming GATELAB_ASSAY", async () => {
    const s = openFlow();
    s.setCompensation(true);
    const r = openFlow(exportPopulationFcs(s, null, "compensated"));
    expect(stateOf(r)).toMatchObject({ activeLayer: "original", compensationEnabled: false, storedCompensated: "GATELAB_ASSAY" });
    let refusal = "";
    try {
      await applyProfile(await flowProfile(), [r]);
    } catch (e) {
      refusal = String(e);
    }
    expect(refusal).toMatch(/GATELAB_ASSAY/);
    expect(refusal).toMatch(/already compensated[\s\S]*; compensating them again is refused/);
    expect(stateOf(r)).toMatchObject({ compensationEnabled: false, layer: null });
    expectFlowGatesOn(r, COMP_M1);
    // Nor installed as a matrix over them.
    expect(() => r.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: FLOW_SPILLOVER }, "M1 matrix", { replaceEmbedded: true }))
      .toThrow(/GATELAB_ASSAY/);
    expectFlowGatesOn(r, COMP_M1);
  });

  // GateLabR's gatelabWriteWorkspace() writes a compensated assay "as drawn, compensation off",
  // with the keyword GATELABR_COMPENSATED_VALUES. A file carrying it and a $SPILLOVER as well.
  const rCompensatedFcs = () => flowFcsBytes({
    stored: withDetectors(STORED, COMP_M1),
    keywords: [["GATELABR_COMPENSATED_VALUES", "compensated: the assay `compcounts`, written as drawn, compensation off"]],
  });

  // Fixed: Sample.storedCompensation reads GATELABR_COMPENSATED_VALUES on open; setCompensation refuses.
  it("CI-2: compensation turned on over an FCS carrying GATELABR_COMPENSATED_VALUES is refused, naming the keyword", () => {
    const r = openFlow(rCompensatedFcs());
    expect(r.spillover).not.toBeNull();
    expect(stateOf(r)).toMatchObject({ activeLayer: "original", storedCompensated: "GATELABR_COMPENSATED_VALUES" });
    let refusal = "";
    try {
      r.setCompensation(true);
    } catch (e) {
      refusal = String(e);
    }
    expect(refusal).toMatch(/GATELABR_COMPENSATED_VALUES/);
    expect(refusal).toMatch(/already compensated[\s\S]*; compensating them again is refused/);
    expect(r.compensationEnabled).toBe(false);
    expectFlowGatesOn(r, COMP_M1);
  });

  // Fixed: the headless reader does not compensate a file Sample.storedCompensation marks; since
  // David's decision 7 (2026-12-16) such a workspace opens as stored, with a warning, not refused.
  it("CI-3: a workspace that compensates a file carrying GATELABR_COMPENSATED_VALUES on opening opens it as stored, with a warning naming the keyword", async () => {
    const fcs = rCompensatedFcs();
    const s = openFlow(fcs);
    // GateLab no longer turns compensation on over it, so the record is written as an earlier
    // GateLab, or a hand-edited file, wrote it: compensationOn true.
    const { workspace } = savedV2(s, fcs);
    const on = packWorkspaceReference({ ...workspace, samples: workspace.samples.map((w) => ({ ...w, compensationOn: true })) });
    const [opened] = await openWorkspace(on, "ws.gatelab", [{ name: "D1.fcs", path: "D1.fcs", bytes: fcs }]);
    expect(opened.notes.join("\n")).toMatch(
      /D1\.fcs was saved with compensation on, but its values are already compensated \(its FCS keyword GATELABR_COMPENSATED_VALUES is "compensated: the assay `compcounts`[^"]*"\): it opens on its values as stored, not compensated again/);
    expect(stateOf(opened.sample)).toMatchObject({ activeLayer: "original", compensationEnabled: false, storedCompensated: "GATELABR_COMPENSATED_VALUES" });
    expectFlowGatesOn(opened.sample, COMP_M1);
    // Compensation stays refused for further steps.
    expect(() => opened.sample.setCompensation(true)).toThrow(/GATELABR_COMPENSATED_VALUES/);
    expectFlowGatesOn(opened.sample, COMP_M1);
    // Saved with compensation off, it opens on the values as stored, marked compensated.
    const off = await reopen(savedV2(s, fcs).bytes, fcs);
    expect(stateOf(off)).toMatchObject({ activeLayer: "original", compensationEnabled: false, storedCompensated: "GATELABR_COMPENSATED_VALUES" });
    expectFlowGatesOn(off, COMP_M1);
  });

  // Fixed: Sample.storedCompensation reads GATELAB_ASSAY on open; setCompensation refuses.
  it("CI-4: an FCS stating GATELAB_ASSAY=compensated beside a $SPILLOVER is not compensated again", () => {
    // GateLab's compensated export with a matrix added back by another tool.
    const s = openFlow();
    s.setCompensation(true);
    const exported = openFlow(exportPopulationFcs(s, null, "compensated"));
    const columns = FLOW_DETECTORS.map((p) => exported.originalColumnData(exported.index(keyOf(exported, p))!));
    const kw: [string, string][] = [["GATELAB_ASSAY", "compensated"]];
    const r = openFlow(flowFcsBytes({ stored: withDetectors(STORED, columns.map((c) => Float32Array.from(c))), keywords: kw }));
    expect(r.fcs.keywords.GATELAB_ASSAY).toBe("compensated");
    let refusal = "";
    try {
      r.setCompensation(true);
    } catch (e) {
      refusal = String(e);
    }
    // A refusal naming the keyword (the case as first written took a refusal for a failure).
    expect(refusal).toMatch(/GATELAB_ASSAY/);
    expect(stateOf(r)).toMatchObject({ compensationEnabled: false, storedCompensated: "GATELAB_ASSAY" });
    expectFlowGatesOn(r, COMP_M1);
  });
});

// ── CyTOF ────────────────────────────────────────────────────────────────────────────────────

describe("compensation invariant: CyTOF (N1 NNLS)", () => {
  it("C25: the NNLS profile layer gates on asinh(NNLS / 5) of the metals; Time, Event_length and DNA stay stored; the layer is bound to cofactor 5", async () => {
    const s = openBytes(CYTOF_FCS);
    expect(s.instrument).toBe("cytof");
    expectCytofGatesOn(s, CYTOF_STORED.slice(2, 5));
    await applyProfile(await cytofProfile(), [s]);
    expect(stateOf(s)).toMatchObject({ activeLayer: "compensated", layer: "profile", profileId: "profile-nnls-1", boundCofactor: 5, cofactor: 5 });
    expectCytofGatesOn(s, CYTOF_COMP);
    s.setActiveLayer("original");
    expectCytofGatesOn(s, CYTOF_STORED.slice(2, 5));
  });

  // Fixed by #1042: the import keeps the file's own cofactor, and with it the profile layer.
  it("COMP-2: a GateLab Gating-ML at cofactor 10 imported onto a file on its NNLS layer keeps the layer, or refuses naming both cofactors", async () => {
    const src = openBytes(CYTOF_FCS);
    src.setCytofCofactor(10);
    const x = keyOf(src, "Pr141Di"), y = keyOf(src, "Nd142Di");
    const legacy = rectGate("Nd142_low", x, y, { x: [Math.asinh(20 / 10), Math.asinh(1000 / 10)], y: [Math.asinh(-0.5), Math.asinh(15 / 10)] }, { space: "display" });
    const xml = exportGatingML({ ...treeOf([legacy]), sample: src, format: "standard", timestamp: "2026-12-15T00:00:00", warnings: [] });
    const s = openBytes(CYTOF_FCS);
    await applyProfile(await cytofProfile(), [s]);
    let refusal = "";
    try {
      importGatingOnto(s, "C1.fcs", xml, "c10.xml");
    } catch (e) {
      refusal = String(e);
    }
    if (refusal) expect(refusal).toMatch(/10[\s\S]*5|5[\s\S]*10/);
    expect(stateOf(s)).toMatchObject({ layer: "profile", activeLayer: "compensated" });
  });

  it("C19: a hierarchy CSV built on a file on its NNLS layer gates the compensated values", async () => {
    const s = openBytes(CYTOF_FCS);
    await applyProfile(await cytofProfile(), [s]);
    const r = CYTOF_GATE_RECT;
    const csv = `# gate: Nd142_low | rectangle | CD4 x Nd142Di | asinh(5) | x ${r.x[0]}..${r.x[1]} | y ${r.y[0]}..${r.y[1]}\n# population: P_low = Nd142_low\n`;
    const scheme = resolveBarcodeScheme(parseBarcodeTable(csv), s.channels);
    expect(scheme.problems).toEqual([]);
    const built = buildBarcodeGating(scheme, { ...DEFAULT_BARCODE_TEMPLATE, qc: [] }, s.arcsinhCofactor, { qc: true, channels: s.channels });
    const display = CYTOF_COMP.map((m) => asinhColumn(m, 5));
    expect(eventsByName(s, built).P_low).toEqual(insideRect(display[1], display[2], r, "closed"));
  });
});

// A check that the expected values distinguish the three outcomes on these data.
describe("compensation invariant: the expected values tell once, twice and none apart", () => {
  it("flow and CyTOF", () => {
    const twice = compensateOnce(COMP_M1, FLOW_SPILLOVER);
    expect(worstRelative(STORED_DET, COMP_M1)).toBeGreaterThan(1e-3);
    expect(worstRelative(twice, COMP_M1)).toBeGreaterThan(1e-3);
    const cytofTwice = cytofCompensated([CYTOF_STORED[0], CYTOF_STORED[1], ...CYTOF_COMP, CYTOF_STORED[5], CYTOF_STORED[6]]);
    expect(worstRelative(CYTOF_STORED.slice(2, 5), CYTOF_COMP)).toBeGreaterThan(1e-3);
    expect(worstRelative(cytofTwice, CYTOF_COMP)).toBeGreaterThan(1e-3);
    expect(spilloverKeyword(FLOW_DETECTORS, FLOW_SPILLOVER).startsWith("4,FL1-A")).toBe(true);
  });
});
