// IMG-5 (second code review, 2026-12-12). For a file whose FCS has no WaveformPresent column, an
// event without an image must stay "no image" across save and reopen, not become "no object". The
// count channel holds 0 for an event without an image (App's derived-channel effect writes the
// worker's 255 as 0), so the reopen has to tell the two apart by some other record.
//
// Three synthetic events: event 0 one object, event 1 no image (the worker's 255), event 2 two
// objects. The channels are written as App writes them, saved by value and decoded onto a fresh
// Sample of the same FCS, as a reopened workspace is.

import { describe, expect, it } from "vitest";
import type { FcsFile } from "../../engine/fcs";
import { CELL_CLASS, classifyCells } from "../../engine/cellClass";
import {
  DERIVED_CELL_CLASS,
  DERIVED_OBJECT_AREA,
  DERIVED_OBJECT_COUNT,
  countFromDerivedChannels,
  decodeDerivedChannel,
  encodeDerivedChannel,
} from "../../engine/derivedChannels";
import { Sample } from "../../engine/sample";

const fcs = (): FcsFile => ({
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords: {},
  channels: [{ index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 }],
  columns: [Float32Array.from([100, 200, 300])],
  spillover: null,
});

describe("IMG-5 the single-cell class across save and reopen without WaveformPresent", () => {
  it("an event without an image stays 'no image' after save and reopen, not 'no object' [IMG-5]", () => {
    const counted = Uint8Array.from([1, 255, 2]);
    const session = new Sample(fcs());
    const before = classifyCells(session.fcs, counted, null);
    expect(Array.from(before.classes)).toEqual([CELL_CLASS.single, CELL_CLASS.noImage, CELL_CLASS.multiple]);
    // As App writes them (App.tsx, the derived-channel effect).
    session.addDerivedChannel({ name: DERIVED_OBJECT_COUNT, feature: "ObjectCount", range: 8, values: Uint8Array.from(counted, (c) => (c === 255 ? 0 : c)) });
    session.addDerivedChannel({ name: DERIVED_OBJECT_AREA, feature: "ObjectArea", range: 400, values: Uint32Array.from([120, 0, 300]) });
    session.addDerivedChannel({ name: DERIVED_CELL_CLASS, feature: "CellClass", range: 5, values: before.classes });

    const reopened = new Sample(fcs());
    for (const record of session.derivedChannels().map(encodeDerivedChannel)) reopened.addDerivedChannel(decodeDerivedChannel(record, 3));
    const restored = countFromDerivedChannels(reopened, null);
    expect(restored).not.toBeNull();
    const after = classifyCells(reopened.fcs, restored!.objectCount, null);
    expect(Array.from(after.classes)).toEqual(Array.from(before.classes));
  });
});
