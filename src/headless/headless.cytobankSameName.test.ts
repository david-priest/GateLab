// @vitest-environment jsdom
//
// Cytobank can hold two files of one exact name ("D2.fcs", fcs_file_id 101 and 102), each with its
// own tailored gate. Neither file's coordinates are used for a loaded D2.fcs
// (cytobankDocumentForFile), but the headless import said "Cytobank tailored 2 gate(s) for this
// file; its own coordinates were used.", the count both files' together (GML-3, second review
// 2026-12-12).
//
// Synthetic D2.fcs, events at FSC-A 300, 550, 800 (SSC-A 100). The experiment's CD4_positive gate
// runs FSC-A 0..500 (event 0); file 101's tailoring 0..900 (events 0, 1, 2), file 102's 0..600.

import { describe, expect, it } from "vitest";
import { writeFcs } from "../engine/fcsExport";
import { importGatingOnto, memberships, openFcs } from "./headless";

const G = "http://www.isac-net.org/std/Gating-ML/v2.0/gating";
const D = "http://www.isac-net.org/std/Gating-ML/v2.0/datatypes";
const gate = (gid: string, fileName: string, max: number, fileId: string) => `
  <gating:RectangleGate gating:id="${gid}">
    <data-type:custom_info><cytobank><name>CD4_positive</name><id>1</id><gate_id>1</gate_id><type>RectangleGate</type>
      <version>-1</version><compensation_id>-2</compensation_id>
      <fcs_file_id>${fileId}</fcs_file_id><tailored>${fileName ? "true" : "false"}</tailored>
      <fcs_file_filename>${fileName}</fcs_file_filename>
    </cytobank></data-type:custom_info>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="${max}"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="1000"><data-type:fcs-dimension data-type:name="SSC-A"/></gating:dimension>
  </gating:RectangleGate>`;
const xml = (tailored: string) => `<?xml version="1.0"?><gating:Gating-ML xmlns:gating="${G}" xmlns:data-type="${D}">
  <data-type:custom_info><cytobank><experiment_number>000000</experiment_number></cytobank></data-type:custom_info>
  ${gate("Gate_1_base", "", 500, "")}${tailored}</gating:Gating-ML>`;

const bytes = writeFcs([[300, 550, 800], [100, 100, 100]].map((c) => Float32Array.from(c)),
  [{ name: "FSC-A", desc: "", range: 1024 }, { name: "SSC-A", desc: "", range: 1024 }], { keywords: [["$FIL", "D2.fcs"]] });

function cd4Events(text: string) {
  const g = importGatingOnto(openFcs(bytes, "D2.fcs"), "D2.fcs", text, "cytobank.xml");
  const id = Object.keys(g.tree.populations).find((p) => g.tree.populations[p].name === "CD4_positive")!;
  return { events: [...memberships(g)[id]].flatMap((m, i) => (m ? [i] : [])), notes: g.notes };
}

describe("headless import of a Cytobank file whose name two Cytobank files share", () => {
  it("says neither file's tailored coordinates were used, and gates with the experiment's", () => {
    const { events, notes } = cd4Events(xml(gate("Gate_1_D2a", "D2.fcs", 900, "101") + gate("Gate_1_D2b", "D2.fcs", 600, "102")));
    expect(events).toEqual([0]);
    expect(notes.filter((n) => /its own coordinates were used/.test(n))).toEqual([]);
    expect(notes).toContain('Cytobank tailored gates for more than one file named "D2.fcs", and this file could be any of them; none of their coordinates were used.');
  });

  it("still uses and says so for the one file of that name", () => {
    const { events, notes } = cd4Events(xml(gate("Gate_1_D2a", "D2.fcs", 900, "101")));
    expect(events).toEqual([0, 1, 2]);
    expect(notes).toContain("Cytobank tailored 1 gate(s) for this file; its own coordinates were used.");
  });
});
