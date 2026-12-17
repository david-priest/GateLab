// Sample.displayTransformSnapshot and restoreDisplayTransforms: a change of a file's display
// transforms that is put back leaves the display, and the events a gate drawn on it holds, as they
// were. Synthetic flow file D1 (generated events), with and without shared scales; synthetic CyTOF
// file D2 for the cofactor.

import { describe, expect, it } from "vitest";
import { ChannelScales } from "./channelScales";
import type { FcsFile } from "./fcs";
import { Sample } from "./sample";

const N = 200;

function generated(seed: number, lo: number, hi: number): Float32Array {
  let x = seed;
  return Float32Array.from({ length: N }, () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return lo + (x / 2147483648) * (hi - lo);
  });
}

function flowFcs(): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: N,
    instrument: "flow",
    keywords: { $TOT: String(N) },
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "FL1-A", marker: null, bits: 32, range: 262144 },
      { index: 2, name: "FL2-A", marker: null, bits: 32, range: 262144 },
    ],
    columns: [generated(1, 0, 200000), generated(2, -300, 50000), generated(3, -300, 50000)],
    spillover: null,
  };
}

function cytofFcs(): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: N,
    instrument: "cytof",
    keywords: { $TOT: String(N), $CYT: "CyTOF" },
    channels: [
      { index: 0, name: "Nd142Di", marker: "CD3", bits: 32, range: 10000 },
      { index: 1, name: "Nd144Di", marker: "CD4", bits: 32, range: 10000 },
    ],
    columns: [generated(4, 0, 500), generated(5, 0, 500)],
    spillover: null,
  };
}

/** Events inside a rectangle drawn in display coordinates on two channels: the gate's count as drawn. */
function drawnCount(sample: Sample, x: number, y: number, box: [number, number, number, number]): number {
  const xs = sample.displayColumn(x);
  const ys = sample.displayColumn(y);
  let n = 0;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] >= box[0] && xs[i] <= box[1] && ys[i] >= box[2] && ys[i] <= box[3]) n++;
  }
  return n;
}

function display(sample: Sample): number[][] {
  return sample.channels.map((_, idx) => Array.from(sample.displayColumn(idx)));
}

describe("a file's display transforms put back as they were", () => {
  for (const shared of [false, true]) {
    it(`flow, ${shared ? "through shared scales" : "on the file alone"}: W, arcsinh, biexponential and cofactor`, () => {
      const sample = new Sample(flowFcs());
      const scales = new ChannelScales();
      if (shared) sample.attachChannelScales(scales);
      const fl1 = sample.index("FL1-A")!;
      const fl2 = sample.index("FL2-A")!;
      const fsc = sample.index("FSC-A")!;
      // A rectangle drawn around the middle of the cloud as the file is shown now.
      const xs = Array.from(sample.displayColumn(fl1)).sort((a, b) => a - b);
      const ys = Array.from(sample.displayColumn(fl2)).sort((a, b) => a - b);
      const box: [number, number, number, number] = [xs[50], xs[150], ys[50], ys[150]];
      const countBefore = drawnCount(sample, fl1, fl2, box);
      const displayBefore = display(sample);
      const keyBefore = sample.displayTransformContextKey;
      const snapshot = sample.displayTransformSnapshot();

      sample.setLogicleW(fl1, 1.7);
      sample.setFluorScale(fl2, "arcsinh");
      sample.setFluorCofactor(fl2, 37);
      sample.applyFluorBiex({ "FL1-A": { maxValue: 262144, pos: 4.42, neg: 0, widthBasis: -10, channelRange: 4096, tableChannels: 4096 } });
      sample.setScatterScale(fsc, "arcsinh");
      sample.setScatterCofactor(fsc, 900);
      // The change is visible: the same rectangle holds other events.
      expect(drawnCount(sample, fl1, fl2, box)).not.toBe(countBefore);

      sample.restoreDisplayTransforms(snapshot);
      expect(drawnCount(sample, fl1, fl2, box)).toBe(countBefore);
      expect(display(sample)).toEqual(displayBefore);
      expect(sample.displayTransformContextKey).toBe(keyBefore);
      expect(sample.displayTransformSnapshot()).toEqual(snapshot);
    });
  }

  it("CyTOF: the cofactor", () => {
    const sample = new Sample(cytofFcs());
    sample.attachChannelScales(new ChannelScales());
    const box: [number, number, number, number] = [1, 3, 1, 3];
    const countBefore = drawnCount(sample, 0, 1, box);
    const displayBefore = display(sample);
    const snapshot = sample.displayTransformSnapshot();
    const cofactor = sample.arcsinhCofactor;
    sample.setCytofCofactor(cofactor * 3);
    expect(drawnCount(sample, 0, 1, box)).not.toBe(countBefore);
    sample.restoreDisplayTransforms(snapshot);
    expect(sample.arcsinhCofactor).toBe(cofactor);
    expect(drawnCount(sample, 0, 1, box)).toBe(countBefore);
    expect(display(sample)).toEqual(displayBefore);
  });
});
