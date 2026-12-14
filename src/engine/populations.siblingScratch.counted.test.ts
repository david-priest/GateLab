// A parent with many children, as a debarcoding strategy has: 96 sample populations under one
// QC population. Each child used to keep a list of event indices the size of its parent, held as a
// view of that list, so a 3.2M-event file carried 96 x 12 MB of lists at once and the Illustration
// tab's gating of it failed with "Array buffer allocation failed" (every heatmap cell grey, every
// count 0). The children now share one scratch list per parent and keep only what they hold.
//
// Synthetic events, drawn rectangle gates, counted against an independent walk over the events:
//   event i: x = (i mod 96) + 0.5, y = 5 when i mod 10 = 0 else 1, z = 1 when i mod 7 = 0 else 0.
//   Cells: y in [0, 2], so every event but each tenth one.
//   S01..S96 under Cells: x in [k + 0.1, k + 0.9] for k = 0..95, so the events with i mod 96 = k.
//   CD4_positive under S01: z in [0.5, 2], so the S01 events with i mod 7 = 0.
import { afterEach, describe, expect, it } from "vitest";
import { applyGatingStrategy } from "./populations";
import type { AssayData } from "./gates";
import type { Gate, Population, PopulationMap } from "./models";

const N = 9_600;
const SAMPLES = 96;

const pop = (id: string, parent: string | null, children: string[], gate?: string): Population => ({
  population_id: id,
  name: id,
  gate_refs: gate ? [{ gate_id: gate, include: true }] : [],
  gate_logic: "and",
  parent_id: parent,
  children,
  event_count: null,
  percent_of_parent: null,
});

const rect = (id: string, x: string, y: string, xMin: number, xMax: number, yMin: number, yMax: number): Gate => ({
  gate_id: id,
  name: id,
  gate_type: "rectangle",
  x_channel: x,
  y_channel: y,
  vertices: [[xMin, yMin], [xMax, yMax]],
  color: "#000000",
  label_offset: null,
});

const sampleId = (k: number) => `S${String(k + 1).padStart(2, "0")}`;

function fixture() {
  const x = new Float32Array(N), y = new Float32Array(N), z = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    x[i] = (i % SAMPLES) + 0.5;
    y[i] = i % 10 === 0 ? 5 : 1;
    z[i] = i % 7 === 0 ? 1 : 0;
  }
  const columns: Record<string, Float32Array> = { x, y, z };
  const data: AssayData = { n: N, column: (ch) => columns[ch] };
  const gates: Record<string, Gate> = {
    cells: rect("cells", "x", "y", -1, 200, 0, 2),
    cd4: rect("cd4", "z", "y", 0.5, 2, -1, 10),
  };
  const ids = Array.from({ length: SAMPLES }, (_, k) => sampleId(k));
  const populations: PopulationMap = {
    root: pop("root", null, ["Cells"]),
    Cells: pop("Cells", "root", ids, "cells"),
    CD4_positive: pop("CD4_positive", "S01", [], "cd4"),
  };
  ids.forEach((id, k) => {
    gates[`g${k}`] = rect(`g${k}`, "x", "y", k + 0.1, k + 0.9, -1, 10);
    populations[id] = pop(id, "Cells", id === "S01" ? ["CD4_positive"] : [], `g${k}`);
  });
  return { data, gates, populations };
}

/** The members of each population, worked out from the events directly. */
function expected(): Record<string, number[]> {
  const out: Record<string, number[]> = { root: [], Cells: [], CD4_positive: [] };
  for (let k = 0; k < SAMPLES; k++) out[sampleId(k)] = [];
  for (let i = 0; i < N; i++) {
    out.root.push(i);
    if (i % 10 === 0) continue;
    out.Cells.push(i);
    const k = i % SAMPLES;
    out[sampleId(k)].push(i);
    if (k === 0 && i % 7 === 0) out.CD4_positive.push(i);
  }
  return out;
}

const RealUint32Array = globalThis.Uint32Array;
afterEach(() => {
  globalThis.Uint32Array = RealUint32Array;
});

describe("applyGatingStrategy with many children under one parent", () => {
  it("counts every sample population and the population beneath one exactly", () => {
    const { data, gates, populations } = fixture();
    const { masks, populations: counted } = applyGatingStrategy(gates, populations, "root", data);
    const want = expected();
    // 8,640 cells (every tenth event is outside), 80 in S01 (i = 0, 96, ..., 9,504 less every fifth),
    // 12 CD4_positive in S01 (i = 672 k for k = 0..14, less k = 0, 5, 10).
    expect(want.Cells).toHaveLength(8_640);
    expect(want.S01).toHaveLength(80);
    expect(want.CD4_positive).toHaveLength(12);
    for (const [id, members] of Object.entries(want)) {
      expect(counted[id].event_count, id).toBe(members.length);
      const mask = masks[id];
      expect(mask.length).toBe(N);
      const got: number[] = [];
      for (let i = 0; i < N; i++) if (mask[i]) got.push(i);
      expect(got, id).toEqual(members);
    }
    expect(counted.S01.percent_of_parent).toBe(0.93); // 80 / 8,640
    expect(counted.CD4_positive.percent_of_parent).toBe(15); // 12 / 80
  });

  it("keeps index lists the size of what each population holds, not one the parent's size per child", () => {
    let bytes = 0;
    class Counted extends RealUint32Array {
      // Every Uint32Array the gating makes, by length or as a copy (slice makes one of its kind).
      constructor(...args: unknown[]) {
        super(...(args as unknown as [number]));
        bytes += this.byteLength;
      }
    }
    globalThis.Uint32Array = Counted as unknown as Uint32ArrayConstructor;
    const { data, gates, populations } = fixture();
    applyGatingStrategy(gates, populations, "root", data);
    globalThis.Uint32Array = RealUint32Array;
    // The root's list and one scratch list for its child (N each), then Cells' own list and one
    // scratch list for its 96 children (8,640 each), then S01's list (80) and its scratch (80);
    // the leaves keep none: 4 * (2 * 9,600 + 2 * 8,640 + 2 * 80) bytes. A list the parent's size
    // per child was 4 * (9,600 + 9,600 + 96 * 8,640 + 80) bytes, about 23 times as much.
    expect(bytes).toBe(4 * (2 * N + 2 * 8_640 + 2 * 80));
  });
});
