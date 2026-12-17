// @vitest-environment jsdom
// A file on a compensation profile is gated on the profile's values, which no Gating-ML compensation
// states (a CyTOF NNLS profile is not a linear matrix). Its Gating-ML is written, once acknowledged,
// for GateLab's compensated-assay FCS export of the profile, and records the profile; that export
// read back as stored, with the file's gates imported, holds the events GateLab counts on the
// profile. Until 2026-11 the export was refused with advice to switch to Original, which changed
// GateLab's own counts and left nothing in the file to say the gates were drawn on compensated values.
import { describe, expect, it } from "vitest";
import { parseFcs, type FcsFile } from "./fcs";
import { exportPopulationFcs, exportPopulationFcsCombined, FCS_COMP_METHOD_KEYWORD, FCS_COMP_PROFILE_KEYWORD, FCS_GATED_ON_KEYWORD } from "./fcsExport";
import { exportGatingML, GATELAB_COMPENSATION_TAG, type GatingMLFormat } from "./gatingmlExport";
import { importGatingML, resolveGatingMLProfile, type GatingMLResult } from "./gatingml";
import { compareGatingLayers, layerGateAssayData } from "./gatingLayerComparison";
import { applyGatingStrategy } from "./populations";
import { newGate, newPopulation, type Gate, type PopulationMap } from "./models";
import { Sample } from "./sample";

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const PROFILE_HASH = digest("a");

/** D1: eight events on two mass channels. */
const fcs = (): FcsFile => ({
  version: "FCS3.1", nEvents: 8, instrument: "cytof", keywords: {}, spillover: null,
  channels: [
    { index: 0, name: "Time", marker: null, bits: 32, range: 1e6 },
    { index: 1, name: "Nd142Di", marker: "CD4", bits: 32, range: 1e6 },
    { index: 2, name: "Nd144Di", marker: "CD19", bits: 32, range: 1e6 },
  ],
  columns: [
    Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
    Float32Array.from([0, 5, 10, 20, 40, 80, 160, 320]),
    Float32Array.from([100, 100, 100, 100, 3, 3, 3, 3]),
  ],
} as unknown as FcsFile);

/**
 * D1 with an NNLS profile's layer installed: its values are the ones a non-negative solve gives,
 * none below zero. The third event's CD4 falls from 10 to 2, out of the gate below.
 */
function withProfile(active: boolean): Sample {
  const sample = new Sample(fcs());
  sample.installCompensatedLayer({
    metadata: {
      profileId: "cytof-p1", profileHash: PROFILE_HASH, matrixHash: digest("b"), kind: "cytof-spillover", method: "nnls",
      includedPnns: ["Nd142Di", "Nd144Di"],
      channelBindings: [
        { pnn: "Nd142Di", fcsColumnIndex: 1, matrixSourceIndex: 0, matrixReceiverIndex: 0, included: true },
        { pnn: "Nd144Di", fcsColumnIndex: 2, matrixSourceIndex: 1, matrixReceiverIndex: 1, included: true },
      ],
      transformBinding: { kind: "cytof-asinh", cofactor: sample.arcsinhCofactor },
    },
    columns: [
      { pnn: "Nd142Di", fcsColumnIndex: 1, values: Float32Array.from([0, 0, 2, 15, 38, 60, 150, 300]) },
      { pnn: "Nd144Di", fcsColumnIndex: 2, values: Float32Array.from([90, 95, 2, 98, 0, 1, 2, 0]) },
    ],
  } as never);
  if (active) sample.setActiveLayer("compensated");
  return sample;
}

