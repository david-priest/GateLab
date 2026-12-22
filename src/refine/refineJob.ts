// refineJob.ts — Refine gates as a job a Web Worker can run (David, 2026-12-16: Refine was slow,
// with a long lag on each tick). The main thread prepares the job once per Start: for each
// population whose children are a barcoding scheme, its events on each file (the files pooled as
// Refine gates pools them), and of those events only the columns the refinement reads: the
// scheme's channels as displayed, and each gate's channels as the gate is evaluated. The worker
// (refine.worker.ts) runs refineBarcodeGates on them, group by group as refineTree does, on a
// sample that answers the four questions the refinement asks of a file with these columns.
// The gates proposed are the ones refineTree proposes on the whole files.

import { flowJoGridScale } from "../engine/flowjoGrid";
import { drawnRaw, isUnbounded, type Gate, type TransformSpec } from "../engine/models";
import { transformFromSpec, type Sample } from "../engine/sample";
import { refineBarcodeGates, type RefineOptions, type RefineSample, type RefineScheme, type RefineTree } from "./refineGates";
import { parentMask, type RefineGroup, type RefineGroupPlane, type RefinedGroup, type RefineTreeResult } from "./refineTree";

/** The columns of one file, its parent population's events only, in file order. */
export interface RefineJobFile {
  /** Events of the parent population on this file. */
  n: number;
  /** By channel key: the values as displayed. */
  display: Record<string, Float32Array>;
  /** By gatingKey: the values a gate is evaluated on. */
  gating: Record<string, Float32Array | Float64Array>;
}

/** One population whose children are a scheme's samples, ready to refine. */
export interface RefineJobGroup {
  parentId: string;
  scheme: RefineScheme;
  planes: RefineGroupPlane[];
  /** The viewed file first, then the files pooled with it. */
  files: RefineJobFile[];
}

/** Everything a run reads besides the tree, the ticks and the settings. */
export interface RefineJobData {
  /** The viewed file's display transform of each channel the job carries: gates are converted as it converts them. */
  displaySpecs: Record<string, TransformSpec>;
  /** The viewed file's gating space, for a gate that names none. */
  gatingSpace: "raw" | "display";
  groups: RefineJobGroup[];
}

/** What one Start asks for. */
export interface RefineJobRun {
  tree: RefineTree;
  chosen: Record<string, string[]>;
  options: Omit<RefineOptions, "progress">;
}

/** The column a gate is evaluated on, on one channel: by its space and, in display space, its own transform. */
export function gatingKey(gate: Pick<Gate, "space" | "transforms">, channel: string, gatingSpace: "raw" | "display"): string {
  if ((gate.space ?? gatingSpace) === "raw") return `raw|${channel}`;
  const spec = gate.transforms?.[channel];
  return spec ? `pinned|${channel}|${JSON.stringify(spec)}` : `view|${channel}`;
}

/** The gates a group's refinement evaluates: every gate of its scheme's planes, used or not. */
function groupGates(tree: RefineTree, group: RefineGroup): Gate[] {
  const ids = new Set(group.scheme.planes.flatMap((p) => [...p.gateIds, ...p.unused]));
  return [...ids].map((id) => tree.gates[id]).filter((g): g is Gate => !!g);
}

const picked = (column: ArrayLike<number>, at: Uint32Array): Float32Array | Float64Array => {
  const out = column instanceof Float64Array ? new Float64Array(at.length) : new Float32Array(at.length);
  for (let j = 0; j < at.length; j++) out[j] = column[at[j]];
  return out;
};

/**
 * The job for `groups` on `sample` and the files pooled with it (`others`, each with the tree as
 * that file has it). Each group's events are its parent population's under the tree's gates as
 * they are, on each file. Null when a parent's events cannot be found on a file.
 */
