// A coordinate dragged below zero on a gate stored in Gating-ML 2.0's standard flog, and what
// saving the workspace then does (round 3 of "GateLab architecture changes against recurring
// defects", item 5; David, 2026-12-20, option (a) and the version 3 save refusal).
//
// Sample.rawToGate (src/engine/sample.ts, the flog branch) places such a coordinate as far down as
// flog goes. It used to return forward(Number.MIN_VALUE), but Number.MIN_VALUE / T underflows to 0,
// so the value was log10(0) = -Infinity: a version 2 save stopped, and a version 3 save wrote it as
// null into a file that did not reopen. It now returns the same floor taken in log space, which is
// finite, and both formats save and reopen. A workspace that holds a coordinate that is not finite
// in any other way is refused on save in both formats, naming the gate. Synthetic files D1 and D2
// (interchangeRoundTrip/harness.ts) and the workspace-key fixture.
import { describe, expect, it } from "vitest";
import { FILES, eventsByPath, openForCase, treeFor } from "./interchangeRoundTrip/harness";
import {
  migrateWorkspaceToV2, packWorkspaceForStorage, packWorkspaceReference, readWorkspaceEnvelope, validateWorkspace, type WorkspaceFile,
} from "./engine/workspace";
import {
  createPortableWorkspaceV3ArchivePlan, packWorkspaceV3ForStorage, packWorkspaceV3Reference, validateWorkspaceV3,
  writePortableWorkspaceV3Archive, type WorkspaceFileV3,
} from "./engine/workspaceV3";
import { stampWorkspaceV3 } from "./engine/workspaceFeatures";
import { parseFcs } from "./engine/fcs";
import { Sample, transformFromSpec } from "./engine/sample";
import type { Gate, PolyRectGate, QuadrantGate } from "./engine/models";
import type { GatingTree } from "./headless/headless";
import { fullWorkspaceFcs, fullWorkspaceV2, fullWorkspaceV3 } from "./workspaceKeys.fixture";

const toBuffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const sample = (file: (typeof FILES)[number] = FILES[0]) => openForCase(file, "none");
const key = (pnn: string) => sample().channels.find((ch) => ch.pnn === pnn)!.key;
type Flog = { kind: "flog"; T: number; M: number; standard: true };

/** As far down as Gating-ML 2.0's flog goes: the flog of the smallest positive double, in log space. */
const floorOf = (spec: Flog): number => (Math.log10(Number.MIN_VALUE) - Math.log10(spec.T)) / spec.M + 1;

/** rawToGate's flog branch as it was on master ebdfaad5, for the before-and-after comparison. */
function rawToGateOnMaster(spec: Flog, v: number): number {
  const forward = transformFromSpec(spec).forward;
  const y = forward(v);
  return !Number.isFinite(y) && Number.isFinite(v) ? forward(Number.MIN_VALUE) : y;
}

function trees() {
  return {
    polygon: treeFor("polygon", "log", key),
    quadrant: treeFor("quadrant", "log", key),
  };
}

/** The harness's polygon and quadrant on standard flog, each with one coordinate dragged to the display position of raw `to`. */
function dragged(to: number): { polygon: PolyRectGate; quadrant: QuadrantGate } {
  const s = sample();
  const polygon = trees().polygon.gates.g_polygon as PolyRectGate;
  const quadrant = trees().quadrant.gates.g_quadrant as QuadrantGate;
  // Where the user drops the point on the plot.
  const drop = s.rawToDisplay(polygon.y_channel, to);
  return {
    polygon: { ...polygon, vertices: polygon.vertices.map(([x, y], i) => (i === 0 ? [x, s.displayToGate(polygon, polygon.y_channel, drop)] : [x, y])) },
    quadrant: { ...quadrant, center: [quadrant.center[0], s.displayToGate(quadrant, quadrant.y_channel, drop)] },
  };
}
const draggedBelowZero = () => dragged(-50);

/** The gate with its stored y coordinate (first polygon vertex, or quadrant centre) replaced. */
function withY(gate: PolyRectGate | QuadrantGate, y: unknown): Gate {
  return gate.gate_type === "quadrant"
    ? { ...gate, center: [gate.center[0], y as number] }
    : { ...gate, vertices: gate.vertices.map(([x, vy], i) => (i === 0 ? [x, y as number] : [x, vy])) };
}

function withGateV2(gate: Gate): WorkspaceFile {
  const ws = fullWorkspaceV2();
  return { ...ws, gating: { ...ws.gating, gates: { ...ws.gating.gates, [gate.gate_id]: gate }, gate_order: [...ws.gating.gate_order, gate.gate_id] } };
}

