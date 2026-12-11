// @vitest-environment jsdom
//
// A complemented intersection imported from Gating-ML (NOT (Low AND High)) is held as an OR of two
// excluded references. "Save hierarchy CSV" wrote it as "not Low, not High", and the CSV reader,
// whose population lines have one operator, read that back as their AND: different events, with
// no note on export and no problem on import. The grammar cannot carry OR, and GateLab does not
// implement OR populations, so the population is left out, with what lies beneath it, and named
// in the notes; the rest of the tree comes back with its events.
// Synthetic: X = [0.5, 1.5, 2.5, 3.5]; Low is X 0..2, High is X 1..3, so "Not both" is events
// 0, 2 and 3, and "Low" is events 0 and 1.
import { describe, expect, it } from "vitest";
import { importGatingML } from "./gatingml";
import { buildBarcodeGating, exportHierarchyCsv, parseBarcodeTable, resolveBarcodeScheme } from "./barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE } from "./barcodeTemplate";
import { applyGatingStrategy } from "./populations";
import type { FcsFile } from "./fcs";
import { linkChildToParent, newGateRef, newPopulation, type Gate, type PopulationMap } from "./models";
import { Sample } from "./sample";

const XS = [0.5, 1.5, 2.5, 3.5];

const XML = `<?xml version="1.0"?>
  <gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"
    xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">
    <gating:RectangleGate gating:id="range-1" gating:name="Low">
      <gating:dimension gating:min="0" gating:max="2"><data-type:fcs-dimension data-type:name="X"/></gating:dimension>
      <gating:dimension gating:min="0" gating:max="10"><data-type:fcs-dimension data-type:name="Y"/></gating:dimension>
    </gating:RectangleGate>
    <gating:RectangleGate gating:id="range-2" gating:name="High">
      <gating:dimension gating:min="1" gating:max="3"><data-type:fcs-dimension data-type:name="X"/></gating:dimension>
      <gating:dimension gating:min="0" gating:max="10"><data-type:fcs-dimension data-type:name="Y"/></gating:dimension>
    </gating:RectangleGate>
    <gating:BooleanGate gating:id="and-1" gating:name="Both">
      <gating:and>
        <gating:gateReference gating:ref="range-1"/>
        <gating:gateReference gating:ref="range-2"/>
      </gating:and>
    </gating:BooleanGate>
    <gating:GatingHierarchy>
      <gating:PopulationGatePair gating:gate-ref="and-1" gating:complement="true">
        <gating:name>Not both</gating:name>
      </gating:PopulationGatePair>
    </gating:GatingHierarchy>
  </gating:Gating-ML>`;

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: XS.length,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "X", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "Y", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from(XS), Float32Array.from([5, 5, 5, 5])],
});

function membershipByName(gates: Record<string, Gate>, populations: PopulationMap, root: string, sample: Sample): Record<string, number[]> {
  const copy = structuredClone(populations);
  const { masks } = applyGatingStrategy(gates, copy, root, sample.gateAssayData());
  return Object.fromEntries(Object.values(copy).map((p) => [p.name, Array.from(masks[p.population_id])]));
}

const bareTemplate = () => ({ ...DEFAULT_BARCODE_TEMPLATE, qc: [], states: {} } as unknown as typeof DEFAULT_BARCODE_TEMPLATE);

/** The imported tree, with "Low" beside "Not both" and "High inside" beneath it when asked. */
function imported(sample: Sample, withMore: boolean) {
  const keys = sample.channels.map((c) => c.key);
  const pnn = Object.fromEntries(sample.channels.map((c) => [c.pnn, c.key]));
  const res = importGatingML(XML, keys, pnn, sample.instrument);
  expect(res.warnings ?? []).toEqual([]);
  let populations = res.populations;
  if (withMore) {
    const gateId = (name: string) => Object.values(res.gates).find((g) => g.name === name)!.gate_id;
    const notBoth = Object.values(populations).find((p) => p.name === "Not both")!;
    const low = newPopulation("Low", [newGateRef(gateId("Low"), true)], res.root_population_id, "and");
    populations = linkChildToParent({ ...populations, [low.population_id]: low }, low.population_id, res.root_population_id);
    const inside = newPopulation("High inside", [newGateRef(gateId("High"), true)], notBoth.population_id, "and");
    populations = linkChildToParent({ ...populations, [inside.population_id]: inside }, inside.population_id, notBoth.population_id);
  }
  return { ...res, populations };
}

