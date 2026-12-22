// @vitest-environment jsdom
// Every writer gives, for each gate, its written form or a refusal naming the gate and the reason
// (gateExportResult.ts; design note "GateLab architecture changes against recurring defects",
// pattern 1). On the round trip's synthetic workspace, each refusal names the gate by id and name,
// and its message is what the export says to the user.
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { eventsByPath, FILES, openForCase, treeFor, type Axis, type GateKind } from "./harness";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { exportChorusExperiment } from "../engine/chorusExport";
import { exportHierarchyCsv } from "../engine/barcodeScheme";
import { exportGatingML } from "../engine/gatingmlExport";
import { unhandledGate, type GateRefusal } from "../engine/gateExportResult";
import { newGateRef, newPopulation, linkChildToParent, type Gate } from "../engine/models";
import { importGatingOnto, type GatingTree } from "../headless/headless";

const sample = () => openForCase(FILES[0], "none");
const key = (pnn: string) => sample().channels.find((ch) => ch.pnn === pnn)!.key;
const tree = (kind: GateKind, axis: Axis): GatingTree => treeFor(kind, axis, key);
const flowJo10 = (t: GatingTree) => exportFlowJoWorkspace({ samples: [{ sample: sample(), fileName: FILES[0].name, ...t }], now: new Date(0) });
const flowJo11 = (t: GatingTree) => exportFlowJo11Workbench({ samples: [{ sample: sample(), fileName: FILES[0].name, ...t }], fcsFolder: "/data", name: "refusals" });

/** The tree with its gate's y axis on a channel the file does not have. */
function offChannel(kind: GateKind): GatingTree {
  const t = tree(kind, "linear");
  const g = t.gates[`g_${kind}`];
  return { ...t, gates: { ...t.gates, [g.gate_id]: { ...g, y_channel: "FL9-A" } as Gate } };
}

/** A refusal of the tree's own gate, its message among what the export said. */
function expectRefused(refusals: GateRefusal[], said: string[], kind: GateKind, reason: GateRefusal["reason"]): GateRefusal {
  const r = refusals.find((x) => x.gate_id === `g_${kind}`);
  expect(r, JSON.stringify(refusals)).toBeDefined();
  expect(r!.name).toBe(`G_${kind}`);
  expect(r!.reason).toBe(reason);
  expect(r!.message).not.toBeNull();
  expect(said).toContain(r!.message);
  return r!;
}

describe("FlowJo 10 workspace: written or refused per gate", () => {
  it("writes every gate kind with no refusal", () => {
    for (const kind of ["rectangle", "polygon", "ellipse", "quadrant", "spider"] as const) {
      expect(flowJo10(tree(kind, "linear")).gateRefusals).toEqual([]);
    }
  });
  it("refuses a gate on a channel the file does not have, by name", () => {
    const r = flowJo10(offChannel("polygon"));
    expectRefused(r.gateRefusals, r.warnings, "polygon", "missing-channel");
  });
  it("refuses a gate held to a Gating-ML bound, by name", () => {
    const r = flowJo10(tree("rectangle", "logBound"));
    expectRefused(r.gateRefusals, r.warnings, "rectangle", "bound");
  });
  /** The tree with one more population under the root, on the given gate references. */
  const withPopulation = (t: GatingTree, name: string, refs: ReturnType<typeof newGateRef>[]): GatingTree => {
    const p = newPopulation(name, refs, t.root_population_id, "and");
    return { ...t, populations: linkChildToParent({ ...t.populations, [p.population_id]: p }, p.population_id, t.root_population_id) };
  };
  it("writes a population whose second gate the tree does not hold from its other gate, as GateLab counts it, and says so", () => {
    const t = withPopulation(tree("polygon", "linear"), "Both", [newGateRef("g_polygon", true), newGateRef("g_nowhere", true)]);
    const r = flowJo10(t);
    expect(r.gateRefusals).toEqual([]);
    expect(r.warnings).toContain('"Both" refers to a gate the gating does not hold (g_nowhere); it is written from its other gate, as GateLab counts it.');
    const back = importGatingOnto(sample(), FILES[0].name, r.xml, "missing.wsp");
    const counted = eventsByPath(sample(), t).get("Both")!;
    expect(counted.length).toBeGreaterThan(0);
    expect(eventsByPath(back.sample, back.tree).get("Both")).toEqual(counted);
  });
  it("refuses a population whose every gate the tree does not hold, naming the gate", () => {
    const t = withPopulation(tree("polygon", "linear"), "Nowhere", [newGateRef("g_nowhere", true), newGateRef("g_elsewhere", true)]);
    const r = flowJo10(t);
    const message = '"Nowhere" has no gate; it and the populations beneath it were left out.';
    expect(r.gateRefusals).toEqual([{ gate_id: "g_nowhere", name: "g_nowhere", reason: "no-gate", message }]);
    expect(r.warnings).toContain(message);
  });
});

