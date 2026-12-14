// @vitest-environment jsdom
//
// GateLab's own Gating-ML export of a file compensated with an installed matrix that leaves out a
// detector the file's $SPILLOVER covers did not import back whole (GML-1, second review
// 2026-12-12). The export defines the installed matrix (a spectrumMatrix) and states the detector
// outside it "uncompensated", which is how the gate was evaluated. The import installs that matrix
// in place of the FCS file's, but parsed the gates against the FCS file's, under which the detector
// is compensated, so the gate was taken for a clash and its population left out.
//
// Synthetic D1.fcs, 4 events. $SPILLOVER covers FL1-A, FL2-A and FL3-A; the installed matrix covers
// FL1-A and FL2-A only. "CD3 gate" is FL3-A 1000..50000 x SSC-A 0..100000 on stored values; FL3-A
// is 500, 2000, 3000, 60000, so CD3_positive holds events 1 and 2, before the export and after.

import { describe, expect, it } from "vitest";
import { writeFcs } from "../engine/fcsExport";
import { exportGatingML } from "../engine/gatingmlExport";
import { applyGatingStrategy } from "../engine/populations";
import { linkChildToParent, newGateRef, newPopulation, newRootPopulation, type Gate, type PopulationMap } from "../engine/models";
import type { Sample } from "../engine/sample";
import { importGatingOnto, openFcs } from "./headless";

const bytes = writeFcs([
  [50000, 50000, 50000, 50000],
  [20000, 20000, 20000, 20000],
  [100, 5000, 100, 5000],
  [100, 100, 5000, 5000],
  [500, 2000, 3000, 60000],
].map((c) => Float32Array.from(c)), [
  { name: "FSC-A", desc: "", range: 262144 },
  { name: "SSC-A", desc: "", range: 262144 },
  { name: "FL1-A", desc: "CD4", range: 262144 },
  { name: "FL2-A", desc: "CD8", range: 262144 },
  { name: "FL3-A", desc: "CD3", range: 262144 },
], { keywords: [["$SPILLOVER", "3,FL1-A,FL2-A,FL3-A,1,0.2,0.1,0.05,1,0.1,0.1,0.1,1"], ["$FIL", "D1.fcs"]] });

const INSTALLED = { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.25], [0.1, 1]] };

function tree(s: Sample) {
  const k = (p: string) => s.channels.find((c) => c.pnn === p)!.key;
  const rect = (id: string, name: string, x: string, y: string, v: number[][]) =>
    ({ gate_id: id, name, gate_type: "rectangle", x_channel: k(x), y_channel: k(y), space: "raw", vertices: v, color: "#000", label_offset: null }) as unknown as Gate;
  const gates = {
    g4: rect("g4", "CD4 gate", "FL1-A", "FL2-A", [[-100000, -100000], [200000, -100000], [200000, 200000], [-100000, 200000]]),
    g3: rect("g3", "CD3 gate", "FL3-A", "SSC-A", [[1000, 0], [50000, 0], [50000, 100000], [1000, 100000]]),
  };
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  for (const [name, gid] of [["CD4_positive", "g4"], ["CD3_positive", "g3"]]) {
    const p = newPopulation(name, [newGateRef(gid)], root.population_id, "and");
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, root.population_id);
  }
  return { gates, gate_order: ["g4", "g3"], populations, root_population_id: root.population_id };
}

function cd3Events(s: Sample, t: { gates: Record<string, Gate>; populations: PopulationMap; root_population_id: string }): number[] | null {
  const pops = structuredClone(t.populations);
  const { masks } = applyGatingStrategy(t.gates, pops, t.root_population_id, s.gateAssayData());
  const id = Object.keys(pops).find((p) => pops[p].name === "CD3_positive");
  return id ? [...masks[id]].flatMap((m, i) => (m ? [i] : [])) : null;
}

describe("GateLab's Gating-ML export of a file compensated with an installed matrix, imported back", () => {
  for (const format of ["standard", "cytobank"] as const) {
    it(`${format}: keeps the gate declared uncompensated outside that matrix, with its events`, () => {
      const s = openFcs(bytes, "D1.fcs");
      s.installExternalSpillover(INSTALLED, "Workspace matrix", { replaceEmbedded: true });
      s.setCompensation(true);
      const t = tree(s);
      expect(cd3Events(s, t)).toEqual([1, 2]);
      const xml = exportGatingML({ ...t, sample: s, format, timestamp: "t" });
      const g = importGatingOnto(openFcs(bytes, "D1.fcs"), "D1.fcs", xml, "D1_gatingml.xml");
      expect(g.refusals.map((r) => r.message)).toEqual([]);
      expect(g.compensation.enabled).toBe(true);
      expect(cd3Events(g.sample, g.tree)).toEqual([1, 2]);
    });
  }
});
