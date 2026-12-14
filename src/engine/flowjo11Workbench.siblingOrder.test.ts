// @vitest-environment jsdom
//
// Two sibling gates of one name in a FlowJo 11 workbench ("Cells", definitions gA and gB) are
// numbered in the order they are written ("Cells", "Cells (2)"), and a workbench may list each
// sample's populations in another order. The reader writes such siblings in the order of their gate
// definitions, which every sample shares, so one definition carries one name in every sample.
// Synthetic workbench, samples D1 and D2, identical events: gA is drawn around event 0 (FSC-A 0 to
// 2,000), gB around event 2 (FSC-A 4,000 to 6,000), "Other" around event 1 (2,500 to 3,500). The
// workbench lists D1's populations gA, Other, gB and D2's gB, gA, Other. By hand, in both samples:
// "Cells" holds event 0 (gA), "Cells (2)" event 2 (gB), "Other" event 1.

import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "./flowjo11Workbench";
import { flowJoWorkspaceToGatingML } from "./flowjoWorkspace";
import { importGatingML } from "./gatingml";
import { applyGatingStrategy } from "./populations";
import { Sample } from "./sample";
import type { FcsFile } from "./fcs";

const LINEAR = { transformType: "Linear", minRange: 0, maxRange: 262144 };
const axis = (name: string) => ({ parameterSpec: { name }, transform: LINEAR });
/** Display (0 to 256) of a raw value on the 0 to 262,144 linear axis. */
const disp = (raw: number) => (raw * 256) / 262144;

function workbenchBytes(): Uint8Array {
  const rect = (lo: number, hi: number) => ({
    type: "rectangle", xAxis: axis("FSC-A"), yAxis: axis("SSC-A"),
    xVertices: [disp(lo), disp(hi)], yVertices: [disp(0), disp(1000)],
  });
  const gate = (id: string, name: string, lo: number, hi: number) => ({
    uuid: id, definition: { name: [name], type: "gate", kind: "general", gateDefinition: { uuid: id, ...rect(lo, hi) }, desyncTable: {} }, parents: {}, children: {},
  });
  const populationDefinitions: Record<string, object> = {
    root: { uuid: "root", definition: { name: ["Ungated"], type: "root", kind: "ungated" }, parents: {}, children: {} },
    gA: gate("gA", "Cells", 0, 2000),
    gB: gate("gB", "Cells", 4000, 6000),
    gO: gate("gO", "Other", 2500, 3500),
  };
  const dataSources: Record<string, object> = {};
  const populations: Record<string, object> = {};
  for (const [s, order] of [["D1", ["gA", "gO", "gB"]], ["D2", ["gB", "gA", "gO"]]] as const) {
    dataSources[s] = {
      uuid: s,
      definition: { uri: `/data/${s}.fcs`, customKeywords: { "File Name": `${s}.fcs`, "File URI": `/data/${s}.fcs`, "Compensation Matrix": "" }, transforms: [] },
      parents: { cytometers: [], platforms: [] },
      results: { keywords: { $FIL: `${s}.fcs` } },
    };
    populations[`root:${s}`] = { uuid: `root:${s}`, definition: { populationNumber: 0 }, parents: { _dataSource: [s], populationDefinitions: ["root"] }, results: { count: 3 } };
    for (const g of order) {
      populations[`${g}:${s}`] = {
        uuid: `${g}:${s}`, definition: { populationNumber: 0 },
        parents: { _dataSource: [s], populationDefinitions: [g], populations: [`root:${s}`] },
        results: { count: 1 },
      };
    }
  }
  const analysis = { schemaVersion: "3.0.0", analysisUUID: "a1", dataSources, populationDefinitions, populations, cytometers: {}, platforms: {}, groups: {} };
  return zipSync({
    "workbench.json": strToU8(JSON.stringify({ id: "w1", name: "synthetic", analyses: ["a1"] })),
    "preferences.json": strToU8(JSON.stringify({ version: "4.0.0" })),
    "analyses/analysis-a1/analysis-a1.json": strToU8(JSON.stringify(analysis)),
  });
}

function fcs(): FcsFile {
  const columns = { "FSC-A": [1000, 3000, 5000], "SSC-A": [500, 500, 500] };
  const names = Object.keys(columns) as (keyof typeof columns)[];
  return {
    version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {},
    channels: names.map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: names.map((name) => Float32Array.from(columns[name])),
    spillover: null,
  } as unknown as FcsFile;
}

/** Each population's events by name, in the order the import lists them. */
function membersByName(xml: string, sampleIndex: number): [string, number[]][] {
  const conv = flowJoWorkspaceToGatingML(xml, sampleIndex, null, undefined, { flowJoGrid: false });
  const sample = new Sample(fcs());
  const res = importGatingML(conv.gatingMl, sample.channels.map((c) => c.key), {}, sample.instrument);
  const { masks } = applyGatingStrategy(res.gates, res.populations, res.root_population_id, sample.gateAssayData());
  return res.populations[res.root_population_id].children.map((pid) => [res.populations[pid].name, Array.from(masks[pid]).flatMap((m, i) => (m ? [i] : []))]);
}

describe("same-named FlowJo 11 siblings listed in another order in each sample", () => {
  it("carry one name per gate definition in every sample; a sibling of another name keeps its place", () => {
    const xml = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(workbenchBytes()));
    // D1 as listed: gA, Other, gB.
    expect(membersByName(xml, 0)).toEqual([["Cells", [0]], ["Other", [1]], ["Cells (2)", [2]]]);
    // D2 listed gB, gA, Other: the two Cells take the places of gA and gB in definition order, and
    // Other stays last.
    expect(membersByName(xml, 1)).toEqual([["Cells", [0]], ["Cells (2)", [2]], ["Other", [1]]]);
  });
});
