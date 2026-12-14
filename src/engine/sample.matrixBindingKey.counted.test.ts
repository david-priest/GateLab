// Display-space state (a Division fit, a pending gate edit, the plot's density cache) is kept only
// while Sample.displayCoordinateBindingKey for its channel is unchanged. Every Compensated layer
// computed from a matrix had the one key "compensated:legacy-embedded-fcs", so when a workspace's
// matrix replaced the file's own the key stayed the same over other values. A matrix other than
// the file's own now has a key of its own; the file's own keeps the key it always had, so what was
// saved under it still matches.
//
// Six events: FL1-A = 1,000 and FL2-A = 150, 250, ..., 650. The file's matrix spills FL1-A into
// FL2-A at 5% (compensated FL2-A = 100, ..., 600); the workspace's at 10% (50, ..., 550). The raw
// gate FL1-A 500-1,500 x FL2-A 120-380 holds 2 events under the file's matrix (200, 300) and 3
// under the workspace's (150, 250, 350).

import { describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { getGateMask } from "./gates";
import { newGate, type Gate } from "./models";
import { Sample } from "./sample";

function flowFcs(): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: 6,
    instrument: "flow",
    keywords: {},
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262_144 },
      { index: 1, name: "FL1-A", marker: null, bits: 32, range: 262_144 },
      { index: 2, name: "FL2-A", marker: null, bits: 32, range: 262_144 },
    ],
    columns: [
      Float32Array.from([100, 100, 100, 100, 100, 100]),
      Float32Array.from([1000, 1000, 1000, 1000, 1000, 1000]),
      Float32Array.from([150, 250, 350, 450, 550, 650]),
    ],
    spillover: { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] },
  };
}

const gate = (): Gate => ({
  ...newGate("CD4_positive", "rectangle", "FL1-A", "FL2-A", [[500, 120], [1500, 120], [1500, 380], [500, 380]]),
  space: "raw",
});

const count = (sample: Sample): number => {
  const g = gate();
  return getGateMask(g, sample.gateAssayData().forGate(g)).reduce((total, inside) => total + inside, 0);
};

const WORKSPACE_MATRIX = { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0, 1]] };

describe("the display-coordinate key of a Compensated layer computed from a matrix", () => {
  it("changes when a workspace's matrix replaces the file's, and comes back with the file's", () => {
    const sample = new Sample(flowFcs());
    sample.setCompensation(true);
    expect(count(sample)).toBe(2);
    const underOwn = sample.displayCoordinateBindingKey("FL2-A");
    expect(JSON.parse(underOwn)[0]).toBe("compensated:legacy-embedded-fcs");
    const snapshot = sample.spilloverSnapshot();

    sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace", { replaceEmbedded: true });
    sample.setCompensation(true);
    expect(count(sample)).toBe(3);
    const underWorkspace = sample.displayCoordinateBindingKey("FL2-A");
    expect(underWorkspace).not.toBe(underOwn);
    expect(sample.displayTransformContextKey).not.toContain("legacy-embedded-fcs");

    sample.restoreSpillover(snapshot);
    expect(count(sample)).toBe(2);
    expect(sample.displayCoordinateBindingKey("FL2-A")).toBe(underOwn);
  });

  it("tells two workspace matrices apart and keeps one key for a matrix equal to the file's", () => {
    const sample = new Sample(flowFcs());
    sample.setCompensation(true);
    const underOwn = sample.displayCoordinateBindingKey("FL2-A");

    sample.installExternalSpillover({ channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] }, "the same matrix", { replaceEmbedded: true });
    sample.setCompensation(true);
    expect(count(sample)).toBe(2);
    expect(sample.displayCoordinateBindingKey("FL2-A")).toBe(underOwn);

    sample.installExternalSpillover(WORKSPACE_MATRIX, "treated", { replaceEmbedded: true });
    sample.setCompensation(true);
    const underTreated = sample.displayCoordinateBindingKey("FL2-A");
    sample.installExternalSpillover({ channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.15], [0, 1]] }, "control", { replaceEmbedded: true });
    sample.setCompensation(true);
    // FL2-A = 0, 100, ..., 500 (none negative, so the logicle width is the same): 200 and 300 are inside.
    expect(count(sample)).toBe(2);
    expect(sample.displayCoordinateBindingKey("FL2-A")).not.toBe(underTreated);
    expect(sample.displayCoordinateBindingKey("FL2-A")).not.toBe(underOwn);
  });

  it("names a matrix the file does not carry by the matrix", () => {
    const fcs = flowFcs();
    fcs.spillover = null;
    const sample = new Sample(fcs);
    sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace");
    sample.setCompensation(true);
    expect(count(sample)).toBe(3);
    expect(sample.legacyCompensatedBindingKey).toBe(`compensated:legacy-matrix:${JSON.stringify([["FL1-A", "FL2-A"], [[1, 0.1], [0, 1]]])}`);
    expect(JSON.parse(sample.displayCoordinateBindingKey("FL2-A"))[0]).toBe(sample.legacyCompensatedBindingKey);
  });
});
