// Generated gate geometry against the engine's membership (proposal B3): QC fits.
//
// The barcode import fits the y thresholds of the default template's Gaussian-parameter gates
// (Amplitude, Center, Offset, Residual, Width against Time) to the file (buildBarcodeGating's
// qcFit, qcFitRange), and the import states the share each holds: "the central 95%", "the low tail
// cut, 95% held from the lower edge up", "the high tail cut, ..." (App.applyBarcodeImport). Read
// with the engine's own masks, each fitted gate holds at least that share of the file's finite
// values (n - 2k for both tails, n - k for one, k as qcFitRange takes it), exactly that many where
// no value ties at an edge, and so within one event of share x n; its Time stretch holds every
// event's Time.
//
// Generated per seed: event counts from 100 to 3,000, shares from 50 % to 100 %, each tail rule,
// negative values, piles of tied values (zeros, a value repeated at the top), NaN and infinite
// values. Called as App.applyBarcodeImport calls it: Time measured for the full axis, the fit on
// the file's own columns.
//
// The 2-D QC fit (src/qcFit2d.ts) is not on this branch's base (it is in draft #1068), so only the
// 1-D fits are tested.

import { describe, expect, it } from "vitest";
import { buildBarcodeGating, parseBarcodeTable, qcFitRange, qcSortedFinite, resolveBarcodeScheme } from "../engine/barcodeScheme";
import { DEFAULT_BARCODE_TEMPLATE, type BarcodeTemplate, type QcFitTails } from "../engine/barcodeTemplate";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import type { PolyRectGate } from "../engine/models";
import { Sample } from "../engine/sample";
import { rng, seeds, type Rng } from "./generatedGeometry.testkit";

const NAMES = ["Time", "Event_length", "Center", "Offset", "Width", "Residual", "Amplitude", "103Rh_DNA", "140Ce_bead", "198Pt_Live", "194Pt_CD45", "195Pt_CD45"];
const FITTED: Record<string, string> = { AmplitudeGate: "Amplitude", CenterGate: "Center", OffsetGate: "Offset", ResidualGate: "Residual", WidthGate: "Width" };
const TABLE = "name,194Pt,195Pt\nD1,1,0\nD2,0,1\n";

function generated(r: Rng): Sample {
  const n = r.int(100, 3000);
  const col: Record<string, number[]> = Object.fromEntries(NAMES.map((k) => [k, [] as number[]]));
  const zeros = r.pick([0, 0.2, 0.5]);
  const topPile = r.pick([0, 0.05, 0.3]);
  for (let i = 0; i < n; i++) {
    col.Time.push(i * r.range(0.1, 2));
    col.Event_length.push(15 + 25 * r.u());
    col.Center.push(450 + 60 * r.normal());
    col.Offset.push(r.u() < zeros ? 0 : 3 + 4 * r.normal());
    // Width in whole numbers, so values tie.
    col.Width.push(Math.round(100 + 700 * r.u()));
    col.Residual.push(r.u() < topPile ? 1000 : Math.exp(4 + 0.5 * r.normal()));
    col.Amplitude.push(Math.exp(5 + r.normal()) - 50);
    col["103Rh_DNA"].push(5 * Math.sinh(6 + 0.4 * r.normal()));
    col["140Ce_bead"].push(5 * Math.sinh(0.5 * r.u()));
    col["198Pt_Live"].push(5 * Math.sinh(0.5 + 0.3 * r.u()));
    col["194Pt_CD45"].push(5 * Math.sinh(r.u() < 0.5 ? 0.5 : 4));
    col["195Pt_CD45"].push(5 * Math.sinh(r.u() < 0.5 ? 0.5 : 4));
  }
  // A few values a fit leaves out of n.
  for (let j = 0; j < r.int(0, 8); j++) col[r.pick(Object.values(FITTED))][r.int(0, n - 1)] = r.pick([NaN, Infinity, -Infinity]);
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "cytof", keywords: {}, spillover: null,
    channels: NAMES.map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: NAMES.map((name) => Float32Array.from(col[name])),
  };
  return new Sample(fcs);
}