export function prepareRefineJob(
  tree: RefineTree,
  sample: Sample,
  groups: readonly RefineGroup[],
  others: readonly { sample: Sample; tree: RefineTree }[] = [],
): { data: RefineJobData; transfer: ArrayBuffer[] } | null {
  const files = [{ sample, tree }, ...others];
  const transfer: ArrayBuffer[] = [];
  const displaySpecs: Record<string, TransformSpec> = {};
  const out: RefineJobGroup[] = [];
  for (const group of groups) {
    const channels = new Set<string>([...group.scheme.channels, ...group.scheme.planes.flatMap((p) => [p.x, p.y])]);
    const gates = groupGates(tree, group);
    for (const g of gates) { channels.add(g.x_channel); channels.add(g.y_channel); }
    const jobFiles: RefineJobFile[] = [];
    for (const file of files) {
      const mask = parentMask(file.tree, file.tree.gates, file.sample, group.parentId);
      if (!mask) return null;
      let n = 0;
      for (let i = 0; i < mask.length; i++) n += mask[i];
      const at = new Uint32Array(n);
      for (let i = 0, j = 0; i < mask.length; i++) if (mask[i]) at[j++] = i;
      const display: Record<string, Float32Array> = {};
      const gating: Record<string, Float32Array | Float64Array> = {};
      for (const channel of channels) {
        const idx = file.sample.index(channel);
        if (idx === undefined) continue;
        display[channel] = picked(file.sample.displayColumn(idx), at) as Float32Array;
        transfer.push(display[channel].buffer as ArrayBuffer);
        if (file === files[0]) displaySpecs[channel] = sample.transformSpec(channel);
      }
      // Every gate is evaluated on the pooled files as the viewed file's version of it, as pooledSample does.
      for (const g of gates) for (const channel of [g.x_channel, g.y_channel]) {
        const key = gatingKey(g, channel, sample.gatingSpace);
        if (gating[key]) continue;
        const column = file.sample.gatingDataFor(g).column(channel);
        if (!column) continue;
        gating[key] = picked(column, at);
        transfer.push(gating[key].buffer as ArrayBuffer);
      }
      jobFiles.push({ n, display, gating });
    }
    out.push({ parentId: group.parentId, scheme: group.scheme, planes: group.planes, files: jobFiles });
  }
  return { data: { displaySpecs, gatingSpace: sample.gatingSpace, groups: out }, transfer };
}

