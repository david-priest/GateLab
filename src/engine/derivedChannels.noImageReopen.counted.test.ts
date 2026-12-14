// A file whose FCS has no WaveformPresent column (cell images attached to an FCS that lacks it):
// across save and reopen, an event without an image stays "no image" and an imaged event without
// an object stays "no object". The count channel holds 0 for both (as Chorus's own features read on
// an event without an image), so the reopen tells them apart by the saved Single cell class channel.
//
// Four events, as counted this session: event 0 one object, event 1 no image (the worker's 255),
// event 2 two objects, event 3 imaged with no object. Gates on the class channel are drawn and
// their events counted before saving and after reopening.

import { describe, expect, it } from "vitest";
import type { FcsFile } from "./fcs";
import { CELL_CLASS, classifyCells } from "./cellClass";
import { DERIVED_CELL_CLASS, DERIVED_OBJECT_AREA, DERIVED_OBJECT_COUNT, countFromDerivedChannels, decodeDerivedChannel, encodeDerivedChannel } from "./derivedChannels";
import { gateMaskRectangle } from "./gates";
import { Sample } from "./sample";

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 4,
  instrument: "flow",
  keywords: {},
  channels: [{ index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 }],
  columns: [Float32Array.from([100, 200, 300, 400])],
  spillover: null,
});

/** The channels as App writes them from a count: no image counts 0 objects and 0 area. */
function writeCountChannels(sample: Sample, objectCount: Uint8Array, objectArea: Uint32Array): void {
  const classes = classifyCells(sample.fcs, objectCount, null);
  sample.addDerivedChannel({ name: DERIVED_OBJECT_COUNT, feature: "ObjectCount", range: 8, values: Uint8Array.from(objectCount, (c) => (c === 255 ? 0 : c)) });
  sample.addDerivedChannel({ name: DERIVED_OBJECT_AREA, feature: "ObjectArea", range: 400, values: objectArea });
  sample.addDerivedChannel({ name: DERIVED_CELL_CLASS, feature: "CellClass", range: 5, values: classes.classes });
}

/** Events in a rectangle on the class channel from lo to hi, against FSC-A. */
function eventsOnClass(sample: Sample, lo: number, hi: number): number {
  const idx = sample.index(DERIVED_CELL_CLASS)!;
  return gateMaskRectangle(sample.gatingColumn(idx), sample.gatingColumn(0), [[lo, 0], [hi, 1000]]).reduce((n, v) => n + v, 0);
}

describe("the count restored from a reopened file without WaveformPresent", () => {
  it("keeps an event without an image as 'no image', apart from an imaged event without an object", () => {
    const counted = Uint8Array.from([1, 255, 2, 0]);
    const session = new Sample(fcs());
    writeCountChannels(session, counted, Uint32Array.from([120, 0, 300, 0]));
    expect(Array.from(classifyCells(session.fcs, counted, null).classes)).toEqual([CELL_CLASS.single, CELL_CLASS.noImage, CELL_CLASS.multiple, CELL_CLASS.noObject]);
    // Before saving: one event in the "no object" gate (3), one in the "no image" gate (4).
    expect(eventsOnClass(session, 2.5, 3.5)).toBe(1);
    expect(eventsOnClass(session, 3.5, 4.5)).toBe(1);

    // Saved by value and reopened onto the same FCS.
    const reopened = new Sample(fcs());
    for (const record of session.derivedChannels().map(encodeDerivedChannel)) reopened.addDerivedChannel(decodeDerivedChannel(record, 4));
    const restored = countFromDerivedChannels(reopened, null)!;
    expect(Array.from(restored.objectCount)).toEqual([1, 255, 2, 0]);
    // App rewrites the class channel from the restored count at the current strictness.
    const classes = classifyCells(reopened.fcs, restored.objectCount, null);
    reopened.addDerivedChannel({ name: DERIVED_CELL_CLASS, feature: "CellClass", range: 5, values: classes.classes });
    expect(eventsOnClass(reopened, 2.5, 3.5)).toBe(1);
    expect(eventsOnClass(reopened, 3.5, 4.5)).toBe(1);
  });

  it("reads 0 as a measured zero when no class channel was saved", () => {
    const s = new Sample(fcs());
    s.addDerivedChannel({ name: DERIVED_OBJECT_COUNT, feature: "ObjectCount", range: 8, values: Uint8Array.from([1, 0, 2, 0]) });
    s.addDerivedChannel({ name: DERIVED_OBJECT_AREA, feature: "ObjectArea", range: 400, values: Uint32Array.from([120, 0, 300, 0]) });
    expect(Array.from(countFromDerivedChannels(s, null)!.objectCount)).toEqual([1, 0, 2, 0]);
  });
});
