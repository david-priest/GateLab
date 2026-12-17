// refineDiagnostics.ts — what a Refine gates run recorded (refineGates.ts with `trace`), as tables:
// each gate's scores after each stage, each parent's separation histogram, and each gate's and
// sample's state before and after (David, 2026-12-16). Read only: nothing here changes a gate.
// The tables are what the dialogs draw and what the CSV export writes.

import type { RefinedGate, TracePoint } from "./refineGates";
import type { RefinedGroup, RefineTreeResult } from "./refineTree";

/** Names for the ids in a result: gates and populations. */
export interface DiagnosticsNames {
  gate: (gateId: string) => string;
  population: (populationId: string) => string;
}

/** A gate's F1 and purity of its own events, as written and as proposed. */
export interface GateBeforeAfter {
  parentId: string;
  gateId: string;
  status: RefinedGate["status"];
  wanted: number;
  before: { events: number; own: number; f1: number; purity: number };
  after: { events: number; own: number; f1: number; purity: number };
}

const f1Of = (own: number, events: number, wanted: number) => (events + wanted > 0 ? (2 * own) / (events + wanted) : 0);
const purityOf = (own: number, events: number) => (events > 0 ? own / events : 0);

/** Each refined or kept gate of a group, before and after; gates the run did not score are left out. */
export function gateBeforeAfter(group: RefinedGroup): GateBeforeAfter[] {
  return group.gates
    .filter((row) => row.ownBefore !== undefined)
    .map((row) => ({
      parentId: group.parentId,
      gateId: row.gateId,
      status: row.status,
      wanted: row.wanted,
      before: { events: row.before, own: row.ownBefore!, f1: f1Of(row.ownBefore!, row.before, row.wanted), purity: purityOf(row.ownBefore!, row.before) },
      after: { events: row.after, own: row.own, f1: f1Of(row.own, row.after, row.wanted), purity: purityOf(row.own, row.after) },
    }));
}

/** Median, least, greatest, mean and coefficient of variation (standard deviation over the mean). */
export interface Spread { median: number; min: number; max: number; mean: number; cv: number }

export function spreadOf(values: readonly number[]): Spread | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.length > 1 ? values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1) : 0;
  return { median, min: sorted[0], max: sorted[sorted.length - 1], mean, cv: mean > 0 ? Math.sqrt(variance) / mean : 0 };
}

/** A group's samples' events before and after, and their spread across the samples. */
export function sampleBeforeAfter(group: RefinedGroup): { samples: { populationId: string; name: string; before: number; after: number }[]; before: Spread | null; after: Spread | null } {
  const samples = group.diagnostics?.samples ?? [];
  return { samples, before: spreadOf(samples.map((s) => s.before)), after: spreadOf(samples.map((s) => s.after)) };
}

/** The F1 a stage's search maximised did not fall from one point to the next of its stage (the pure F1 searches: the vertex moves). */
export function searchedNeverFalls(points: readonly TracePoint[], stage: TracePoint["stage"]): boolean {
  const searched = points.filter((p) => p.stage === stage && p.searched !== undefined).map((p) => p.searched!);
  return searched.every((v, k) => k === 0 || v >= searched[k - 1] - 1e-12);
}

const csvCell = (v: string | number | boolean): string => {
  const s = typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toPrecision(6)) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (header: string[], rows: (string | number | boolean)[][]): string => [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";

/** The score trace: one row per gate and stage, in the order the stages ran. */
export function traceCsv(result: RefineTreeResult, names: DiagnosticsNames): string {
  const rows: (string | number | boolean)[][] = [];
  for (const group of result.groups) for (const gate of group.gates) (gate.trace ?? []).forEach((p, step) => {
    rows.push([names.population(group.parentId), names.gate(gate.gateId), step, p.stage, p.taken, p.inside, p.own, p.f1, p.purity, p.capture, p.searched ?? ""]);
  });
  return csv(["parent", "gate", "step", "stage", "kept", "events", "own", "f1", "purity", "capture", "searched_f1"], rows);
}

/** The separation histograms: one row per parent and bin, with the threshold and the share below it. */
export function separationCsv(result: RefineTreeResult, names: DiagnosticsNames): string {
  const rows: (string | number | boolean)[][] = [];
  for (const group of result.groups) {
    const h = group.diagnostics?.separation;
    if (!h) continue;
    h.counts.forEach((count, k) => {
      rows.push([names.population(group.parentId), h.from + k * h.width, h.from + (k + 1) * h.width, count, h.threshold, h.below, h.events, h.events ? h.below / h.events : 0]);
    });
  }
  return csv(["parent", "bin_from", "bin_to", "events", "threshold", "below_threshold", "parent_events", "share_below"], rows);
}

/** Before and after, in one long table: each gate's F1 and purity, each sample's events, and the samples' spread. */
export function summaryCsv(result: RefineTreeResult, names: DiagnosticsNames): string {
  const rows: (string | number | boolean)[][] = [];
  for (const group of result.groups) {
    const parent = names.population(group.parentId);
    for (const g of gateBeforeAfter(group)) {
      const name = names.gate(g.gateId);
      rows.push([parent, "gate", name, "f1", g.before.f1, g.after.f1]);
      rows.push([parent, "gate", name, "purity", g.before.purity, g.after.purity]);
      rows.push([parent, "gate", name, "events", g.before.events, g.after.events]);
    }
    const s = sampleBeforeAfter(group);
    for (const sample of s.samples) rows.push([parent, "sample", sample.name, "events", sample.before, sample.after]);
    if (s.before && s.after) for (const k of ["median", "min", "max", "mean", "cv"] as const) rows.push([parent, "samples", "all", k, s.before[k], s.after[k]]);
  }
  return csv(["parent", "level", "name", "measure", "before", "after"], rows);
}
