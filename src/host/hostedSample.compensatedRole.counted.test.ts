// A hosted assay whose role the host states as "compensated" (compcounts, gatelab_compensated) is
// never compensated again: the flow matrix the host sends is kept on the sample but turning
// compensation on, installing a matrix and applying a profile are refused with a sentence naming
// the assay and its role, and a gate drawn on it counts the same events before and after (CI-5;
// David, 2026-12-15). Synthetic events only (invariants/sharedCases.ts).

import { describe, expect, it } from "vitest";
import {
  FLOW_DETECTORS, FLOW_GATE_RECT, FLOW_SPILLOVER, WORKSPACE_SPILLOVER,
  applyProfile, counted, flowCompensated, flowProfile, flowStored, insideRect, keyOf, rectGate,
} from "../invariants/compTransformFixtures";
import { hostedDataset } from "../invariants/hostedPayloads";
import { hostedFlowCompcountsInput } from "../invariants/sharedCases";
import { loadHostedDataset } from "./hostedSample";
import type { Sample } from "../engine/sample";

async function drawn(assayId: string): Promise<Sample> {
  const { dataset, port } = hostedDataset(hostedFlowCompcountsInput());
  const [loaded] = await loadHostedDataset(port, dataset, undefined, assayId);
  return loaded.sample;
}

const gateOn = (s: Sample) => rectGate("CD4_CD8", keyOf(s, "FL2-A"), keyOf(s, "FL3-A"), FLOW_GATE_RECT);
const compensatedOnce = flowCompensated();
const onCompensated = insideRect(compensatedOnce[1], compensatedOnce[2], FLOW_GATE_RECT);

describe("a hosted assay the host calls compensated", () => {
  it("is drawn as stored, recorded by its id and role, with the host's matrix kept and not applied", async () => {
    const s = await drawn("compcounts");
    expect(s.storedCompensation).toEqual({ kind: "hosted-assay", assayId: "compcounts", role: "compensated" });
    expect(s.spillover).not.toBeNull();
    expect(s.activeLayer).toBe("original");
    expect(counted(s, gateOn(s))).toEqual(onCompensated);
  });

  it("refuses compensation turned on, naming the assay and its role, and the gate counts the same events", async () => {
    const s = await drawn("compcounts");
    expect(() => s.setCompensation(true)).toThrow(
      'The drawn assay compcounts is compensated (its role is "compensated"); the stored matrix is not applied to it, and compensating it again is refused.',
    );
    expect(s.compensationEnabled).toBe(false);
    expect(counted(s, gateOn(s))).toEqual(onCompensated);
  });

  it("refuses another matrix installed, and a profile applied, over it", async () => {
    const s = await drawn("compcounts");
    expect(() => s.installExternalSpillover({ channels: [...FLOW_DETECTORS], matrix: WORKSPACE_SPILLOVER }, "Workspace matrix", { replaceEmbedded: true }))
      .toThrow(/compcounts/);
    await expect(applyProfile(await flowProfile(FLOW_SPILLOVER), [s])).rejects.toThrow(/compcounts[\s\S]*compensated/);
    expect(s.compensatedLayerStatus().state).toBe("missing");
    expect(counted(s, gateOn(s))).toEqual(onCompensated);
  });

  it("leaves counts, whose role is counts, to be compensated once with the host's matrix", async () => {
    const s = await drawn("counts");
    expect(s.storedCompensation).toBeNull();
    const stored = flowStored();
    expect(counted(s, gateOn(s))).toEqual(insideRect(stored[3], stored[4], FLOW_GATE_RECT));
    s.setCompensation(true);
    expect(s.compensationEnabled).toBe(true);
    expect(counted(s, gateOn(s))).toEqual(onCompensated);
  });
});