describe("FlowJo 11 workbench: written or refused per gate", () => {
  it("writes a rectangle with no refusal", () => {
    expect(flowJo11(tree("rectangle", "linear")).gateRefusals).toEqual([]);
  });
  it("refuses a spider quadrant on an axis it cannot declare, by name (FJE-4)", () => {
    const r = flowJo11(tree("spider", "log"));
    expect(expectRefused(r.gateRefusals, r.warnings, "spider", "form").message).toMatch(/^The spider quadrant "G_spider"/);
  });
  it("refuses a gate held to a Gating-ML bound, by name (FJE-5)", () => {
    const r = flowJo11(tree("polygon", "logBound"));
    expectRefused(r.gateRefusals, r.warnings, "polygon", "bound");
  });
  it("refuses a gate on a channel the file does not have, by name", () => {
    const r = flowJo11(offChannel("ellipse"));
    expectRefused(r.gateRefusals, r.warnings, "ellipse", "missing-channel");
  });
});

describe("FACSChorus experiment: written or refused per gate", () => {
  const source = () => zipSync({
    "manifest.json": strToU8(JSON.stringify({ chorusVersion: "6.3.0" })),
    "experiment.json": strToU8(JSON.stringify({ experiment: { name: "synthetic", panels: [{ name: "Panel 1", analysis: { gates: [] } }] } })),
  });
  const chorus = (t: GatingTree) => {
    const s = sample();
    return exportChorusExperiment({
      source: source(), channels: s.channels.map((ch) => ({ key: ch.key, pnn: ch.pnn })), keywords: s.fcs.keywords,
      gates: t.gates, populations: t.populations, root_population_id: t.root_population_id,
    });
  };
  it("writes every gate kind with no refusal", () => {
    for (const kind of ["rectangle", "polygon", "ellipse", "quadrant", "spider"] as const) {
      expect(chorus(tree(kind, "linear")).gateRefusals).toEqual([]);
    }
  });
  it("names a reference to a gate the tree does not hold, with the population left out", () => {
    const t = tree("rectangle", "linear");
    const p = newPopulation("Nowhere", [newGateRef("g_nowhere", true)], t.root_population_id, "and");
    const populations = linkChildToParent({ ...t.populations, [p.population_id]: p }, p.population_id, t.root_population_id);
    const r = chorus({ ...t, populations });
    expect(r.gateRefusals).toEqual([{ gate_id: "g_nowhere", name: "g_nowhere", reason: "no-gate", message: '"Nowhere" was left out with everything beneath it: its gate is missing.' }]);
    expect(r.warnings).toContain(r.gateRefusals[0].message);
  });
});

describe("hierarchy CSV: written or refused per gate", () => {
  const csv = (t: GatingTree) => {
    const s = sample();
    return exportHierarchyCsv(Object.values(t.gates), t.populations, t.root_population_id, "refusals", { context: s, cofactor: s.arcsinhCofactor });
  };
  it("writes a rectangle and a raw polygon with no refusal", () => {
    expect(csv(tree("rectangle", "linear")).gateRefusals).toEqual([]);
    expect(csv(tree("polygon", "linear")).gateRefusals).toEqual([]);
  });
  it("refuses an ellipse and a quadrant as kinds the grammar has no line for", () => {
    for (const kind of ["ellipse", "quadrant"] as const) {
      const r = csv(tree(kind, "linear"));
      expectRefused(r.gateRefusals, r.notes, kind, "kind");
    }
  });
  it("refuses a polygon on a transform the file cannot name", () => {
    const r = csv(tree("polygon", "logicle"));
    expectRefused(r.gateRefusals, r.notes, "polygon", "form");
  });
});

describe("Gating-ML: written or refused per gate", () => {
  it("writes every gate kind with no refusal", () => {
    for (const kind of ["rectangle", "polygon", "ellipse", "quadrant"] as const) {
      const gateRefusals: GateRefusal[] = [];
      exportGatingML({ ...tree(kind, "linear"), sample: sample(), format: "standard", timestamp: "2026-12-15T00:00:00", gateRefusals });
      expect(gateRefusals).toEqual([]);
    }
  });
  it("lists a spider quadrant left out once its omission is accepted", () => {
    const gateRefusals: GateRefusal[] = [];
    exportGatingML({ ...tree("spider", "linear"), sample: sample(), format: "standard", timestamp: "2026-12-15T00:00:00", allowQuadrantOmission: true, gateRefusals });
    expect(gateRefusals).toEqual([{ gate_id: "g_spider", name: "G_spider", reason: "form", message: null }]);
  });
});

it("a writer's switch over gate kinds compiles only where every kind has a case", () => {
  const handled = (g: Gate): string => {
    switch (g.gate_type) {
      case "rectangle":
      case "polygon":
      case "ellipse":
      case "quadrant":
        return g.gate_type;
      default:
        return unhandledGate(g);
    }
  };
  expect(handled(tree("rectangle", "linear").gates.g_rectangle)).toBe("rectangle");
  const missing = (g: Gate): string => {
    switch (g.gate_type) {
      case "rectangle":
      case "polygon":
      case "ellipse":
        return g.gate_type;
      default:
        // @ts-expect-error a quadrant reaches the default, so the switch does not compile
        return unhandledGate(g);
    }
  };
  expect(missing(tree("quadrant", "linear").gates.g_quadrant)).toBe("quadrant");
});
