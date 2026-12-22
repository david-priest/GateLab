// @vitest-environment jsdom
//
// Interchange round trip (harness.ts) of a raw polygon drawn on the biex floors of FL1-A x FL2-A,
// stored with its slab (gatePayload.ts, polygonWithSlab): a vertex on the corner of both floors,
// an edge along each floor. Both files are shown on a biex whose table starts near raw -132, below
// which 22 of D1's FL2-A values lie, so the slab holds events. Each writer is run and read back
// as the app runs them; the populations' events are compared with GateLab's own.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FILES, FORMATS, eventsByPath, fcsBytes, openForCase, runCase, treeFor, type Format, type Status } from "./harness";
import type { Sample } from "../engine/sample";
import type { BiexParams } from "../engine/biex";
import type { PolyRectGate } from "../engine/models";
import { exportGatingML } from "../engine/gatingmlExport";
import { exportFlowJoWorkspace } from "../engine/flowjoExport";
import { exportFlowJo11Workbench } from "../engine/flowjo11Export";
import { flowJo11WorkbenchToWorkspace, readFlowJo11Workbench } from "../engine/flowjo11Workbench";
import { importGatingOnto, openFcs, type GatingTree } from "../headless/headless";
import { polygonFromDisplay, polygonSlabParts } from "../plots/gatePayload";

const BIEX: BiexParams = { maxValue: 262144, pos: 4.42, neg: 0, widthBasis: -10, channelRange: 256, tableChannels: 4096 };

/** The harness's polygon tree with its polygon drawn on the floors, the files shown on biex. */
function slabbedTree(key: (pnn: string) => string, originals: Sample[]): GatingTree {
  const x = key("FL1-A"), y = key("FL2-A");
  for (const s of originals) for (const ch of [x, y]) {
    const i = s.index(ch)!;
    s.setFluorScale(i, "biex");
    if (!s.setFluorBiexParams(i, BIEX)) throw new Error("biex refused");
  }
  const s = originals[0];
  const lo = (ch: string) => s.rawToDisplay(ch, -Infinity), hi = (ch: string) => s.rawToDisplay(ch, Infinity);
  const F = (fx: number, fy: number): [number, number] => [lo(x) + fx * (hi(x) - lo(x)), lo(y) + fy * (hi(y) - lo(y))];
  const tree = treeFor("polygon", "linear", key);
  const g = tree.gates["g_polygon"];
  if (g.gate_type !== "polygon") throw new Error("not a polygon");
  tree.gates["g_polygon"] = { ...g, vertices: polygonFromDisplay(s, g, [F(0, 0), F(0.7, 0), F(0.8, 0.6), F(0.4, 0.8), F(0, 0.5)]) };
  return tree;
}

/**
 * What each format does with it. FlowJo 11: the writer sizes the linear axes as the outline alone
 * would and writes the slab on the axis's end, beyond the files' data (flowjo11Export.ts,
 * slabClipped), so the slab holds the same events; the workbench's test of each event on its display
 * channel still moves events along the drawn outline, as it does for any raw polygon (1 event in each
 * file, the same as the outline's own export), and the writer names the gate and the events.
 */
const EXPECTED: Record<Format, Status> = {
  flowjo10: "pass", flowjo11: "noted", chorus: "pass", hierarchyCsv: "pass", gatingml: "pass", gatingmlCytobank: "pass",
};

