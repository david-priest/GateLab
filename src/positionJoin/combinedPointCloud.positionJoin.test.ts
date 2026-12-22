// Position-join properties (proposal B2) of the Gating tab's pooled point cloud,
// buildCombinedSamplePointCloud: each drawn point carries the file it came from (`sampleOf`, a
// position in the inputs) and its event in that file (`eventIndex`), and the pooled payload's
// per-point arrays (x, y, colour) are read by those positions. The second code review's REND-5
// (a pooled "Size by" giving points another event's size) was a join of a per-point array by
// position; App now leaves sizes off a pooled cloud, and the arrays this builder returns are
// checked here: every point's x, y and colour are its own event's, whatever the files' order, and
// a file left out or added changes no other file's points when nothing is capped. Synthetic files
// f1 to f6 (D1.fcs to D6.fcs); nothing here is a real experiment.

import { describe, expect, it } from "vitest";
import type { FcsFile } from "../engine/fcs";
import { Sample } from "../engine/sample";
import { buildCombinedSamplePointCloud, type CombinedSamplePlotInput, type CombinedSamplePointCloud } from "../engine/multiSamplePlot";
import { forCases, type Rng } from "./prop";

const N = 150;

function fcs(rng: Rng, k: number, n: number): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: n,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
      { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
    ],
    // Each file's events in a range of their own, so a point can be told by its value as well.
    columns: [
      Float32Array.from({ length: n }, (_, i) => 1000 * k + 10 * i + rng.int(0, 9)),
      Float32Array.from({ length: n }, () => rng.int(0, 5000)),
    ],
  };
}

type Colouring = "none" | "index" | "array" | "lazy" | "mixed";

/** Random inputs f1..fn: events, a population mask or none, and a colouring. */
function inputs(rng: Rng): CombinedSamplePlotInput[] {
  const n = rng.int(1, 6);
  const colouring: Colouring = rng.pick(["none", "index", "array", "lazy", "mixed"] as const);
  return Array.from({ length: n }, (_, j) => {
    const k = j + 1;
    const events = rng.int(0, 14);
    const sample = new Sample(fcs(rng, k, events));
    const mask = rng.bool(0.7) ? Uint8Array.from({ length: events }, () => (rng.bool(0.6) ? 1 : 0)) : null;
    const input: CombinedSamplePlotInput = { id: `f${k}`, name: `D${k}.fcs`, sample, xIndex: 0, yIndex: 1, mask };
    const mode = colouring === "mixed" ? rng.pick(["none", "index", "array", "lazy"] as const) : colouring;
    if (mode === "index") input.colorIndex = k;
    if (mode === "array") input.colors = Uint8Array.from({ length: events }, (_, e) => (k * 16 + e) % 251);
    if (mode === "lazy") input.colorAt = (e) => (k * 32 + 3 * e) % 251;
    return input;
  });
}

/** The colour an input gives its event, as the builder is documented to read it. */
const colourOf = (input: CombinedSamplePlotInput, e: number) => input.colors?.[e] ?? input.colorAt?.(e) ?? input.colorIndex ?? 0;

interface Point {
  x: number;
  y: number;
  colour: number;
}

/**
 * Each point by identity, `<file id>#<event>`, with what it is drawn with. A cloud without colours
 * is read as colour 0, as a file without a colour is in a coloured cloud: leaving out or adding
 * the one coloured file switches the cloud's colours off or on.
 */
function byIdentity(cloud: CombinedSamplePointCloud, from: readonly CombinedSamplePlotInput[]): Map<string, Point> {
  const out = new Map<string, Point>();
  for (let p = 0; p < cloud.x.length; p++) {
    const input = from[cloud.sampleOf![p]];
    out.set(`${input.id}#${cloud.eventIndex![p]}`, { x: cloud.x[p], y: cloud.y[p], colour: cloud.colors ? cloud.colors[p] : 0 });
  }
  return out;
}

const pointsOf = (points: Map<string, Point>, id: string) => [...points].filter(([key]) => key.startsWith(`${id}#`)).sort(([a], [b]) => a.localeCompare(b));
const selected = (input: CombinedSamplePlotInput) => {
  const n = input.sample.fcs.nEvents;
  return input.mask ? input.mask.reduce((total, v, e) => total + (v && e < n ? 1 : 0), 0) : n;
};

