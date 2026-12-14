// Removing derived channels from a Sample (used when a file's cell images are replaced by another
// recording, so the counts made from the old one stop describing the file). A rectangle gate on
// a derived channel is drawn and its events counted before and after.

import { describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { gateMaskRectangle } from "./gates";
import { Sample } from "./sample";

function flowFile(): FcsFile {
  const names = ["FSC-A", "SSC-A", "CD4"];
  return {
    version: "FCS3.1", nEvents: 6, instrument: "flow", keywords: {}, spillover: null,
    channels: names.map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: [
      Float32Array.from([10, 20, 30, 40, 50, 60]),
      Float32Array.from([15, 25, 35, 45, 55, 65]),
      Float32Array.from([100, 200, 300, 400, 500, 600]),
    ],
  };
}

const sum = (mask: ArrayLike<number>) => Array.from(mask).reduce((a, b) => a + b, 0);

describe("Sample.removeDerivedChannels", () => {
  it("drops the named derived channels, keeps the file's, and moves a later derived channel up with its settings", () => {
    const s = new Sample(flowFile());
    s.addDerivedChannel({ name: "Objects in image", feature: "ObjectCount", range: 8, values: Uint8Array.from([1, 2, 1, 0, 3, 1]) });
    s.addDerivedChannel({ name: "Single cell class", feature: "CellClass", range: 5, values: Uint8Array.from([0, 2, 0, 3, 2, 0]) });
    const simIdx = s.addDerivedChannel({ name: "Similar to D1", feature: "Similarity", range: 10, values: Float32Array.from([0, 5, 1, 9, 2, 0]) });
    expect(simIdx).toBe(5);
    s.setFeatureScale(simIdx, "arcsinh");
    expect(s.featureScale(simIdx)).toBe("arcsinh");
    // Control: a rectangle on count 1.5..3.5 against FSC-A holds events 1 and 4.
    const countIdx = s.index("Objects in image")!;
    expect(sum(gateMaskRectangle(s.gatingColumn(countIdx), s.gatingColumn(0), [[1.5, 0], [3.5, 100]]))).toBe(2);
    // A rectangle on similarity 0.5..5.5 holds events 1, 2 and 4 (values 5, 1, 2).
    const simGate: [[number, number], [number, number]] = [[0.5, 0], [5.5, 100]];
    expect(Array.from(gateMaskRectangle(s.gatingColumn(simIdx), s.gatingColumn(0), simGate))).toEqual([0, 1, 1, 0, 1, 0]);

    let revisions = 0;
    s.subscribeDataRevision(() => { revisions++; });
    // A file channel's name and an absent name are ignored.
    expect(s.removeDerivedChannels(["Objects in image", "Single cell class", "FSC-A", "Not a channel"])).toBe(2);
    expect(revisions).toBe(1);
    expect(s.channels.map((c) => c.key)).toEqual(["FSC-A", "SSC-A", "CD4", "Similar to D1"]);
    expect(s.fcs.channels.map((c) => c.index)).toEqual([0, 1, 2, 3]);
    expect(s.fcs.columns.length).toBe(4);
    expect(s.index("Objects in image")).toBeUndefined();
    expect(s.index("Single cell class")).toBeUndefined();
    expect(s.derivedChannels().map((d) => d.name)).toEqual(["Similar to D1"]);
    // The file's own channels are untouched.
    expect(Array.from(s.rawColumnData(2))).toEqual([100, 200, 300, 400, 500, 600]);
    expect(s.isDerivedChannel(2)).toBe(false);
    // The similarity channel is now index 3, with its values, its arcsinh axis and its gate's events.
    const movedIdx = s.index("Similar to D1")!;
    expect(movedIdx).toBe(3);
    expect(s.isDerivedChannel(movedIdx)).toBe(true);
    expect(Array.from(s.rawColumnData(movedIdx))).toEqual([0, 5, 1, 9, 2, 0]);
    expect(s.featureScale(movedIdx)).toBe("arcsinh");
    expect(Array.from(gateMaskRectangle(s.gatingColumn(movedIdx), s.gatingColumn(0), simGate))).toEqual([0, 1, 1, 0, 1, 0]);

    // Nothing left to remove: no change, no revision.
    expect(s.removeDerivedChannels(["Objects in image"])).toBe(0);
    expect(revisions).toBe(1);
    // Written again (a count of the new recording), the channel goes on the end with its new values.
    const again = s.addDerivedChannel({ name: "Objects in image", feature: "ObjectCount", range: 8, values: Uint8Array.from([2, 0, 1, 0, 1, 1]) });
    expect(again).toBe(4);
    expect(sum(gateMaskRectangle(s.gatingColumn(again), s.gatingColumn(0), [[1.5, 0], [3.5, 100]]))).toBe(1);
  });
});