describe("hierarchy CSV and a population combining its gates with OR", () => {
  it("leaves out a complemented intersection, and what lies beneath it, and says so; the rest comes back counted", () => {
    const sample = new Sample(fcs());
    const res = imported(sample, true);
    const before = membershipByName(res.gates, res.populations, res.root_population_id, sample);
    expect(before["Not both"]).toEqual([1, 0, 1, 1]);
    expect(before["High inside"]).toEqual([0, 0, 1, 0]);
    expect(before["Low"]).toEqual([1, 1, 0, 0]);
    expect(Object.values(res.populations).find((p) => p.name === "Not both")!.gate_logic).toBe("or");

    const out = exportHierarchyCsv(Object.values(res.gates), res.populations, res.root_population_id, "test", { context: sample, cofactor: sample.arcsinhCofactor });
    expect(out.notes).toContain(`Not both: it combines its gates with OR, which a "# population:" line cannot carry (it requires every gate it lists), so the population is left out.`);
    expect(out.notes).toContain("High inside: it is beneath Not both, which was left out, so the population is left out.");
    expect(out.csv).toContain("# not written: Not both: it combines its gates with OR");
    expect(out.csv).not.toMatch(/^# population: (Not both|High inside)\b/m);
    expect(out.nPopulations).toBe(1);

    const scheme = resolveBarcodeScheme(parseBarcodeTable(out.csv), sample.channels);
    expect(scheme.problems).toEqual([]);
    const rebuilt = buildBarcodeGating(scheme, bareTemplate(), sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    const after = membershipByName(rebuilt.gates, rebuilt.populations, rebuilt.root_population_id, sample);
    expect(after["Not both"]).toBeUndefined();
    expect(after["High inside"]).toBeUndefined();
    expect(after["Low"]).toEqual([1, 1, 0, 0]);
  });

  it("names the population it left out when it was the only one", () => {
    const sample = new Sample(fcs());
    const res = imported(sample, false);
    const out = exportHierarchyCsv(Object.values(res.gates), res.populations, res.root_population_id, "test", { context: sample, cofactor: sample.arcsinhCofactor });
    expect(out.notes.some((n) => n.startsWith("Not both: it combines its gates with OR"))).toBe(true);
    expect(out.nPopulations).toBe(0);
    expect(out.csv).not.toMatch(/^# population:/m);
  });

  it("control: an intersection with an excluded gate is written and comes back with its events", () => {
    const sample = new Sample(fcs());
    const res = imported(sample, false);
    const gateId = (name: string) => Object.values(res.gates).find((g) => g.name === name)!.gate_id;
    const lowNotHigh = newPopulation("Low not high", [newGateRef(gateId("Low"), true), newGateRef(gateId("High"), false)], res.root_population_id, "and");
    const populations = linkChildToParent({ ...res.populations, [lowNotHigh.population_id]: lowNotHigh }, lowNotHigh.population_id, res.root_population_id);
    const out = exportHierarchyCsv(Object.values(res.gates), populations, res.root_population_id, "test", { context: sample, cofactor: sample.arcsinhCofactor });
    expect(out.csv).toContain("# population: Low not high < All Events = Low, not High");
    const scheme = resolveBarcodeScheme(parseBarcodeTable(out.csv), sample.channels);
    const rebuilt = buildBarcodeGating(scheme, bareTemplate(), sample.arcsinhCofactor, { qc: true, channels: sample.channels });
    expect(membershipByName(rebuilt.gates, rebuilt.populations, rebuilt.root_population_id, sample)["Low not high"]).toEqual([1, 0, 0, 0]);
  });
});