describe("Pooled point cloud: each point is its own event's (buildCombinedSamplePointCloud)", () => {
  it("binds every point's x, y and colour to the event its file and event index name", () => {
    forCases(N, 1, ({ rng, tag }) => {
      const from = inputs(rng);
      const cap = rng.bool() ? Infinity : rng.int(1, 40);
      const cloud = buildCombinedSamplePointCloud(from, cap, { origins: true });
      expect(cloud.sampleOf!.length, tag).toBe(cloud.x.length);
      for (let p = 0; p < cloud.x.length; p++) {
        const input = from[cloud.sampleOf![p]];
        const e = cloud.eventIndex![p];
        expect(input.mask ? input.mask[e] : 1, `${tag} point ${p} is in its file's population`).toBe(1);
        expect(cloud.x[p], `${tag} point ${p} x`).toBe(input.sample.displayColumn(0)[e]);
        expect(cloud.y[p], `${tag} point ${p} y`).toBe(input.sample.displayColumn(1)[e]);
        if (cloud.colors) expect(cloud.colors[p], `${tag} point ${p} colour`).toBe(colourOf(input, e));
      }
      // The counts are each file's own, by id.
      expect(cloud.sampleEventCounts.map((c) => [c.id, c.name, c.eventCount]), tag).toEqual(from.map((input) => [input.id, input.name, selected(input)]));
      expect(cloud.x.length, `${tag} the cap holds`).toBeLessThanOrEqual(Number.isFinite(cap) ? cap : Infinity);
    });
  });

  it("draws every file's points the same in any order of the files", () => {
    forCases(N, 2, ({ rng, tag }) => {
      const from = inputs(rng);
      const cap = rng.bool() ? Infinity : rng.int(1, 40);
      const shuffled = rng.permute(from);
      const a = buildCombinedSamplePointCloud(from, cap, { origins: true });
      const b = buildCombinedSamplePointCloud(shuffled, cap, { origins: true });
      const pa = byIdentity(a, from);
      const pb = byIdentity(b, shuffled);
      expect(b.x.length, `${tag} total points`).toBe(a.x.length);
      expect(b.eventCount, tag).toBe(a.eventCount);
      for (const input of from) {
        const ea = pointsOf(pa, input.id);
        const eb = pointsOf(pb, input.id);
        if (!Number.isFinite(cap)) {
          expect(eb, `${tag} ${input.id}'s points`).toEqual(ea);
          continue;
        }
        // A shared cap is split by largest remainders, ties going to the file first in the list,
        // so a file's share can move by one point with the order (by design: deterministic, and
        // the total never exceeds the cap). With the same share, it draws the same events.
        expect(Math.abs(eb.length - ea.length), `${tag} ${input.id}'s share`).toBeLessThanOrEqual(1);
        if (eb.length === ea.length) expect(eb, `${tag} ${input.id}'s points`).toEqual(ea);
      }
    });
  });

  it("leaves every other file's points as they were when one file is left out or added (no cap)", () => {
    forCases(N, 3, ({ rng, tag }) => {
      const from = inputs(rng);
      const whole = byIdentity(buildCombinedSamplePointCloud(from, Infinity, { origins: true }), from);
      if (from.length > 1) {
        const out = rng.int(0, from.length - 1);
        const kept = from.filter((_, j) => j !== out);
        const dropped = byIdentity(buildCombinedSamplePointCloud(kept, Infinity, { origins: true }), kept);
        for (const input of kept) expect(pointsOf(dropped, input.id), `${tag} drop ${from[out].id}: ${input.id}`).toEqual(pointsOf(whole, input.id));
        expect(pointsOf(dropped, from[out].id), `${tag} drop ${from[out].id}`).toEqual([]);
      }
      // A file f9 added at a random place.
      const extra: CombinedSamplePlotInput = { id: "f9", name: "D9.fcs", sample: new Sample(fcs(rng, 9, rng.int(1, 10))), xIndex: 0, yIndex: 1, mask: null, colorIndex: 9 };
      const at = rng.int(0, from.length);
      const added = [...from.slice(0, at), extra, ...from.slice(at)];
      const withExtra = byIdentity(buildCombinedSamplePointCloud(added, Infinity, { origins: true }), added);
      for (const input of from) expect(pointsOf(withExtra, input.id), `${tag} add f9 at ${at}: ${input.id}`).toEqual(pointsOf(whole, input.id));
    });
  });
});
