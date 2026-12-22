// An FCS file GateLab exports reopens in the compensation state of the sample that exported it,
// with the same spillover matrix, whichever spelling of the spillover keyword the source used.
//
// The reader and the exporter take the spellings from one table (codecs/fcsText.ts,
// SPILLOVER_KEYWORDS: $SPILLOVER, $SPILL, SPILL, SPILLOVER). The exporter drops those and $COMP
// as source keywords and writes the matrix in force anew as $SPILLOVER. Until 2026-12 the reader
// read three spellings and the exporter four, so bare SPILLOVER changed the state across the trip
// (E07).
import { describe, expect, it } from "vitest";
import { parseFcs } from "../engine/fcs";
import { exportPopulationFcs, writeFcs } from "../engine/fcsExport";
import { Sample } from "../engine/sample";
import { getGateMask } from "../engine/gates";
import { newGate, type Gate } from "../engine/models";
import { SPILLOVER_KEYWORDS } from "../engine/codecs/fcsText";
import { forSeeds, type Gen } from "./seeded";

const toAB = (u8: Uint8Array): ArrayBuffer => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

/** Spellings, as the reader stores keyword names (upper case). */
const READ_BY_BOTH = SPILLOVER_KEYWORDS;

interface Source {
  names: string[];
  fluor: string[];
  spelling: string;
  matrix: number[][];
  bytes: Uint8Array;
}

function spillValue(names: string[], matrix: number[][]): string {
  return [String(names.length), ...names, ...matrix.flat().map(String)].join(",");
}

function source(g: Gen, spelling: string): Source {
  const nFluor = g.int(2, 4);
  const fluor = Array.from({ length: nFluor }, (_, i) => `FL${i + 1}-A`);
  const names = ["FSC-A", "SSC-A", ...fluor, ...(g.bool() ? ["Time"] : [])];
  const identity = g.bool(0.15);
  const matrix = fluor.map((_, i) => fluor.map((__, j) => (i === j ? 1 : identity ? 0 : Math.round(g.next() * 3000) / 10000)));
  const n = g.int(5, 40);
  const cols = names.map((name) => Float32Array.from({ length: n }, (_, e) => (name === "Time" ? e : Math.fround(50 + g.next() * 50000))));
  // Spelled in the case the generator picks: the reader upper-cases keyword names.
  const written = g.bool(0.2) ? spelling.toLowerCase() : spelling;
  const keywords: [string, string][] = [[written, spillValue(fluor, matrix)], ["$CYT", "Synthetic cytometer"]];
  const bytes = writeFcs(cols, names.map((name) => ({ name, desc: "" })), { keywords });
  return { names, fluor, spelling, matrix, bytes };
}

const open = (bytes: Uint8Array) => new Sample(parseFcs(toAB(bytes)));

/** What a freshly opened sample offers: the matrix it can compensate with, and whether its values say they are compensated. */
function stateOf(s: Sample) {
  return {
    spillover: s.spillover ? { channels: [...s.spillover.channels], matrix: s.spillover.matrix.map((r) => [...r]) } : null,
    storedCompensated: s.storedCompensation !== null,
  };
}

function fluorColumns(s: Sample, compensated: boolean): number[][] {
  return s.channels
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => /^FL\d/.test(c.pnn))
    .map(({ idx }) => Array.from(compensated ? s.compensatedColumnData(idx) : s.originalColumnData(idx)));
}

function checkOriginalExport(g: Gen, spelling: string, label: string): void {
  const src = source(g, spelling);
  const s = open(src.bytes);
  const before = stateOf(s);
  const reopened = open(exportPopulationFcs(s, null, "original"));
  expect(stateOf(reopened), `${label}: ${spelling} source, original export reopened`).toEqual(before);
  if (!s.spillover) return;
  // Compensated in the source and in the reopened file, the values are the same.
  s.setCompensation(true);
  reopened.setCompensation(true);
  expect(fluorColumns(reopened, true), `${label}: compensated values after the trip`).toEqual(fluorColumns(s, true));
}

