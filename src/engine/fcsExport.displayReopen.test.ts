// GateLab's display FCS export, opened again, gives the same values per channel and the same
// memberships, event by event, for gates recorded in display space (decision 6, 2026-12-16; T-D1).
// Synthetic mass cytometry files (donors D1/D2), original and compensated layers, cofactors 5 and 10.

import { describe, expect, it } from "vitest";
import { parseFcs } from "./fcs";
import { exportPopulationFcs } from "./fcsExport";
import { Sample } from "./sample";
import { coreReducer, initialCoreState } from "../store";
import { fileGateTransforms, recordLegacyCytofTransforms } from "../gating/cytofGateTransforms";
import {
  CYTOF_CHANNELS,
  cytofSample,
  differingEvents,
  fileTree,
  installCytofLayer,
  masksByPath,
  oneTreeLoad,
} from "../gating/cytofGateTransforms.fixture";

const reopen = (bytes: Uint8Array) => new Sample(parseFcs(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer));

describe("a display export reopened", () => {
  it("draws every channel as stored and holds the same events in every gate recorded in display space", () => {
    for (const [donor, cofactor, compensated] of [[1, 5, false], [2, 10, false], [1, 5, true], [2, 10, true]] as const) {
      const label = `D${donor} cofactor ${cofactor}${compensated ? " compensated" : ""}`;
      const s = cytofSample(donor, cofactor);
      if (compensated) installCytofLayer(s, cofactor, true);
      const r = reopen(exportPopulationFcs(s, null, "display"));
      expect(r.storedDisplayCofactor, label).toBe(cofactor);
      expect(r.activeLayer, label).toBe("original");
      for (const name of CYTOF_CHANNELS) {
        expect(r.transformSpec(name), `${label} ${name}`).toEqual(s.transformSpec(name));
        expect(r.displayColumn(r.index(name)!), `${label} ${name}`).toEqual(s.displayColumn(s.index(name)!));
      }
      // The legacy tree, and the same tree with each gate's transform recorded (as on open):
      // rectangles, a polygon, an ellipse, a quadrant, raw-only and raw-plus-metal gates.
      const legacy = coreReducer(initialCoreState(), oneTreeLoad());
      const recorded = coreReducer(initialCoreState(), recordLegacyCytofTransforms(oneTreeLoad(), [fileGateTransforms("D", `D${donor}.fcs`, s)]).load);
      expect(Object.values(recorded.gates).every((g) => g.space === "display" && g.transforms), label).toBe(true);
      for (const state of [recorded, legacy]) {
        const tree = fileTree(state, "D");
        const was = masksByPath(s, tree);
        const now = masksByPath(r, tree);
        expect([...now.keys()]).toEqual([...was.keys()]);
        for (const [path, mask] of was) expect(differingEvents(mask, now.get(path)), `${label} ${path}`).toEqual([]);
        // Not vacuous: the populations hold events.
        expect([...was.values()].some((mask) => mask.some((v) => v)), label).toBe(true);
      }
    }
  });

  it("holds the same events for a population exported alone", () => {
    const s = cytofSample(1, 5);
    const state = coreReducer(initialCoreState(), recordLegacyCytofTransforms(oneTreeLoad(), [fileGateTransforms("D", "D1.fcs", s)]).load);
    const tree = fileTree(state, "D");
    const masks = masksByPath(s, tree);
    const cells = [...masks].find(([path]) => path.split(" > ").pop() === "Cells")![1];
    const r = reopen(exportPopulationFcs(s, cells, "display"));
    const kept = [...cells.keys()].filter((i) => cells[i]);
    expect(r.fcs.nEvents).toBe(kept.length);
    const now = masksByPath(r, tree);
    for (const [path, mask] of masks) {
      const want = Uint8Array.from(kept, (i) => mask[i]);
      expect(differingEvents(want, now.get(path)), path).toEqual([]);
    }
  });
});
