// An instrument-mode change that makes the compensated layer stale puts the file on Original;
// a later change under which the same layer fits puts it back on that layer (CI-1). A choice made
// in between (compensation turned off, the layer replaced) is not undone by the return.
import { describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { Sample } from "./sample";

function flowFile(): FcsFile {
  return {
    version: "FCS3.1", nEvents: 2, instrument: "flow", keywords: { $FIL: "D1.fcs" },
    spillover: { channels: ["PE-A", "APC-A"], matrix: [[1, 0.1], [0, 1]] },
    channels: ["FSC-A", "PE-A", "APC-A"].map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: [Float32Array.from([50_000, 60_000]), Float32Array.from([100, 400]), Float32Array.from([200, 800])],
  } as FcsFile;
}
const apc = (s: Sample) => Array.from(s.rawColumnData(s.index("APC-A")!));

describe("compensated layer across an instrument-mode change (CI-1)", () => {
  it("leaves the layer while read as CyTOF and returns to it when read as flow again", () => {
    const s = new Sample(flowFile());
    s.setCompensation(true);
    expect(apc(s)).toEqual([190, 760]);
    s.setInstrumentMode("cytof");
    expect(s.compensationEnabled).toBe(false);
    expect(apc(s)).toEqual([200, 800]);
    s.setInstrumentMode("auto");
    expect(s.compensationEnabled).toBe(true);
    expect(apc(s)).toEqual([190, 760]);
    // Read as flow by hand from auto: the layer fits throughout, nothing changes.
    s.setInstrumentMode("flow");
    expect(s.compensationEnabled).toBe(true);
  });

  it("stays on Original when compensation was turned off while read as CyTOF", () => {
    const s = new Sample(flowFile());
    s.setCompensation(true);
    s.setInstrumentMode("cytof");
    s.setCompensation(false);
    s.setInstrumentMode("auto");
    expect(s.compensationEnabled).toBe(false);
    expect(apc(s)).toEqual([200, 800]);
  });

  it("does not compensate a file that was on Original before the round trip", () => {
    const s = new Sample(flowFile());
    s.setCompensation(true);
    s.setCompensation(false);
    s.setInstrumentMode("cytof");
    s.setInstrumentMode("auto");
    expect(s.compensationEnabled).toBe(false);
    expect(apc(s)).toEqual([200, 800]);
  });

  it("does not revive a layer removed while read as CyTOF", () => {
    const s = new Sample(flowFile());
    s.setCompensation(true);
    s.setInstrumentMode("cytof");
    s.removeCompensatedLayer();
    s.setInstrumentMode("auto");
    expect(s.compensationEnabled).toBe(false);
    expect(apc(s)).toEqual([200, 800]);
  });
});
