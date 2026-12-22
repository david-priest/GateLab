// @vitest-environment jsdom
// Names and titles through GateLab's XML writers and back, seeded: the Gating-ML writer (standard
// and Cytobank), the FlowJo 10 workspace writer, and the FlowJo 11 workbench, which GateLab reads by
// rewriting it as a FlowJo 10 document with the workbench's title in an XML comment (V06).
//
// A name comes back as written, but for the C0 control characters XML 1.0 cannot hold, which the
// writers drop (gatingmlExport.controlCharacters.test.ts).
import { describe, expect, it } from "vitest";
import type { FcsFile } from "../engine/fcs";
import { Sample } from "../engine/sample";
import { exportGatingML } from "../engine/gatingmlExport";
import { importGatingML } from "../engine/gatingml";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { flowJoWorkspaceToGatingML, listFlowJoWorkspaceSamples } from "../engine/flowjoWorkspace";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "../engine/flowjo11Workbench";
import { linkChildToParent, newGate, newGateRef, newPopulation, newRootPopulation, type Gate, type PolyRectGate, type PopulationMap } from "../engine/models";
import { ALNUM, forSeeds, type Gen } from "./seeded";

function sample(): Sample {
  const n = 200;
  return new Sample({
    version: "FCS3.1", nEvents: n, instrument: "flow", keywords: { $CYT: "Synthetic cytometer" }, spillover: null,
    channels: ["FSC-A", "SSC-A", "FL1-A"].map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
    columns: [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => ((i * 523 + c * 7919) % 2000) * 100)),
  } as FcsFile);
}

interface Tree { gates: Record<string, Gate>; gate_order: string[]; populations: PopulationMap; root_population_id: string }

/** One rectangle gate per name, each population under the root. */
function treeOf(names: readonly string[]): Tree {
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const gates: Gate[] = names.map((name, i) => ({
    ...newGate(name, "rectangle", "FSC-A", "SSC-A", [[1000 * (i + 1), 1000], [60000, 1000], [60000, 90000], [1000 * (i + 1), 90000]]),
    space: "raw", bounds: "closed",
  }) as PolyRectGate);
  for (const g of gates) {
    const p = newPopulation(g.name, [newGateRef(g.gate_id, true)], root.population_id);
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, root.population_id);
  }
  return { gates: Object.fromEntries(gates.map((g) => [g.gate_id, g])), gate_order: gates.map((g) => g.gate_id), populations, root_population_id: root.population_id };
}

/** Markup, quotes, comment and CDATA ends, non-ASCII: what XML must escape or carry. */
const MARKUP = ["&", "<", ">", "\"", "'", "&amp;", "]]>", "--", "é", "γ", "日本", "\u{1F9EA}", "CD4+/CD8-", " & "];

function names(g: Gen, pieces: readonly string[], count: number): string[] {
  const out = new Set<string>();
  while (out.size < count) out.add(`${g.string(ALNUM, 1, 6)}${g.pick(pieces)}${g.string(ALNUM, 1, 6)}`);
  return [...out];
}

const C0 = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const expectedNames = (written: readonly string[]) => written.map((n) => n.replace(C0, "")).sort();

function wellFormed(xml: string, label: string): void {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  expect(doc.getElementsByTagName("parsererror").length, `${label}: the written XML parses`).toBe(0);
}

function gatingMlNames(xml: string, s: Sample): string[] {
  const back = importGatingML(xml, s.channels.map((c) => c.key), Object.fromEntries(s.channels.map((c) => [c.pnn, c.key])), "flow");
  return Object.entries(back.populations).filter(([id]) => id !== back.root_population_id).map(([, p]) => p.name).sort();
}

function viaGatingMl(written: string[], format: "standard" | "cytobank", label: string): void {
  const s = sample();
  const xml = exportGatingML({ ...treeOf(written), sample: s, format, timestamp: "2026-12-20T00:00:00" });
  wellFormed(xml, label);
  expect(gatingMlNames(xml, s), `${label}: population names through Gating-ML (${format})`).toEqual(expectedNames(written));
}