async function withGateV3(gate: Gate): Promise<WorkspaceFileV3> {
  const v3 = await fullWorkspaceV3();
  return { ...v3, gating: { ...v3.gating, gates: { ...v3.gating.gates, [gate.gate_id]: gate }, gate_order: [...v3.gating.gate_order, gate.gate_id] } };
}

const fixtureSample = (dataPath: string) => new Sample(parseFcs(toBuffer(fullWorkspaceFcs()[dataPath])));

/** What the app hands validateWorkspaceV3 on reopen: each file's channels and instrument. */
function contextsFor(ws: WorkspaceFileV3) {
  return Object.fromEntries(ws.samples.map((wss) => {
    const loaded = fixtureSample(wss.dataPath);
    return [wss.dataPath, { sampleChannels: loaded.channels, instrumentKind: loaded.instrument }];
  }));
}

/** The app's version 3 bundle: the portable archive plan, streamed. */
async function portableV3(ws: WorkspaceFileV3): Promise<Uint8Array> {
  const fcs = fullWorkspaceFcs();
  const plan = await createPortableWorkspaceV3ArchivePlan(ws, ws.samples.map((wss) => ({ dataPath: wss.dataPath, fcsBytes: fcs[wss.dataPath], sample: fixtureSample(wss.dataPath) })));
  const chunks: Uint8Array[] = [];
  await writePortableWorkspaceV3Archive(plan, async (chunk) => { chunks.push(chunk); });
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}

const storedY = (gate: Gate): unknown => (gate.gate_type === "quadrant" ? gate.center[1] : (gate as PolyRectGate).vertices[0][1]);
const refusal = (gate: Gate) => gate.gate_type === "quadrant"
  ? `quadrant gate "${gate.gate_id}" has an invalid center.`
  : `${gate.gate_type} gate "${gate.gate_id}" has invalid geometry.`;

/** Each population's events on D1 and D2 under the tree, by path. */
const members = (tree: GatingTree) => FILES.map((file) => eventsByPath(sample(file), tree));
const replaced = (tree: GatingTree, gate: Gate): GatingTree => ({ ...tree, gates: { ...tree.gates, [gate.gate_id]: gate } });

describe("a flog coordinate dragged below zero (sample.ts rawToGate)", () => {
  it("is stored at the finite floor, by the app's own conversion from the plot", () => {
    const { polygon, quadrant } = draggedBelowZero();
    const spec = polygon.transforms![polygon.y_channel] as Flog;
    expect(floorOf(spec)).toBeCloseTo(-72.05, 2);
    expect(polygon.vertices[0][1]).toBe(floorOf(spec));
    expect(quadrant.center[1]).toBe(floorOf(spec));
    // On master the same drop was -Infinity.
    expect(rawToGateOnMaster(spec, -50)).toBe(-Infinity);
  });

  it("saves and reopens as version 2, by reference and as a bundle", () => {
    const { polygon, quadrant } = draggedBelowZero();
    for (const gate of [polygon, quadrant] as Gate[]) {
      const ws = withGateV2(gate);
      for (const bytes of [packWorkspaceReference(ws), packWorkspaceForStorage(ws, fullWorkspaceFcs(), "bundle")]) {
        const back = migrateWorkspaceToV2(readWorkspaceEnvelope(bytes).raw);
        expect(validateWorkspace(back)).toBe(true);
        expect(storedY(back.gating.gates[gate.gate_id])).toBe(storedY(gate));
      }
    }
  });

  it("saves and reopens as version 3, by reference and as a bundle", async () => {
    const { polygon, quadrant } = draggedBelowZero();
    for (const gate of [polygon, quadrant] as Gate[]) {
      const ws = await withGateV3(gate);
      const saves = [
        packWorkspaceV3Reference(ws),
        packWorkspaceV3ForStorage(ws, fullWorkspaceFcs(), "bundle"),
        await portableV3(ws),
      ];
      for (const bytes of saves) {
        const back = await validateWorkspaceV3(readWorkspaceEnvelope(bytes).raw, contextsFor(ws));
        expect(storedY(back.gating.gates[gate.gate_id])).toBe(storedY(gate));
      }
    }
  });

  it("holds the events of the drawn shape on D1 and D2, which -Infinity did not for a polygon", () => {
    const { polygon, quadrant } = draggedBelowZero();
    const spec = polygon.transforms![polygon.y_channel] as Flog;
    const { polygon: pTree, quadrant: qTree } = trees();
    const onMaster = rawToGateOnMaster(spec, -50);
    // The quadrant holds what it held with -Infinity: an event below zero is NaN in flog and in no
    // quadrant either way, and these files carry no event at exactly raw 0 (flog -Infinity).
    expect(members(replaced(qTree, quadrant))).toEqual(members(replaced(qTree, withY(quadrant, onMaster))));
    // The polygon holds what the same polygon holds with its vertex at any depth further down (the
    // drawn shape). With -Infinity it held more: events outside that shape, all with positive raw
    // values (D1 121 events in place of 113, D2 121 in place of 110).
    const now = members(replaced(pTree, polygon));
    expect(now).toEqual(members(replaced(pTree, withY(polygon, -1000))));
    const before = members(replaced(pTree, withY(polygon, onMaster)));
    now.forEach((byPath, f) => {
      for (const [path, idx] of byPath) {
        const held = new Set(before[f].get(path));
        expect(idx.every((i) => held.has(i))).toBe(true);
      }
    });
    expect(now.map((byPath) => byPath.get("P_polygon")!.length)).toEqual([113, 110]);
    expect(before.map((byPath) => byPath.get("P_polygon")!.length)).toEqual([121, 121]);
  });
});

