// @vitest-environment jsdom
//
// V04, fixed 2026-12-20 (expected failure in the bug hunt #1111): (first code review, 2026-12-10). A FlowJo population or sample node with no `count`
// attribute has no recorded count. `Number(node.getAttribute("count"))` is `Number(null)`, which
// is 0 and finite, so the import records FlowJo 0 events: the reference comparison reports a
// measured discrepancy (FlowJo 0, GateLab 2, delta +2), and the sample listing reports a sample of
// zero events. An explicit 0 must stay 0; an absent count must be unavailable.
//
// Synthetic workspace: sample D1.fcs with one rectangle population CD4_positive that holds two
// of the file's three events in GateLab.

import { describe, expect, it } from "vitest";
import { flowJoWorkspaceToGatingML, listFlowJoWorkspaceSamples } from "./flowjoWorkspace";
import { checkAgainstFlowJo } from "./flowjoCountCheck";
import type { FileCounts } from "./chorusStatistics";

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const D = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";

function workspace(sampleCount: string | null, populationCount: string | null): string {
  const attr = (v: string | null) => (v === null ? "" : ` count="${v}"`);
  return `<?xml version="1.0"?><Workspace flowJoVersion="10.8.1" xmlns:gating="${G}" xmlns:data-type="${D}"><SampleList><Sample><DataSet uri="file:D1.fcs"/>
    <SampleNode name="D1.fcs"${attr(sampleCount)}><Subpopulations>
      <Population name="CD4_positive"${attr(populationCount)}><Gate gating:id="g1"><gating:RectangleGate gating:id="g1">
        <gating:dimension gating:min="0" gating:max="500"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
        <gating:dimension gating:min="0" gating:max="500"><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
      </gating:RectangleGate></Gate></Population>
    </Subpopulations></SampleNode></Sample></SampleList></Workspace>`;
}

/** GateLab's counts of D1.fcs under the imported tree: CD4_positive holds 2 of 3. */
const counted: FileCounts = {
  fileName: "D1.fcs",
  hierarchyName: "Main",
  events: 3,
  populations: [{ name: "CD4_positive", depth: 1, parentName: null, events: 2, percentParent: 200 / 3 }],
};

function checkRow(xml: string) {
  const conv = flowJoWorkspaceToGatingML(xml, 0, null);
  const [listed] = listFlowJoWorkspaceSamples(xml);
  const check = checkAgainstFlowJo([{ entryId: null, fileName: "D1.fcs", sampleName: conv.sampleName, events: listed.eventCount, counts: conv.flowJoCounts }], [counted]);
  return { conv, listed, check, row: check.files[0]?.rows.find((r) => r.name === "CD4_positive") };
}

describe("V04 an absent FlowJo count", () => {
  it("controls: an explicit count of 0 or 2 is read as that count", () => {
    const zero = checkRow(workspace("3", "0"));
    expect(zero.row).toMatchObject({ flowJoEvents: 0, delta: 2 });
    const two = checkRow(workspace("3", "2"));
    expect(two.row).toMatchObject({ flowJoEvents: 2, delta: 0, reason: { kind: "exact" } });
    expect(two.listed.eventCount).toBe(3);
  });

  it("an absent FlowJo population count is not recorded, and the count check compares nothing for it [V04]", () => {
    const { conv, row, check, listed } = checkRow(workspace("3", null));
    expect(row, `flowJoCounts ${JSON.stringify(conv.flowJoCounts)}`).toMatchObject({ flowJoEvents: null, delta: null });
    expect(check.compared).toBe(0);
    // The sample listing's tree summary reads the same attribute (its root population's count).
    expect(listed.trees[0].rootCount).toBeNull();
  });

  it("an absent FlowJo sample count is not recorded, not a sample of zero events [V04]", () => {
    const { listed, check } = checkRow(workspace(null, "2"));
    expect(listed.eventCount, "SampleNode without count").toBeNull();
    expect(check.files[0].flowJoEvents).toBeNull();
  });
});
