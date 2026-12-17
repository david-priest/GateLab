// compensation.portable.invariant.test.ts — the portable copy with assays/ (C27), in node: the
// archive writer checks its entries are Uint8Arrays of this realm, which jsdom's are not. Part of
// the compensation invariant harness (compensation.invariant.test.ts).

import { describe, expect, it } from "vitest";
import { FLOW_DETECTORS, applyProfile, flowProfile, linearColumns, stateOf, treeOf } from "./compTransformFixtures";
import { COMP_M1, FLOW_FCS, expectFlowGatesOn, flowGate, openFlow, portableBytes, v3Bound } from "./harness";
import { openWorkspace } from "../headless/workspace";

describe("compensation invariant: portable copies (flow)", () => {
  it("C27: a portable version 3 copy with assays/ restores the compensated values exactly, on the saved layer", async () => {
    const s = openFlow();
    const profile = await flowProfile();
    const [applied] = (await applyProfile(profile, [s])).targets;
    expect(stateOf(s)).toMatchObject({ layer: "profile", profileId: "profile-m1" });
    expectFlowGatesOn(s, COMP_M1);
    const ws = v3Bound(s, FLOW_FCS, applied.binding, "compensated", treeOf([flowGate(s)]), "D1.fcs", profile);
    const bytes = await portableBytes(ws, s, FLOW_FCS);
    const [g] = await openWorkspace(bytes, "ws.gatelab", []);
    expect(stateOf(g.sample)).toMatchObject({ activeLayer: "compensated", layer: "profile", profileId: "profile-m1" });
    expect(linearColumns(g.sample, FLOW_DETECTORS)).toEqual(linearColumns(s, FLOW_DETECTORS));
    expectFlowGatesOn(g.sample, COMP_M1);
  });
});