describe("a raw polygon with a slab on biex floors, round trip", () => {
  it("has a slab that holds events", () => {
    const originals = FILES.map((f) => openForCase(f, "none"));
    const key = (pnn: string) => originals[0].channels.find((ch) => ch.pnn === pnn)!.key;
    const tree = slabbedTree(key, originals);
    const g = tree.gates["g_polygon"] as PolyRectGate;
    expect(polygonSlabParts(g.vertices).outline).toHaveLength(5);
    expect(g.vertices).toHaveLength(13);
    const y = originals[0].gatingData().column(key("FL2-A"))!;
    expect(Array.from(y).filter((v) => v < originals[0].displayToRaw(key("FL2-A"), -Infinity)).length).toBe(22);
  });

  for (const format of FORMATS) {
    it(`${format}: ${EXPECTED[format]}`, () => {
      const out = runCase({ format, gate: "polygon", axis: "linear", comp: "none" }, slabbedTree);
      expect(out.status, out.detail).toBe(EXPECTED[format]);
    });
  }

  /** Each file's events in P_polygon, as GateLab gates them and as read back from a FlowJo 11 export. */
  const throughFlowJo11 = (originals: Sample[], tree: GatingTree) => {
    let n = 0;
    const uuid = () => `00000000-0000-0000-0000-${String(n++).padStart(12, "0")}`;
    const r = exportFlowJo11Workbench({ samples: originals.map((s, i) => ({ sample: s, fileName: FILES[i].name, ...tree })), fcsFolder: "/data", name: "slab", uuid });
    const text = flowJo11WorkbenchToWorkspace(readFlowJo11Workbench(r.bytes));
    return FILES.map((f, i) => {
      const imp = importGatingOnto(openFcs(fcsBytes(f, false), f.name), f.name, text, "slab.flowjo");
      const g = Object.values(imp.tree.gates).find((q) => q.gate_type === "polygon");
      return { before: eventsByPath(originals[i], tree).get("P_polygon")!, after: eventsByPath(imp.sample, imp.tree).get("P_polygon")!, transforms: g?.transforms };
    });
  };
  const changed = ({ before, after }: { before: number[]; after: number[] }) => ({
    lost: before.filter((e) => !after.includes(e)), gained: after.filter((e) => !before.includes(e)),
  });

  it("FlowJo 11: the slab holds the same events, and moves none the outline's own export does not", () => {
    const originals = FILES.map((f) => openForCase(f, "none"));
    const key = (pnn: string) => originals[0].channels.find((ch) => ch.pnn === pnn)!.key;
    const tree = slabbedTree(key, originals);
    const slabbed = throughFlowJo11(originals, tree);
    FILES.forEach((_, i) => {
      const s = originals[i];
      const floor = (pnn: string) => s.displayToRaw(key(pnn), -Infinity);
      const x = s.gatingData().column(key("FL1-A"))!, y = s.gatingData().column(key("FL2-A"))!;
      const onFloor = (e: number) => x[e] < floor("FL1-A") || y[e] < floor("FL2-A");
      // The events beyond either table, which the slab holds, are the same ones.
      expect(slabbed[i].after.filter(onFloor)).toEqual(slabbed[i].before.filter(onFloor));
      expect(slabbed[i].before.filter(onFloor).length).toBeGreaterThan(0);
    });
    // The same outline without its slab, on the same files: its export is placed on the same axes
    // and moves the same events (the workbench's test of each event on its display channel, along
    // the drawn outline), so the slab adds no difference of its own.
    const plain = FILES.map((f) => openForCase(f, "none"));
    const g = tree.gates["g_polygon"] as PolyRectGate;
    const outline = throughFlowJo11(plain, { ...tree, gates: { ...tree.gates, g_polygon: { ...g, vertices: polygonSlabParts(g.vertices).outline } } });
    expect(slabbed.map((o) => o.transforms)).toEqual(outline.map((o) => o.transforms));
    expect(slabbed.map(changed)).toEqual(outline.map(changed));
    // Before slabbed coordinates were brought in: D1 135 -> 162, D2 150 -> 173.
    expect(slabbed.map((o) => [o.before.length, o.after.length])).toEqual([[135, 134], [150, 149]]);
    expect(outline.map((o) => [o.before.length, o.after.length])).toEqual([[109, 108], [122, 121]]);
  });

  it("FlowJo 11: an axis is widened to hold the events beyond the outline's axis on a slab's side", () => {
    // Every event below raw 3000 on FL2-A, with a slab on both sides of FL1-A and below FL2-A: the
    // outline alone (FL2-A at 3000) gives no room below it, so both axes are widened to the data.
    const originals = FILES.map((f) => openForCase(f, "none"));
    const key = (pnn: string) => originals[0].channels.find((ch) => ch.pnn === pnn)!.key;
    const tree = slabbedTree(key, originals);
    const g = tree.gates["g_polygon"] as PolyRectGate;
    const far = 1e12, top = 3000;
    const out = throughFlowJo11(originals, { ...tree, gates: { ...tree.gates, g_polygon: { ...g, vertices: [[-far, -far], [far, -far], [far, top], [-far, top]] } } });
    FILES.forEach((_, i) => {
      const y = originals[i].gatingData().column(key("FL2-A"))!;
      const axis = (out[i].transforms![key("FL2-A")] as { axis: { minRange: number; maxRange: number } }).axis;
      const channel = (axis.maxRange - axis.minRange) / 256;
      // Every event GateLab holds is held, except within a display channel of the drawn top edge.
      const { lost, gained } = changed(out[i]);
      expect([...lost, ...gained].every((e) => Math.abs(y[e] - top) <= channel)).toBe(true);
      expect(out[i].before.length).toBeGreaterThan(0);
      expect(Math.min(...Array.from(y))).toBeGreaterThan(axis.minRange);
    });
  });

  it("FlowJo 11: a polygon with no slab coordinate is written as it was", () => {
    // The analysis and warnings of each export, hashed; the hashes were taken from the writer as it
    // was before slabbed polygons were clipped (flowjo11Export.ts, slabClipped).
    const hash = (tree: GatingTree, originals: Sample[]) => {
      let n = 0;
      const uuid = () => `00000000-0000-0000-0000-${String(n++).padStart(12, "0")}`;
      const r = exportFlowJo11Workbench({ samples: originals.map((s, i) => ({ sample: s, fileName: FILES[i].name, ...tree })), fcsFolder: "/data", name: "rt", uuid });
      return createHash("sha256").update(JSON.stringify(r.analysis)).update(JSON.stringify(r.warnings)).digest("hex");
    };
    const open = () => {
      const originals = FILES.map((f) => openForCase(f, "none"));
      return { originals, key: (pnn: string) => originals[0].channels.find((ch) => ch.pnn === pnn)!.key };
    };
    const expected = {
      linear: "649945d6c75eec7499397c59cf9fdbb82c87772fffa1809e5c4b9193dbb632de",
      biex: "97cc62d7da15cabe34d68ec4ad73409863d58e0141ba708718c66ce30d6d62bf",
      logicle: "19a5d554198e14aba8e179e67942b5ca363ed9394905b7267405ccde98b2ffae",
    } as const;
    for (const axis of ["linear", "biex", "logicle"] as const) {
      const { originals, key } = open();
      expect(hash(treeFor("polygon", axis, key), originals), axis).toBe(expected[axis]);
    }
    // The slabbed polygon's own outline, its slab taken off: 5 raw vertices on the biex floors.
    const { originals, key } = open();
    const tree = slabbedTree(key, originals);
    const g = tree.gates["g_polygon"] as PolyRectGate;
    tree.gates["g_polygon"] = { ...g, vertices: polygonSlabParts(g.vertices).outline };
    expect(hash(tree, originals)).toBe("16e5657dbd8b1f5247bcdc2b713f55f46ef96b349caca6d1437c8d71c5cf76f2");
  });

  it("comes back from FlowJo 10 and Gating-ML with its slab, so its handles stay on the outline", () => {
    const s = openForCase(FILES[0], "none");
    const key = (pnn: string) => s.channels.find((ch) => ch.pnn === pnn)!.key;
    const tree = slabbedTree(key, [s]);
    const stored = (tree.gates["g_polygon"] as PolyRectGate).vertices;
    const back = (text: string, source: string) => {
      const imp = importGatingOnto(openFcs(fcsBytes(FILES[0], false), FILES[0].name), FILES[0].name, text, source);
      const g = Object.values(imp.tree.gates).find((q) => q.gate_type === "polygon");
      return g?.gate_type === "polygon" ? g.vertices : [];
    };
    for (const format of ["standard", "cytobank"] as const) {
      expect(back(exportGatingML({ ...tree, sample: s, format, timestamp: "2026-12-15T00:00:00", warnings: [] }), "slab.xml")).toEqual(stored);
    }
    const wsp = exportFlowJoWorkspace({ samples: [{ sample: s, fileName: FILES[0].name, ...tree }], groups: [{ name: "treated", fileNames: [FILES[0].name] }], now: new Date(0) });
    expect(back(wsp.xml, "slab.wsp")).toEqual(stored);
  });
});