describe("an exported FCS file reopens in its source's compensation state, seeded", () => {
  it("original export, for the spellings the reader and the exporter both read", () => {
    forSeeds(60, (g, label) => checkOriginalExport(g, g.pick(READ_BY_BOTH), label));
  });

  it("original export of a sample being compensated keeps the matrix, and the reopened sample compensates the same", () => {
    forSeeds(40, (g, label) => {
      const src = source(g, g.pick(READ_BY_BOTH));
      const s = open(src.bytes);
      if (!s.spillover) return;
      s.setCompensation(true);
      const reopened = open(exportPopulationFcs(s, null, "original"));
      expect(stateOf(reopened).spillover, `${label}: matrix`).toEqual(stateOf(s).spillover);
      expect(reopened.storedCompensation, `${label}: original values are not stated compensated`).toBeNull();
      reopened.setCompensation(true);
      expect(fluorColumns(reopened, true), `${label}: compensated values`).toEqual(fluorColumns(s, true));
    });
  });

  it("compensated export reopens stating its values compensated, with no matrix left to apply, and re-exports so", () => {
    forSeeds(40, (g, label) => {
      const src = source(g, g.pick(READ_BY_BOTH));
      const s = open(src.bytes);
      if (!s.spillover) return;
      s.setCompensation(true);
      const comp = open(exportPopulationFcs(s, null, "compensated"));
      expect(comp.storedCompensation, `${label}: stated compensated`).not.toBeNull();
      expect(() => comp.setCompensation(true), `${label}: compensating again is refused`).toThrow();
      const expected = fluorColumns(s, true).map((col) => col.map((v) => Math.fround(v)));
      expect(fluorColumns(comp, false), `${label}: stored values are the source's compensated values`).toEqual(expected);
      // Its own original export is still stated compensated (E10, runtime compensation).
      const again = open(exportPopulationFcs(comp, null, "original"));
      expect(again.storedCompensation, `${label}: re-export still stated compensated`).not.toBeNull();
      expect(stateOf(again).spillover, `${label}: still no matrix`).toBeNull();
    });
  });

  it("a $COMP keyword is read by neither side, so the state stays uncompensated across the trip", () => {
    forSeeds(20, (g, label) => checkOriginalExport(g, "$COMP", label));
  });

  it("E07: a source spelling its matrix bare SPILLOVER opens with it, and its original export reopens with the same matrix", () => {
    forSeeds(20, (g, label) => checkOriginalExport(g, "SPILLOVER", label));
  });

  it("E07, smallest case: two channels under bare SPILLOVER with 0.2 and 0.1 off the diagonal open with that matrix, before and after the trip", () => {
    const keywords: [string, string][] = [["SPILLOVER", "2,FL1-A,FL2-A,1,0.2,0.1,1"]];
    const s = open(writeFcs([Float32Array.of(100, 200), Float32Array.of(300, 400)], [{ name: "FL1-A", desc: "" }, { name: "FL2-A", desc: "" }], { keywords }));
    const reopened = open(exportPopulationFcs(s, null, "original"));
    const matrix = { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.2], [0.1, 1]] };
    expect(stateOf(s).spillover).toEqual(matrix);
    expect(stateOf(reopened).spillover).toEqual(matrix);
  });

  it("E07, drawn and counted: a gate on compensated FL2-A holds the same events under every spelling, before and after an original export", () => {
    // Six events, FL1-A 1,000 and FL2-A 150 to 650; the matrix spills 5 % of FL1-A into FL2-A,
    // so compensated FL2-A is 100 to 600. The band 120 to 380 holds 200 and 300 compensated (2
    // events) and 150, 250 and 350 uncompensated (3). Before the fix a bare SPILLOVER source had
    // no matrix to compensate with, so the gate held 3 on it and 2 on its export.
    const gate: Gate = { ...newGate("FL2 band", "rectangle", "FL1-A", "FL2-A", [[500, 120], [1500, 120], [1500, 380], [500, 380]]), space: "raw" };
    const count = (s: Sample) => getGateMask(gate, s.gateAssayData().forGate(gate)).reduce((n, v) => n + v, 0);
    for (const spelling of SPILLOVER_KEYWORDS) {
      const keywords: [string, string][] = [[spelling, "2,FL1-A,FL2-A,1,0.05,0,1"]];
      const cols = [Float32Array.from({ length: 6 }, () => 1000), Float32Array.of(150, 250, 350, 450, 550, 650)];
      const s = open(writeFcs(cols, [{ name: "FL1-A", desc: "" }, { name: "FL2-A", desc: "" }], { keywords }));
      expect(count(s), `${spelling}: uncompensated`).toBe(3);
      const reopened = open(exportPopulationFcs(s, null, "original"));
      s.setCompensation(true);
      reopened.setCompensation(true);
      expect(count(s), `${spelling}: compensated source`).toBe(2);
      expect(count(reopened), `${spelling}: compensated export`).toBe(2);
    }
  });
});
