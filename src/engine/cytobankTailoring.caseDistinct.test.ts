// @vitest-environment jsdom
//
// Cytobank can tailor a gate for two distinct files whose names differ only in case (D2.fcs and
// d2.fcs, distinct fcs_file_id). Each file's tree must carry that file's own geometry, not the last
// match ignoring case. The gate is drawn around events at FSC-A 550, 800 and 950 and counted: the
// experiment gate (FSC-A 0-500) holds none, D2.fcs's (0-900) holds 550 and 800, d2.fcs's (0-600)
// holds 550 only. Synthetic names.

import { describe, expect, it } from "vitest";
import { cytobankDocumentForFile, cytobankSourceForLoadedFile, cytobankTailoredFiles, importGatingML } from "./gatingml";
import { applyGatingStrategy } from "./populations";
import { Sample } from "./sample";
import type { FcsFile } from "./fcs";
import { importGatingOnto, memberships, treePopulations } from "../headless/headless";

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const D = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";
const gate = (gid: string, fileId: string, fileName: string, max: number) => `
  <gating:RectangleGate gating:id="${gid}">
    <data-type:custom_info><cytobank><name>CD4_positive</name><id>1</id><gate_id>1</gate_id><type>RectangleGate</type>
      <version>-1</version><compensation_id>-2</compensation_id>
      <fcs_file_id>${fileId}</fcs_file_id><tailored>true</tailored>
      <fcs_file_filename>${fileName}</fcs_file_filename>
    </cytobank></data-type:custom_info>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="${max}"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="1000"><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
  </gating:RectangleGate>`;
const xml = (tailored: string) => `<?xml version="1.0"?><gating:Gating-ML xmlns:gating="${G}" xmlns:data-type="${D}">
  <data-type:custom_info><cytobank><experiment_number>000000</experiment_number></cytobank></data-type:custom_info>
  ${gate("Gate_1_base", "", "", 500)}${tailored}</gating:Gating-ML>`;
const UPPER = gate("Gate_1_D2", "101", "D2.fcs", 900);
const LOWER = gate("Gate_1_d2", "102", "d2.fcs", 600);

function sample(): Sample {
  const fcs = {
    version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 64, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 64, range: 262144 },
    ],
    columns: [Float64Array.from([550, 800, 950]), Float64Array.from([10, 10, 10])],
  } as unknown as FcsFile;
  return new Sample(fcs);
}

const indices = (m: Uint8Array) => Array.from(m).flatMap((v, i) => (v ? [i] : []));

/** The event indices the single CD4_positive population holds on the synthetic file. */
function members(doc: string): number[] {
  const s = sample();
  const pnn: Record<string, string> = {};
  for (const c of s.channels) pnn[c.pnn] = c.key;
  const res = importGatingML(doc, s.channels.map((c) => c.key), pnn, s.instrument);
  const { masks } = applyGatingStrategy(res.gates, res.populations, res.root_population_id, s.gateAssayData());
  const pop = Object.values(res.populations).find((p) => p.name === "CD4_positive");
  if (!pop) throw new Error("no CD4_positive population");
  return indices(masks[pop.population_id]);
}

/** The same, through the headless import of the gating onto a loaded file of the given name. */
function headlessMembers(text: string, loadedName: string): { events: number[]; notes: string[] } {
  const g = importGatingOnto(sample(), loadedName, text, "synthetic.xml");
  const pop = treePopulations(g.tree).find((p) => p.name === "CD4_positive");
  if (!pop) throw new Error("no CD4_positive population");
  return { events: indices(memberships(g)[pop.id]), notes: g.notes };
}

describe("Cytobank files whose names differ only in case", () => {
  for (const [order, text] of [["D2 first", xml(UPPER + LOWER)], ["d2 first", xml(LOWER + UPPER)]] as const) {
    it(`lists both and gives each its own tailored gate (${order})`, () => {
      const listed = cytobankTailoredFiles(text);
      expect(listed.map((f) => [f.fileName, f.fileId]).sort()).toEqual([["D2.fcs", "101"], ["d2.fcs", "102"]]);
      expect(members(cytobankDocumentForFile(text, null))).toEqual([]);
      expect(members(cytobankDocumentForFile(text, "D2.fcs"))).toEqual([0, 1]);
      expect(members(cytobankDocumentForFile(text, "d2.fcs"))).toEqual([0]);
      // As the listing names them, by fcs_file_id.
      const upper = listed.find((f) => f.fileName === "D2.fcs")!;
      const lower = listed.find((f) => f.fileName === "d2.fcs")!;
      expect(members(cytobankDocumentForFile(text, upper))).toEqual([0, 1]);
      expect(members(cytobankDocumentForFile(text, lower))).toEqual([0]);
    });

    it(`pairs a loaded file with its exact name, and refuses a case-only guess (${order})`, () => {
      const listed = cytobankTailoredFiles(text);
      expect(cytobankSourceForLoadedFile(listed, "D2.fcs").file?.fileName).toBe("D2.fcs");
      expect(cytobankSourceForLoadedFile(listed, "d2.fcs").file?.fileName).toBe("d2.fcs");
      expect(cytobankSourceForLoadedFile(listed, "D2.FCS").file).toBeNull();
      expect(cytobankSourceForLoadedFile(listed, "D2.FCS").candidates).toHaveLength(2);

      expect(headlessMembers(text, "D2.fcs").events).toEqual([0, 1]);
      expect(headlessMembers(text, "d2.fcs").events).toEqual([0]);
      const guess = headlessMembers(text, "D2.FCS");
      expect(guess.events).toEqual([]);
      expect(guess.notes.some((n) => n.includes("differ only in case"))).toBe(true);
    });
  }

  it("still takes a match ignoring case when it is the only one", () => {
    const text = xml(UPPER);
    expect(members(cytobankDocumentForFile(text, "d2.FCS"))).toEqual([0, 1]);
    expect(headlessMembers(text, "d2.FCS").events).toEqual([0, 1]);
  });

  it("uses neither file's coordinates when one name carries two fcs_file_ids", () => {
    const text = xml(UPPER + gate("Gate_1_D2b", "103", "D2.fcs", 600));
    expect(cytobankTailoredFiles(text)).toEqual([{ fileName: "D2.fcs", gates: 2 }]);
    expect(members(cytobankDocumentForFile(text, "D2.fcs"))).toEqual([]);
  });

  it("control: distinct names give each file its own gate", () => {
    const text = xml(UPPER + gate("Gate_1_D3", "102", "D3.fcs", 600));
    expect(members(cytobankDocumentForFile(text, "D2.fcs"))).toEqual([0, 1]);
    expect(members(cytobankDocumentForFile(text, "D3.fcs"))).toEqual([0]);
  });
});