describe("a flog gate with no coordinate below zero", () => {
  it("is stored and counted exactly as on master", () => {
    const spec = (trees().polygon.gates.g_polygon as PolyRectGate).transforms![key("FL2-A")] as Flog;
    // rawToGate is unchanged wherever flog has a value: every drop above zero stores what master stored.
    for (const to of [0.5, 50, 1000, 50000, 262144, 1e7]) {
      const { polygon, quadrant } = dragged(to);
      // The raw value the app converts: the drop read back off the plot.
      const s = sample();
      const raw = s.displayToRaw(polygon.y_channel, s.rawToDisplay(polygon.y_channel, to));
      expect(raw).toBeGreaterThan(0);
      expect(storedY(polygon)).toBe(rawToGateOnMaster(spec, raw));
      expect(storedY(quadrant)).toBe(rawToGateOnMaster(spec, raw));
    }
    // And each gate's members, on both files, are those of the same gate stored by master's conversion.
    const { polygon: pTree, quadrant: qTree } = trees();
    for (const raw of [50, 1000, 50000]) {
      const { polygon, quadrant } = dragged(raw);
      for (const [tree, gate] of [[pTree, polygon], [qTree, quadrant]] as [GatingTree, PolyRectGate | QuadrantGate][]) {
        const now = members(replaced(tree, gate));
        expect(now).toEqual(members(replaced(tree, withY(gate, rawToGateOnMaster(spec, sample().displayToRaw(gate.y_channel, sample().rawToDisplay(gate.y_channel, raw)))))));
        expect([...now[0].values()].some((idx) => idx.length > 0)).toBe(true);
      }
    }
  });
});

describe("a workspace that already holds a coordinate that is not finite", () => {
  const bad = [-Infinity, Infinity, NaN, null];

  it("is refused on a version 2 save, naming the gate", () => {
    const { polygon, quadrant } = draggedBelowZero();
    for (const gate of [polygon, quadrant]) {
      for (const y of bad) {
        const g = withY(gate, y);
        const ws = withGateV2(g);
        expect(() => packWorkspaceReference(ws)).toThrow(refusal(g));
        expect(() => packWorkspaceForStorage(ws, fullWorkspaceFcs(), "reference")).toThrow(refusal(g));
        expect(() => packWorkspaceForStorage(ws, fullWorkspaceFcs(), "bundle")).toThrow(refusal(g));
      }
    }
  });

  it("is refused on a version 3 save, naming the gate, by reference and as a bundle", async () => {
    const { polygon, quadrant } = draggedBelowZero();
    for (const gate of [polygon, quadrant]) {
      for (const y of bad) {
        const g = withY(gate, y);
        const ws = await withGateV3(g);
        expect(() => packWorkspaceV3Reference(ws)).toThrow(`Invalid GateLab workspace: ${refusal(g)}`);
        expect(() => packWorkspaceV3ForStorage(ws, fullWorkspaceFcs(), "reference")).toThrow(refusal(g));
        expect(() => packWorkspaceV3ForStorage(ws, fullWorkspaceFcs(), "bundle")).toThrow(refusal(g));
        await expect(portableV3(ws)).rejects.toThrow(refusal(g));
      }
    }
  });

  it("a version 3 file master already wrote with null in it is still refused on open, naming the gate", async () => {
    // What packWorkspaceV3Reference wrote on master for a -Infinity coordinate: the same JSON, with null.
    const { polygon, quadrant } = draggedBelowZero();
    for (const gate of [polygon, quadrant]) {
      const ws = await withGateV3(withY(gate, -Infinity));
      const written = JSON.parse(JSON.stringify(stampWorkspaceV3(ws), null, 2)) as WorkspaceFileV3;
      expect(storedY(written.gating.gates[gate.gate_id])).toBeNull();
      await expect(validateWorkspaceV3(written, contextsFor(ws))).rejects.toThrow(refusal(gate));
    }
  });
});