/** CD4_positive: CD4 from 8 to 400 and CD19 from 50 to 1000, drawn on arcsinh axes; CD4_negative its complement. */
function tree(sample: Sample) {
  const [cd4, cd19] = ["CD4", "CD19"];
  const a = (v: number) => Math.asinh(v / sample.arcsinhCofactor);
  const gate: Gate = {
    ...newGate("CD4_positive", "rectangle", cd4, cd19, [[a(8), a(50)], [a(400), a(50)], [a(400), a(1000)], [a(8), a(1000)]]),
    ...sample.newGateSpaceFields("display", cd4, cd19),
  };
  const root = newPopulation("All Events", [], null);
  const pos = newPopulation("CD4_positive", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  const neg = newPopulation("CD4_negative", [{ gate_id: gate.gate_id, include: false }], root.population_id);
  root.children.push(pos.population_id, neg.population_id);
  const populations: PopulationMap = { [root.population_id]: root, [pos.population_id]: pos, [neg.population_id]: neg };
  return { gates: { [gate.gate_id]: gate }, gate_order: [gate.gate_id], populations, root_population_id: root.population_id };
}

/** Each population's count, by name, on the sample's active layer. */
function counts(sample: Sample, t: Pick<GatingMLResult, "gates" | "populations" | "root_population_id">): Record<string, number> {
  const pops: PopulationMap = Object.fromEntries(Object.entries(t.populations).map(([id, p]) => [id, { ...p }]));
  const { masks } = applyGatingStrategy(t.gates, pops, t.root_population_id, sample.gateAssayData());
  return Object.fromEntries(Object.entries(pops).map(([id, p]) => [p.name, masks[id].reduce((s, v) => s + v, 0)]));
}

function reread(bytes: Uint8Array): Sample {
  return new Sample(parseFcs(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer));
}

function importOnto(sample: Sample, xml: string): GatingMLResult {
  const pnn = Object.fromEntries(sample.channels.map((c) => [c.pnn, c.key]));
  return importGatingML(xml, sample.channels.map((c) => c.key), pnn, sample.instrument);
}

const ON_PROFILE = { "All Events": 8, CD4_positive: 1, CD4_negative: 7 };
const ON_ORIGINAL = { "All Events": 8, CD4_positive: 2, CD4_negative: 6 };

describe("Gating-ML of a file on a compensation profile", () => {
  it("counts the gates on each layer as GateLab does", () => {
    const sample = withProfile(true);
    const t = tree(sample);
    expect(counts(sample, t)).toEqual(ON_PROFILE);
    sample.setActiveLayer("original");
    expect(counts(sample, t)).toEqual(ON_ORIGINAL);
  });

  it("is refused until the export is acknowledged, naming the profile and its method", () => {
    const sample = withProfile(true);
    expect(() => exportGatingML({ ...tree(sample), sample, format: "standard" }))
      .toThrow(/compensation profile cytof-p1 \(nnls\), which Gating-ML cannot state/);
  });

  for (const format of ["standard", "cytobank"] as GatingMLFormat[]) {
    it(`${format}: holds GateLab's counts on the profile when read on the profile's compensated FCS`, () => {
      const sample = withProfile(true);
      const t = tree(sample);
      const xml = exportGatingML({ ...t, sample, format, acknowledgeProfileCompensation: true, profileName: "D1 NNLS" });
      // Every dimension is written for the values as stored in that export, and no matrix is.
      expect(xml).not.toMatch(/compensation-ref="(FCS|Spill_\d+)"/);
      expect(xml).toMatch(/compensation-ref="uncompensated"/);
      expect(xml).not.toContain("spectrumMatrix");
      const record = new RegExp(`<${GATELAB_COMPENSATION_TAG}>([^<]*)</${GATELAB_COMPENSATION_TAG}>`).exec(xml);
      expect(record).not.toBeNull();
      expect(JSON.parse(record![1])).toEqual({
        version: 1, gated_on: "profile", values: "compensated-fcs",
        profile: { id: "cytof-p1", name: "D1 NNLS", profile_hash: PROFILE_HASH, matrix_hash: digest("b"), kind: "cytof-spillover", method: "nnls", channels: ["Nd142Di", "Nd144Di"] },
      });

      // GateLab's compensated-assay export of the whole file, read back as stored.
      const compensatedFcs = exportPopulationFcs(sample, null, "compensated");
      const reread_ = reread(compensatedFcs);
      expect(reread_.activeLayer).toBe("original");
      expect(reread_.fcs.keywords["GATELAB_ASSAY"]).toBe("compensated");
      expect(reread_.fcs.keywords[FCS_COMP_PROFILE_KEYWORD]).toBe(PROFILE_HASH);
      expect(reread_.fcs.keywords[FCS_COMP_METHOD_KEYWORD]).toBe("nnls");
      const imported = importOnto(reread_, xml);
      expect(imported.compensation_profile?.profile.profile_hash).toBe(PROFILE_HASH);
      expect(resolveGatingMLProfile(imported.compensation_profile!, reread_).action).toBe("holds");
      expect(counts(reread_, imported)).toEqual(ON_PROFILE);

      // On the original FCS, as stored, the same file holds the Original counts.
      const original = withProfile(false);
      const onOriginal = importOnto(original, xml);
      expect(counts(original, onOriginal)).toEqual(ON_ORIGINAL);
      // The file holds the profile's layer, so the import puts it back on it, where it counts as GateLab did.
      expect(resolveGatingMLProfile(onOriginal.compensation_profile!, original).action).toBe("activate");
      original.setActiveLayer("compensated");
      expect(counts(original, onOriginal)).toEqual(ON_PROFILE);
      // A file without the profile is told so, and whether the workspace holds it.
      const bare = new Sample(fcs());
      expect(resolveGatingMLProfile(onOriginal.compensation_profile!, bare)).toMatchObject({ action: "absent", inWorkspace: false });
      expect(resolveGatingMLProfile(onOriginal.compensation_profile!, bare, new Set([PROFILE_HASH]))).toMatchObject({ action: "absent", inWorkspace: true });
    });
  }

  it("records nothing for a file gated on its Original values", () => {
    const sample = withProfile(false);
    const xml = exportGatingML({ ...tree(sample), sample, format: "standard" });
    expect(xml).not.toContain(GATELAB_COMPENSATION_TAG);
    expect(importOnto(new Sample(fcs()), xml).compensation_profile).toBeNull();
  });

  it("refuses a record this GateLab cannot read", () => {
    const sample = withProfile(true);
    const xml = exportGatingML({ ...tree(sample), sample, format: "standard", acknowledgeProfileCompensation: true })
      .replace('{"version":1,"gated_on"', '{"version":2,"gated_on"');
    expect(xml).toContain('{"version":2,"gated_on"');
    expect(() => importOnto(new Sample(fcs()), xml)).toThrow(/gatelab_compensation record has version 2/);
  });
});

describe("the export dialog's comparison of the two layers", () => {
  it("counts the events whose population differs, whichever layer is active", () => {
    for (const active of [true, false]) {
      const sample = withProfile(active);
      const t = tree(sample);
      const comparison = compareGatingLayers(sample, t.gates, t.populations, t.root_population_id)!;
      expect(comparison.gatedOn).toBe(active ? "profile" : "original");
      expect(comparison.profile.profileHash).toBe(PROFILE_HASH);
      expect(comparison.events).toBe(8);
      // Only the third event moves: from CD4_positive on Original to CD4_negative on the profile.
      expect(comparison.changed).toBe(1);
      expect(comparison.populations.map(({ name, original, profile }) => [name, original, profile]))
        .toEqual([["CD4_positive", 2, 1], ["CD4_negative", 6, 7]]);
      // Unchanged: comparing moves the file to no other layer.
      expect(sample.activeLayer).toBe(active ? "compensated" : "original");
    }
  });

  it("evaluates the active layer exactly as the sample does", () => {
    const sample = withProfile(true);
    const t = tree(sample);
    const gate = Object.values(t.gates)[0];
    for (const layer of ["compensated", "original"] as const) {
      sample.setActiveLayer(layer);
      for (const channel of [gate.x_channel, gate.y_channel]) {
        expect(Array.from(layerGateAssayData(sample, layer).forGate(gate).column(channel)!))
          .toEqual(Array.from(sample.gateAssayData().forGate(gate).column(channel)!));
      }
    }
  });

  it("is null for a file with no profile layer", () => {
    const sample = new Sample(fcs());
    const t = tree(sample);
    expect(compareGatingLayers(sample, t.gates, t.populations, t.root_population_id)).toBeNull();
  });
});

describe("FCS export of a population gated on a profile", () => {
  it("says which layer decided its events, and which profile, whatever values it holds", () => {
    const sample = withProfile(true);
    const t = tree(sample);
    const pops: PopulationMap = Object.fromEntries(Object.entries(t.populations).map(([id, p]) => [id, { ...p }]));
    const { masks } = applyGatingStrategy(t.gates, pops, t.root_population_id, sample.gateAssayData());
    const posId = Object.values(pops).find((p) => p.name === "CD4_positive")!.population_id;
    for (const assay of ["original", "compensated", "display"] as const) {
      // Keywords read from the file: a display export is refused as a sample (T-D1).
      const bytes = exportPopulationFcs(sample, masks[posId], assay);
      const kw = parseFcs(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).keywords;
      expect(kw["GATELAB_ASSAY"]).toBe(assay);
      expect(kw[FCS_GATED_ON_KEYWORD]).toBe("profile");
      expect(kw[FCS_COMP_PROFILE_KEYWORD]).toBe(PROFILE_HASH);
      expect(kw[FCS_COMP_METHOD_KEYWORD]).toBe("nnls");
    }
    // Gated on Original and written as original values: no profile had a part in it.
    sample.setActiveLayer("original");
    const kw = reread(exportPopulationFcs(sample, masks[posId], "original")).fcs.keywords;
    expect(kw[FCS_GATED_ON_KEYWORD]).toBe("original");
    expect(kw[FCS_COMP_PROFILE_KEYWORD]).toBeUndefined();
    // A pooled file of sources gated on different layers says so.
    const other = withProfile(true);
    const pooled = reread(exportPopulationFcsCombined([
      { sample, mask: new Uint8Array(8).fill(1) },
      { sample: other, mask: new Uint8Array(8).fill(1) },
    ], "original")).fcs.keywords;
    expect(pooled[FCS_GATED_ON_KEYWORD]).toBe("mixed");
    expect(pooled[FCS_COMP_PROFILE_KEYWORD]).toBeUndefined();
  });

  it("does not carry a source's layer keywords into an export of it", () => {
    const sample = withProfile(true);
    const rereadComp = reread(exportPopulationFcs(sample, null, "compensated"));
    const kw = reread(exportPopulationFcs(rereadComp, new Uint8Array(8).fill(1), "original")).fcs.keywords;
    expect(kw[FCS_GATED_ON_KEYWORD]).toBe("original");
    expect(kw[FCS_COMP_PROFILE_KEYWORD]).toBeUndefined();
    expect(kw[FCS_COMP_METHOD_KEYWORD]).toBeUndefined();
  });
});
