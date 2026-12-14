// "Compare with FACSChorus statistics" paired each population with the first unused Chorus row of
// its name anywhere in the recording. Chorus allows one name under two parents ("P1" under Lymph
// and under Singlets) and writes it unqualified, so a tree holding only one of them (a sort's or
// recording's tree, or one branch deleted in GateLab) was set beside the other branch's count,
// and a correct count was reported as a large difference. A population now pairs with the row of
// its name beneath the row its parent paired with, the Chorus tree read from the rows' order and
// their Percent Parent.
//
// Chorus statistics, depth-first as Chorus writes them:
//   All Events 1000; Lymph 500 (50%); P1 400 (80% of Lymph); Singlets 800 (80%); P1 100 (12.5% of Singlets).
import { describe, expect, it } from "vitest";
import { chorusRowParents, compareChorusStatistics, parseChorusStatistics, type FilePopulationCount } from "./chorusStatistics";

const CSV = [
  "Experiment Name,Exp_D1",
  "Experiment Id,abc",
  "Cytometer Name,S8",
  "Export Date,01/12/2026 10:00:00",
  "",
  "Recording Name,D1",
  "Recording Id,r1",
  "Population,Events,Percent Parent,Percent Total",
  "All Events,1000,NaN,100",
  "Lymph,500,50,50",
  "P1,400,80,40",
  "Singlets,800,80,80",
  "P1,100,12.5,10",
  "",
].join("\r\n");

function compare(populations: FilePopulationCount[]) {
  const rows = compareChorusStatistics(parseChorusStatistics(CSV), [{ fileName: "D1.fcs", hierarchyName: "Tree", events: 1000, populations }], null).recordings[0].rows;
  return Object.fromEntries(rows.map((r) => [r.name, { chorus: r.chorusEvents, gatelab: r.gatelabEvents, delta: r.delta, reason: r.reason.kind }]));
}

describe("Chorus statistics: a name that recurs under two parents", () => {
  it("reads the Chorus tree from the rows' order and Percent Parent", () => {
    const rows = parseChorusStatistics(CSV).recordings[0].populations;
    // All Events, Lymph, P1 (Lymph), Singlets, P1 (Singlets): parents by row index.
    expect(chorusRowParents(rows)).toEqual([-1, 0, 1, 0, 3]);
  });

  it("pairs Singlets > P1 with Singlets' row when the tree lacks Lymph > P1", () => {
    const rows = compareChorusStatistics(parseChorusStatistics(CSV), [{
      fileName: "D1.fcs", hierarchyName: "Tree", events: 1000,
      populations: [
        { name: "Singlets", depth: 1, parentName: null, events: 800, percentParent: 80 },
        { name: "P1", depth: 2, parentName: "Singlets", events: 100, percentParent: 12.5 },
      ],
    }], null).recordings[0].rows;
    expect(rows.map((r) => [r.name, r.chorusEvents, r.gatelabEvents, r.delta, r.reason.kind])).toEqual([
      ["Singlets", 800, 800, 0, "unknown"],
      ["P1", 100, 100, 0, "unknown"],
      // Chorus's other rows, which the tree does not hold.
      ["Lymph", 500, null, null, "chorus-only"],
      ["P1", 400, null, null, "chorus-only"],
    ]);
  });

  it("pairs a name the importer qualified (\"Singlets/P1\") beneath its own parent", () => {
    const out = compare([
      { name: "Lymph", depth: 1, parentName: null, events: 500, percentParent: 50 },
      { name: "Singlets", depth: 1, parentName: null, events: 800, percentParent: 80 },
      { name: "Singlets/P1", depth: 2, parentName: "Singlets", events: 100, percentParent: 12.5 },
    ]);
    expect(out["Singlets/P1"]).toEqual({ chorus: 100, gatelab: 100, delta: 0, reason: "unknown" });
    // Lymph's P1 is left as Chorus's alone.
    expect(out.P1).toEqual({ chorus: 400, gatelab: null, delta: null, reason: "chorus-only" });
  });

  it("pairs each with its own branch when both are present, in either order", () => {
    const out = compare([
      { name: "Singlets", depth: 1, parentName: null, events: 800, percentParent: 80 },
      { name: "Singlets/P1", depth: 2, parentName: "Singlets", events: 100, percentParent: 12.5 },
      { name: "Lymph", depth: 1, parentName: null, events: 500, percentParent: 50 },
      { name: "Lymph/P1", depth: 2, parentName: "Lymph", events: 400, percentParent: 80 },
    ]);
    expect(out["Singlets/P1"].chorus).toBe(100);
    expect(out["Lymph/P1"].chorus).toBe(400);
  });

  it("leaves a population Chorus no longer has under its parent unpaired, not paired with the other branch's", () => {
    // The tree still holds Lymph > P1; this export (made after it was deleted in Chorus) holds
    // only Singlets > P1.
    const csv = CSV.replace("P1,400,80,40\r\n", "");
    const rows = compareChorusStatistics(parseChorusStatistics(csv), [{
      fileName: "D1.fcs", hierarchyName: "Tree", events: 1000,
      populations: [
        { name: "Lymph", depth: 1, parentName: null, events: 500, percentParent: 50 },
        { name: "P1", depth: 2, parentName: "Lymph", events: 400, percentParent: 80 },
        { name: "Singlets", depth: 1, parentName: null, events: 800, percentParent: 80 },
      ],
    }], null).recordings[0].rows;
    expect(rows.map((r) => [r.name, r.chorusEvents, r.reason.kind])).toEqual([
      ["Lymph", 500, "unknown"],
      ["P1", null, "gatelab-only"],
      ["Singlets", 800, "unknown"],
      ["P1", 100, "chorus-only"],
    ]);
  });
});
