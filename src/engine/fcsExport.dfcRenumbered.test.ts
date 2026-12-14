// An export of some of a file's parameters writes each FCS 2.0 $DFCiTOj under the export's parameter
// numbers when both parameters are exported, and leaves it out when either is not. Only an export of
// the original values carries it: compensated or display values are not to be compensated again.
import { describe, expect, it } from "vitest";
import { parseFcs, type FcsFile } from "./fcs";
import { Sample } from "./sample";
import { exportPopulationFcs } from "./fcsExport";
import { columnsForGate, getGateMask } from "./gates";
import type { PolyRectGate } from "./models";

const toAB = (u8: Uint8Array): ArrayBuffer =>
  u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

describe("$DFCiTOj in an export of a channel subset", () => {
  it("renumbers a pair that is exported and drops a pair that is not", () => {
    // Two raw detectors, which GateLab does not offer as channels, and two unmixed channels,
    // which are exported as $P1 and $P2.
    const names = ["V1-A", "V2-A", "FL3-A", "FL4-A"];
    const fcs: FcsFile = {
      version: "FCS2.0",
      nEvents: 2,
      channels: names.map((name, index) => ({ index, name, marker: [null, null, "FITC-A", "PE-A"][index], bits: 32, range: 262144 })),
      keywords: { $DFC3TO4: "12.5", $DFC4TO3: "3.5", $DFC1TO3: "7", $DFC2TO1: "9" },
      columns: names.map((_, c) => Float32Array.from([c + 1, c + 5])),
      spillover: null,
      instrument: "flow",
    };
    const sample = new Sample(fcs);
    expect(sample.channels.map((c) => c.pnn)).toEqual(["FL3-A", "FL4-A"]);

    const out = parseFcs(toAB(exportPopulationFcs(sample, null, "original")));
    expect(out.channels.map((c) => c.name)).toEqual(["FL3-A", "FL4-A"]);
    const dfc = Object.fromEntries(Object.entries(out.keywords).filter(([k]) => /^\$DFC\d+TO\d+$/i.test(k)));
    expect(dfc).toEqual({ $DFC1TO2: "12.5", $DFC2TO1: "3.5" });
  });

  it("is written on an original export only, not on compensated or display values (FCS-4)", () => {
    const names = ["FL1-A", "FL2-A"];
    const fcs: FcsFile = {
      version: "FCS2.0",
      nEvents: 3,
      channels: names.map((name, index) => ({ index, name, marker: ["CD4", "CD8"][index], bits: 32, range: 262144 })),
      keywords: { $DFC1TO2: "12.5", $DFC2TO1: "3.5", $SPILLOVER: "2,FL1-A,FL2-A,1,0.125,0.035,1" },
      columns: [Float32Array.from([100, 2000, 30000]), Float32Array.from([50, 500, 5000])],
      spillover: { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.125], [0.035, 1]] },
      instrument: "flow",
    };
    const sample = new Sample(fcs);
    // A rectangle on FL1-A 0..5000 x FL2-A 0..1000 holds the first two events.
    const gate: PolyRectGate = {
      gate_id: "g", name: "CD4_positive", gate_type: "rectangle", x_channel: sample.channels[0].key, y_channel: sample.channels[1].key,
      space: "raw", vertices: [[0, 0], [5000, 0], [5000, 1000], [0, 1000]], color: "#000", label_offset: null,
    };
    const mask = getGateMask(gate, columnsForGate(sample.gateAssayData(), gate));
    expect(Array.from(mask)).toEqual([1, 1, 0]);
    sample.setCompensation(true);
    const dfcOf = (assay: "original" | "compensated" | "display") => {
      const out = parseFcs(toAB(exportPopulationFcs(sample, mask, assay)));
      expect(out.nEvents).toBe(2);
      expect(out.keywords["GATELAB_ASSAY"]).toBe(assay);
      return Object.fromEntries(Object.entries(out.keywords).filter(([k]) => /^\$?DFC\d+TO\d+$/i.test(k)));
    };
    expect(dfcOf("original")).toEqual({ $DFC1TO2: "12.5", $DFC2TO1: "3.5" });
    expect(dfcOf("compensated")).toEqual({});
    expect(dfcOf("display")).toEqual({});
  });
});
