// An FCS export of a file whose stored values it states are already compensated
// (Sample.storedCompensation) says so: its "original" values are written as GATELAB_ASSAY
// "compensated", with no $SPILLOVER to apply to them. Written as "original" beside the source's
// matrix, they reopened as raw values and were compensated again (C-D4, CI-4; David, 2026-12-15).
// Synthetic events only.

import { describe, expect, it } from "vitest";
import {
  FLOW_GATE_RECT, counted, flowCompensated, flowFcsBytes, flowStored, insideRect, keyOf, openBytes, rectGate, withDetectors,
} from "../invariants/compTransformFixtures";
import { exportPopulationFcsCombined, exportPopulationFcs } from "./fcsExport";

const compensatedOnce = flowCompensated();
const stating = (keywords: [string, string][]) =>
  openBytes(flowFcsBytes({ stored: withDetectors(flowStored(), compensatedOnce), keywords }));
const gateOn = (s: ReturnType<typeof openBytes>) => rectGate("CD4_CD8", keyOf(s, "FL2-A"), keyOf(s, "FL3-A"), FLOW_GATE_RECT);
const all = (s: ReturnType<typeof openBytes>) => new Uint8Array(s.fcs.nEvents).fill(1);

describe("FCS export of values already compensated", () => {
  it.each([
    ["GATELAB_ASSAY", [["GATELAB_ASSAY", "compensated"]]],
    ["GATELABR_COMPENSATED_VALUES", [["GATELABR_COMPENSATED_VALUES", "compensated: the assay `compcounts`, written as drawn, compensation off"]]],
  ] as [string, [string, string][]][])("writes a file stating %s's values as compensated, with no matrix, and reopened it is still refused", (_keyword, keywords) => {
    const source = stating(keywords);
    const reopened = openBytes(exportPopulationFcs(source, null, "original"));
    expect(reopened.fcs.keywords.GATELAB_ASSAY).toBe("compensated");
    expect(reopened.fcs.keywords.$SPILLOVER).toBeUndefined();
    expect(reopened.spillover).toBeNull();
    expect(reopened.storedCompensation).not.toBeNull();
    expect(() => reopened.setCompensation(true)).toThrow(/already compensated/);
    expect(counted(reopened, gateOn(reopened))).toEqual(insideRect(compensatedOnce[1], compensatedOnce[2], FLOW_GATE_RECT));
  });

  it("still writes a raw file as original, with its matrix", () => {
    const raw = openBytes(flowFcsBytes());
    const reopened = openBytes(exportPopulationFcs(raw, null, "original"));
    expect(reopened.fcs.keywords.GATELAB_ASSAY).toBe("original");
    expect(reopened.spillover).not.toBeNull();
    expect(reopened.storedCompensation).toBeNull();
  });

  it("pools files that all hold compensated values as compensated, and refuses to pool them with raw ones", () => {
    const a = stating([["GATELAB_ASSAY", "compensated"]]);
    const b = stating([["GATELAB_ASSAY", "compensated"]]);
    const pooled = openBytes(exportPopulationFcsCombined([{ sample: a, mask: all(a), name: "D1" }, { sample: b, mask: all(b), name: "D2" }], "original"));
    expect(pooled.fcs.keywords.GATELAB_ASSAY).toBe("compensated");
    expect(pooled.spillover).toBeNull();
    const raw = openBytes(flowFcsBytes());
    expect(() => exportPopulationFcsCombined([{ sample: a, mask: all(a), name: "D1" }, { sample: raw, mask: all(raw), name: "D3" }], "original"))
      .toThrow(/already compensated[\s\S]*No file was written/);
  });
});