/** A sample over a group's columns, answering what the refinement asks of a file as Sample answers it. */
export function refineJobSample(data: RefineJobData, group: RefineJobGroup): RefineSample & { n: number } {
  const keys = [...new Set(group.files.flatMap((f) => Object.keys(f.display)))];
  const byKey = new Map(keys.map((k, i) => [k, i]));
  const segments = [0];
  for (const f of group.files) segments.push(segments[segments.length - 1] + f.n);
  const n = segments[segments.length - 1];
  const joined = new Map<string, Float32Array | Float64Array | undefined>();
  const join = (key: string, pick: (f: RefineJobFile) => Float32Array | Float64Array | undefined): Float32Array | Float64Array | undefined => {
    if (joined.has(key)) return joined.get(key);
    const parts = group.files.map(pick);
    let column: Float32Array | Float64Array | undefined;
    if (!parts.some((p) => !p)) {
      if (parts.length === 1) column = parts[0];
      else {
        column = parts.some((p) => p instanceof Float64Array) ? new Float64Array(n) : new Float32Array(n);
        parts.forEach((p, f) => column!.set(p!, segments[f]));
      }
    }
    joined.set(key, column);
    return column;
  };
  const forward = new Map<string, (v: number) => number>(), inverse = new Map<string, (v: number) => number>();
  const view = (channel: string) => {
    if (!forward.has(channel)) {
      const t = transformFromSpec(data.displaySpecs[channel] ?? { kind: "identity" });
      forward.set(channel, t.forward);
      inverse.set(channel, t.inverse);
    }
    return { forward: forward.get(channel)!, inverse: inverse.get(channel)! };
  };
  const space = (gate: Pick<Gate, "space">) => gate.space ?? data.gatingSpace;
  // As Sample.gateToRaw, rawToDisplay, displayToRaw and rawToGate.
  const gateToRaw = (gate: Pick<Gate, "space" | "transforms">, channel: string, v: number): number => {
    if (space(gate) === "raw" || isUnbounded(v)) return v;
    const spec = gate.transforms?.[channel];
    if (!spec) return view(channel).inverse(v);
    return transformFromSpec(spec).inverse(v);
  };
  const rawToGate = (gate: Pick<Gate, "space" | "transforms">, channel: string, v: number): number => {
    if (space(gate) === "raw") return v;
    const spec = gate.transforms?.[channel];
    if (!spec) return view(channel).forward(v);
    if (spec.kind === "flowjoChannels") return flowJoGridScale(spec).vertexCell(v);
    const f = transformFromSpec(spec).forward;
    const y = f(v);
    // As far down as flog goes, in log space: f(Number.MIN_VALUE) underflows to -Infinity (Sample.rawToGate).
    if (!Number.isFinite(y) && Number.isFinite(v) && spec.kind === "flog" && spec.standard) {
      return (Math.log10(Number.MIN_VALUE) - Math.log10(spec.T)) / spec.M + 1;
    }
    return y;
  };
  return {
    n,
    ...(group.files.length > 1 ? { segments } : {}),
    index: (channel) => byKey.get(channel),
    displayColumn: (idx) => {
      const key = keys[idx];
      const column = join(`display|${key}`, (f) => f.display[key]);
      if (!column) throw new Error(`Refine job: no display column for ${key}`);
      return column as Float32Array;
    },
    gatingDataFor: (gate) => ({
      n,
      column: (channel) => {
        const key = gatingKey(gate, channel, data.gatingSpace);
        const column = join(key, (f) => f.gating[key]);
        if (!column) throw new Error(`Refine job: no gating column ${key}`);
        return column;
      },
    }),
    gateToDisplay: (gate, channel, v) => (byKey.has(channel) ? view(channel).forward(drawnRaw(gateToRaw(gate, channel, v))) : drawnRaw(gateToRaw(gate, channel, v))),
    displayToGate: (gate, channel, v) => rawToGate(gate, channel, byKey.has(channel) ? view(channel).inverse(v) : v),
    gateSpace: (gate) => space(gate),
  } as RefineSample & { n: number };
}

/**
 * The run: the ticked gates under each group refined on the group's events, groups in tree order,
 * a gate named under two groups refined under the first, as refineTree runs them. A group is
 * refined on its parent's events under the tree's gates as they are (refineTree gates a group
 * below a gate it proposes under the proposal; the job's events are taken once, before the run).
 */
export function runRefineJob(data: RefineJobData, run: RefineJobRun, progress?: RefineOptions["progress"]): RefineTreeResult {
  const proposed: Record<string, Gate> = {};
  const out: RefinedGroup[] = [];
  const done = new Set<string>();
  for (const group of data.groups) {
    const ids = (run.chosen[group.parentId] ?? []).filter((id) => !done.has(id) && id in group.scheme.states && group.planes.some((p) => p.gateIds.includes(id)));
    if (!ids.length) continue;
    const sample = refineJobSample(data, group);
    const parent = new Uint8Array(sample.n).fill(1);
    const now: RefineTree = { ...run.tree, gates: { ...run.tree.gates, ...proposed } };
    const result = refineBarcodeGates(now, sample, parent, group.scheme, ids, { ...run.options, ...(progress ? { progress } : {}) });
    for (const row of result.gates) {
      done.add(row.gateId);
      if (row.status === "moved") proposed[row.gateId] = row.gate;
    }
    out.push({ parentId: group.parentId, parentEvents: result.parentEvents, assigned: result.assigned, gates: result.gates, planes: result.planes.filter((p) => p.image), ...(result.diagnostics ? { diagnostics: result.diagnostics } : {}) });
  }
  return { groups: out, proposed };
}