function viaFlowJo10(written: string[], label: string): void {
  const s = sample();
  const xml = exportFlowJoWorkspace({ samples: [{ sample: s, fileName: "D1.fcs", ...treeOf(written) }], now: new Date("2026-12-20T00:00:00Z") }).xml;
  wellFormed(xml, label);
  const conv = flowJoWorkspaceToGatingML(xml, 0, null);
  expect(gatingMlNames(conv.gatingMl, s), `${label}: population names through a FlowJo 10 workspace`).toEqual(expectedNames(written));
}

function viaFlowJo11(written: string[], title: string, label: string): void {
  const s = sample();
  const { bytes } = exportFlowJo11Workbench({ samples: [{ sample: s, fileName: "D1.fcs", ...treeOf(written) }], fcsFolder: "/synthetic", name: title });
  const xml = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(bytes));
  wellFormed(xml, label);
  expect(listFlowJoWorkspaceSamples(xml).map((e) => e.name), `${label}: the sample`).toEqual(["D1.fcs"]);
  const conv = flowJoWorkspaceToGatingML(xml, 0, null);
  expect(gatingMlNames(conv.gatingMl, s), `${label}: population names through a FlowJo 11 workbench`).toEqual(expectedNames(written));
}

describe("names through GateLab's XML writers and readers, seeded", () => {
  it("Gating-ML, standard and Cytobank: names holding markup, quotes and non-ASCII come back", () => {
    forSeeds(40, (g, label) => {
      const written = names(g, MARKUP, g.int(1, 4));
      viaGatingMl(written, "standard", label);
      viaGatingMl(written, "cytobank", label);
    });
  });

  it("FlowJo 10 workspace: names holding markup, quotes and non-ASCII come back", () => {
    forSeeds(40, (g, label) => viaFlowJo10(names(g, MARKUP.filter((p) => !p.includes("/")), g.int(1, 4)), label));
  });

  it("FlowJo 11 workbench: names holding markup, quotes and non-ASCII come back, under a title holding markup", () => {
    forSeeds(30, (g, label) => viaFlowJo11(names(g, MARKUP.filter((p) => !p.includes("/")), g.int(1, 3)), `Panel ${g.pick(MARKUP.filter((p) => !p.includes("--")))} D1`, label));
  });

  it("FlowJo 11 workbench: a title with one or two hyphens in a row is read", () => {
    for (const title of ["Day 1 - Day 2", "Day 1 -- Day 2", "D1--D2--D3", "-- D1", "D1 --"]) viaFlowJo11(["Cells"], title, JSON.stringify(title));
  });

  it.fails("[XF:V06] V06: a FlowJo 11 workbench whose title holds three or more hyphens in a row cannot be read back", () => {
    // flowjo11Workbench.ts writes the title into an XML comment with each "--" replaced by "- -";
    // "---" becomes "- --", and a comment may not hold "--".
    for (const title of ["Day 1 --- Day 2", "Day 1 ---- Day 2"]) viaFlowJo11(["Cells"], title, JSON.stringify(title));
  });

  it("Gating-ML, standard: tabs, line feeds and doubled spaces inside a name come back", () => {
    forSeeds(30, (g, label) => viaGatingMl(names(g, ["\t", "\n", "  "], g.int(1, 3)), "standard", label));
  });

  it.fails("[XF:XML.gatingml-carriage-return] XML: a carriage return inside a name comes back from Gating-ML as a line feed", () => {
    // Written raw into element text; an XML parser turns "\r\n" and "\r" into "\n" (XML 1.0 §2.11).
    viaGatingMl(["CD4\r\npositive", "CD8\rpositive"], "standard", "minimal");
  });

  it("FlowJo 10 workspace: doubled spaces inside a name come back", () => {
    forSeeds(30, (g, label) => viaFlowJo10(names(g, ["  ", "   "], g.int(1, 3)), label));
  });

  it.fails("[XF:XML.flowjo10-tab-line-break] XML: a tab or line break inside a name comes back from a FlowJo 10 workspace as a space", () => {
    // Written raw into the Population name attribute; attribute-value normalisation (XML 1.0
    // §3.3.3) turns each into a space unless written as a character reference (&#9; &#10; &#13;).
    viaFlowJo10(["CD4\tpositive", "CD8\npositive"], "minimal");
  });
});
