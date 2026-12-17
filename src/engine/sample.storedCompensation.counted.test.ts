// A file whose stored values it states are already compensated (GATELAB_ASSAY "compensated",
// GateLab's Compensated FCS export; GATELABR_COMPENSATED_VALUES, GateLabR's gatelabWriteWorkspace()
// from a compensated assay) is never compensated again: turning compensation on, installing a
// matrix and applying a profile are each refused with a sentence naming the keyword, and a gate
// drawn on the file counts the same events before and after (C-D4, CI-2, CI-4; David, 2026-12-15).
// Synthetic events only (invariants/compTransformFixtures.ts).

import { describe, expect, it } from "vitest";
import {
  FLOW_DETECTORS, FLOW_GATE_RECT, FLOW_SPILLOVER, WORKSPACE_SPILLOVER,
  applyProfile, counted, flowCompensated, flowFcsBytes, flowProfile, flowStored, insideRect, keyOf,
  openBytes, rectGate, withDetectors,
} from "../invariants/compTransformFixtures";
import { storedCompensationEvidence, storedCompensationRefusal } from "./sample";
import { CompensationManagerError } from "./compensationManager";

const compensatedOnce = flowCompensated();

/** D1's values compensated once with M1, stored, with these keywords and M1 as $SPILLOVER again. */
const fileStating = (keywords: [string, string][]) =>
  openBytes(flowFcsBytes({ stored: withDetectors(flowStored(), compensatedOnce), keywords }));

const gateOn = (s: ReturnType<typeof openBytes>) => rectGate("CD4_CD8", keyOf(s, "FL2-A"), keyOf(s, "FL3-A"), FLOW_GATE_RECT);
const expectedEvents = insideRect(compensatedOnce[1], compensatedOnce[2], FLOW_GATE_RECT);

describe("storedCompensationEvidence", () => {
  it("reads GATELAB_ASSAY compensated, in any case and spacing, and GATELABR_COMPENSATED_VALUES by its presence", () => {
    expect(storedCompensationEvidence({ GATELAB_ASSAY: "compensated" })).toEqual({ kind: "fcs-keyword", keyword: "GATELAB_ASSAY", value: "compensated" });
    expect(storedCompensationEvidence({ GATELAB_ASSAY: " Compensated " })?.keyword).toBe("GATELAB_ASSAY");
    expect(storedCompensationEvidence({ GATELABR_COMPENSATED_VALUES: "compensated: the assay `compcounts`" }))
      .toEqual({ kind: "fcs-keyword", keyword: "GATELABR_COMPENSATED_VALUES", value: "compensated: the assay `compcounts`" });
  });

  it("reads nothing from an original or display export, or from a file without either keyword", () => {
    expect(storedCompensationEvidence({ GATELAB_ASSAY: "original" })).toBeNull();
    expect(storedCompensationEvidence({ GATELAB_ASSAY: "display" })).toBeNull();
    expect(storedCompensationEvidence({ $SPILLOVER: "2,A,B,1,0.1,0.2,1", "APPLY COMPENSATION": "TRUE" })).toBeNull();
  });

  it("refuses in a sentence naming the keyword and its value", () => {
    const evidence = storedCompensationEvidence({ GATELAB_ASSAY: "compensated" })!;
    expect(storedCompensationRefusal(evidence)).toBe(
      "The file's values are already compensated (its FCS keyword GATELAB_ASSAY is \"compensated\"); compensating them again is refused.",
    );
  });
});

describe.each([
  ["GATELAB_ASSAY", [["GATELAB_ASSAY", "compensated"]]],
  ["GATELABR_COMPENSATED_VALUES", [["GATELABR_COMPENSATED_VALUES", "compensated: the assay `compcounts`, written as drawn, compensation off"]]],
] as [string, [string, string][]][])("a file stating %s beside its $SPILLOVER", (keyword, keywords) => {
  it("opens on its values as stored, recorded as compensated, its matrix kept and not applied", () => {
    const s = fileStating(keywords);
    expect(s.storedCompensation).toMatchObject({ kind: "fcs-keyword", keyword });
    expect(s.spillover).not.toBeNull();
    expect(s.activeLayer).toBe("original");
    expect(counted(s, gateOn(s))).toEqual(expectedEvents);
  });

  it("refuses compensation turned on, naming the keyword, and the gate counts the same events", () => {
    const s = fileStating(keywords);
    const gate = gateOn(s);
    expect(() => s.setCompensation(true)).toThrow(new RegExp(`${keyword}[\\s\\S]*compensating them again is refused`));
    expect(s.compensationEnabled).toBe(false);
    expect(counted(s, gate)).toEqual(expectedEvents);
    s.setCompensation(false); // off stays allowed
    expect(counted(s, gate)).toEqual(expectedEvents);
  });

  it("refuses a matrix installed over them, leaving the file's own in place", () => {
    const s = fileStating(keywords);
    const before = s.spillover;
    expect(() => s.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: WORKSPACE_SPILLOVER }, "Workspace matrix", { replaceEmbedded: true }))
      .toThrow(new RegExp(keyword));
    expect(s.spillover).toBe(before);
    expect(s.spilloverOrigin.kind).toBe("fcs");
    expect(counted(s, gateOn(s))).toEqual(expectedEvents);
  });

  it("refuses a profile applied to them before anything is solved, installing no layer", async () => {
    const s = fileStating(keywords);
    const refusal = await applyProfile(await flowProfile(FLOW_SPILLOVER), [s]).then(() => null, (e: unknown) => e);
    expect(refusal).toBeInstanceOf(CompensationManagerError);
    expect((refusal as CompensationManagerError).code).toBe("stored-values-compensated");
    expect(String(refusal)).toMatch(new RegExp(keyword));
    expect(s.compensatedLayerStatus().state).toBe("missing");
    expect(counted(s, gateOn(s))).toEqual(expectedEvents);
  });
});

describe("a profile applied to several files, one of them already compensated", () => {
  it("is refused as a whole: the raw file is not compensated either", async () => {
    const raw = openBytes(flowFcsBytes());
    const done = fileStating([["GATELAB_ASSAY", "compensated"]]);
    await expect(applyProfile(await flowProfile(FLOW_SPILLOVER), [raw, done])).rejects.toThrow(/GATELAB_ASSAY/);
    expect(raw.compensatedLayerStatus().state).toBe("missing");
    expect(raw.activeLayer).toBe("original");
  });
});