/** The template with each fitted gate's share and tails set from the seed. */
function templateFor(r: Rng): BarcodeTemplate {
  return {
    ...DEFAULT_BARCODE_TEMPLATE,
    qc: DEFAULT_BARCODE_TEMPLATE.qc.map((p) => ({
      ...p,
      gates: p.gates.map((g) => (g.yFit ? { ...g, yFitCoverage: r.pick([0.5, 0.8, 0.9, 0.95, 0.99, 0.999, 1]), yFitTails: r.pick<QcFitTails>(["both", "low", "high"]) } : g)),
    })),
  };
}

const columnOf = (s: Sample, key: string) => s.fcs.columns[s.channels.find((c) => c.key === key)!.columnIndex];

describe("a fitted QC gate holds the share of the file's events it states", () => {
  it("each fitted gate holds at least share x n of the finite values, exactly qcFitRange's count where no value ties at an edge", () => {
    const bad: string[] = [];
    let fittedGates = 0;
    for (const seed of seeds(60, 4000)) {
      const r = rng(seed);
      const sample = generated(r);
      const template = templateFor(r);
      const scheme = resolveBarcodeScheme(parseBarcodeTable(TABLE), sample.channels);
      const time = Array.from(columnOf(sample, "Time"));
      const result = buildBarcodeGating(scheme, template, sample.arcsinhCofactor, {
        qc: true,
        channels: sample.channels,
        ranges: { Time: [Math.min(...time), Math.max(...time)] },
        qcFit: { coverage: 0.95, column: (key) => columnOf(sample, key) },
      });
      for (const f of result.qcFit?.fitted ?? []) {
        fittedGates++;
        const gate = Object.values(result.gates).find((g) => g.name === f.name) as PolyRectGate;
        const mask = getGateMask(gate, sample.gatingDataFor(gate));
        const values = columnOf(sample, FITTED[f.name]);
        const sorted = qcSortedFinite(values);
        const n = sorted.length;
        const k = f.tails === "both" ? Math.round((n * (1 - f.coverage)) / 2) : Math.round(n * (1 - f.coverage));
        const claimed = f.tails === "both" ? n - 2 * k : n - k;
        let held = 0, heldFinite = 0;
        for (let i = 0; i < mask.length; i++) if (mask[i]) { held++; if (Number.isFinite(values[i])) heldFinite++; }
        const lo = f.lo, hi = f.hi;
        const ties = sorted.filter((v) => v === lo).length > 1 || sorted.filter((v) => v === hi).length > 1;
        const where = `seed=${seed} ${f.name} (${f.tails}, ${f.coverage}, n=${n}, lo=${lo}, hi=${hi})`;
        if (heldFinite < claimed) bad.push(`${where}: holds ${heldFinite} finite values, fewer than the ${claimed} qcFitRange counts`);
        if (!ties && heldFinite !== claimed) bad.push(`${where}: holds ${heldFinite} with no tie at an edge, not ${claimed}`);
        if (!ties && Math.abs(heldFinite - f.coverage * n) > 1) bad.push(`${where}: holds ${heldFinite}, more than one event from ${f.coverage} x ${n}`);
        if (held !== heldFinite) bad.push(`${where}: holds ${held - heldFinite} events whose value is not finite`);
        // The Time stretch holds every event's Time.
        const xs = gate.vertices.map((v) => v[0]);
        if (!(Math.min(...xs) <= Math.min(...time) && Math.max(...xs) >= Math.max(...time))) bad.push(`${where}: its Time stretch leaves events out`);
        // The same thresholds as qcFitRange gives for the column.
        const want = qcFitRange(sorted, f.coverage, f.tails);
        if ("lo" in want && (want.lo !== lo || want.hi !== hi)) bad.push(`${where}: thresholds differ from qcFitRange's ${want.lo}..${want.hi}`);
      }
    }
    expect(bad).toEqual([]);
    expect(fittedGates).toBeGreaterThan(200);
  });
});
