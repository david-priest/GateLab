// @vitest-environment jsdom
// A Gating-ML file that records a compensation profile (GateLab's gatelab_compensation record) puts
// gates drawn on that profile's values. The headless import resolves the record as the app does:
// on GateLab's compensated FCS export of the profile the gates are read as stored and count as
// drawn (CD4_positive 1, CD4_negative 7); on a file holding the profile's layer that layer is made
// active; on the original FCS the run is refused, naming the profile, rather than counted silently
// on the original values (2 and 6).
// Synthetic D1: eight CyTOF events, an NNLS profile moving event 2's CD4 from 10 to 2.
import { describe, expect, it, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "./cli";
import { importGatingOnto, populationCounts } from "./headless";
import type { FcsFile } from "../engine/fcs";
import { exportPopulationFcs } from "../engine/fcsExport";
import { exportGatingML } from "../engine/gatingmlExport";
import { newGate, newPopulation, type Gate, type PopulationMap } from "../engine/models";
import { Sample } from "../engine/sample";

const digest = (c: string) => `sha256:${c.repeat(64)}`;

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

function withProfile(): Sample {
  const sample = new Sample(fcs());
  sample.installCompensatedLayer({
    metadata: {
      profileId: "cytof-p1", profileHash: digest("a"), matrixHash: digest("b"), kind: "cytof-spillover", method: "nnls",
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
  sample.setActiveLayer("compensated");
  return sample;
}

function tree(sample: Sample) {
  const a = (v: number) => Math.asinh(v / sample.arcsinhCofactor);
  const gate: Gate = {
    ...newGate("CD4_positive", "rectangle", "CD4", "CD19", [[a(8), a(50)], [a(400), a(50)], [a(400), a(1000)], [a(8), a(1000)]]),
    ...sample.newGateSpaceFields("display", "CD4", "CD19"),
  };
  const root = newPopulation("All Events", [], null);
  const pos = newPopulation("CD4_positive", [{ gate_id: gate.gate_id, include: true }], root.population_id);
  const neg = newPopulation("CD4_negative", [{ gate_id: gate.gate_id, include: false }], root.population_id);
  root.children.push(pos.population_id, neg.population_id);
  const populations: PopulationMap = { [root.population_id]: root, [pos.population_id]: pos, [neg.population_id]: neg };
  return { gates: { [gate.gate_id]: gate }, gate_order: [gate.gate_id], populations, root_population_id: root.population_id };
}

const ON_PROFILE = { CD4_positive: "1", CD4_negative: "7" };

let dir = "";
const quiet = { log: () => {}, warn: () => {} };

function readCounts(out: string): Record<string, string> {
  const [head, ...lines] = readFileSync(join(out, "counts.csv"), "utf8").trim().split("\n");
  const cols = head.split(",");
  const rows = lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
  return Object.fromEntries(rows.map((r) => [r.population, r.events]));
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "gatelab-headless-profile-"));
  const sample = withProfile();
  const xml = exportGatingML({ ...tree(sample), sample, format: "standard", acknowledgeProfileCompensation: true, profileName: "D1 NNLS" });
  expect(xml).toContain("gatelab_compensation");
  writeFileSync(join(dir, "tree.xml"), xml);
  // The original FCS, as acquired (no profile layer in it).
  writeFileSync(join(dir, "D1.fcs"), exportPopulationFcs(new Sample(fcs()), null, "original"));
  // GateLab's compensated-assay export of the whole file: the profile's values, stored.
  writeFileSync(join(dir, "D1_compensated.fcs"), exportPopulationFcs(sample, null, "compensated"));
});

describe("headless Gating-ML import honours the recorded compensation profile", () => {
  it("original FCS: refuses, naming the profile, and counts nothing", async () => {
    const out = join(dir, "orig");
    const warnings: string[] = [];
    const status = await main(["--gating", join(dir, "tree.xml"), "--out", out, join(dir, "D1.fcs")], { log: () => {}, warn: (l) => warnings.push(l) });
    expect(status).toBe(1);
    expect(warnings.join("\n")).toMatch(/compensation profile "D1 NNLS" \(NNLS\), which this file does not hold/);
    expect(existsSync(join(out, "counts.csv"))).toBe(false);
  });

  it("compensated FCS: counts on the profile's values", async () => {
    const out = join(dir, "comp");
    const status = await main(["--gating", join(dir, "tree.xml"), "--out", out, join(dir, "D1_compensated.fcs")], quiet);
    expect(status).toBe(0);
    const counts = readCounts(out);
    expect({ CD4_positive: counts.CD4_positive, CD4_negative: counts.CD4_negative }).toEqual(ON_PROFILE);
  });

  it("a file holding the profile's layer: that layer is made active and counts as drawn", () => {
    const sample = withProfile();
    sample.setActiveLayer("original");
    const g = importGatingOnto(sample, "D1.fcs", readFileSync(join(dir, "tree.xml"), "utf8"), "tree.xml");
    expect(g.sample.activeLayer).toBe("compensated");
    const counts = Object.fromEntries(populationCounts(g).map((r) => [r.population, String(r.events)]));
    expect({ CD4_positive: counts.CD4_positive, CD4_negative: counts.CD4_negative }).toEqual(ON_PROFILE);
  });
});
