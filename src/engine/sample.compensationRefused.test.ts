// A request to compensate a file whose matrix cannot be applied is refused with the reason, never
// passed over (C-D3). A file without a matrix is left on its stored values, as before.
import { describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { Sample } from "./sample";

function flowFile(spillover: FcsFile["spillover"]): FcsFile {
  return {
    version: "FCS3.1", nEvents: 2, instrument: "flow", keywords: { $FIL: "D1.fcs" }, spillover,
    channels: ["FSC-A", "PE-A", "APC-A"].map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: [Float32Array.from([50_000, 60_000]), Float32Array.from([100, 400]), Float32Array.from([200, 800])],
  } as FcsFile;
}
const M1 = { channels: ["PE-A", "APC-A"], matrix: [[1, 0.1], [0, 1]] };

describe("Sample.setCompensation(true) that cannot be honoured (C-D3)", () => {
  it("refuses a flow matrix on a file read as CyTOF, saying how the instrument was set", () => {
    const s = new Sample(flowFile(M1));
    s.setInstrumentMode("cytof");
    expect(() => s.setCompensation(true)).toThrow(
      "The spillover matrix applies to flow data, and this file is read as CyTOF (chosen by hand), so it was not compensated.",
    );
    expect(s.compensationEnabled).toBe(false);
    expect(Array.from(s.rawColumnData(s.index("APC-A")!))).toEqual([200, 800]);
  });

  it("leaves a file without a matrix on its stored values without a word, as before", () => {
    const s = new Sample(flowFile(null));
    expect(() => s.setCompensation(true)).not.toThrow();
    expect(s.compensationEnabled).toBe(false);
  });

  it("compensates a flow file with its matrix, once", () => {
    const s = new Sample(flowFile(M1));
    s.setCompensation(true);
    expect(Array.from(s.rawColumnData(s.index("APC-A")!))).toEqual([190, 760]);
  });
});
