// syntheticFiles.ts — in-memory synthetic files and a small tree for the missing-value tests.
// Channels CD4 (FITC-A), CD8 (PE-A) and SSC-A; files D1, D2; nothing here is a real experiment.

import { coreReducer, initialCoreState, type CoreState } from "../store";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";

const MARKERS: Record<string, string> = { "FITC-A": "CD4", "PE-A": "CD8" };

/** A flow file holding the given columns, named by $PnN; FITC-A reads as CD4 and PE-A as CD8. */
export function syntheticSample(columns: Record<string, readonly number[]>): Sample {
  const names = Object.keys(columns);
  const n = names.length ? columns[names[0]].length : 0;
  const channels = names.map((name, index) => ({ index, name, marker: MARKERS[name] ?? null, bits: 32, range: 262144 }));
  const fcs = {
    version: "FCS3.1",
    nEvents: n,
    instrument: "flow",
    keywords: {},
    spillover: null,
    channels,
    columns: names.map((name) => Float32Array.from(columns[name])),
  } as FcsFile;
  return new Sample(fcs);
}

/** The CD4 gate's raw x range: an event with CD4 in it is CD4_positive. */
export const CD4_RANGE: readonly [number, number] = [1000, 262144];
/** The SSC gate's raw x range under CD4_positive. */
export const SSC_RANGE: readonly [number, number] = [50, 262144];

/**
 * All Events → CD4_positive (rectangle on CD4 × SSC-A) and CD4_negative (its complement, made in
 * the same step), and SSC_high (rectangle on SSC-A × CD4) under CD4_positive.
 */
export function cd4Tree(): { state: CoreState; id: (name: string) => string } {
  let s = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 1 });
  s = coreReducer(s, {
    type: "addGate", gateType: "rectangle", xChannel: "CD4", yChannel: "SSC-A", space: "raw",
    vertices: [[CD4_RANGE[0], 0], [CD4_RANGE[1], 262144]], name: "CD4",
    createPop: { name: "CD4_positive", notName: "CD4_negative", parentId: s.root_population_id! },
  });
  const named = (state: CoreState, name: string) => Object.values(state.populations).find((p) => p.name === name)!.population_id;
  s = coreReducer(s, {
    type: "addGate", gateType: "rectangle", xChannel: "SSC-A", yChannel: "CD4", space: "raw",
    vertices: [[SSC_RANGE[0], 0], [SSC_RANGE[1], 262144]], name: "SSC high",
    createPop: { name: "SSC_high", parentId: named(s, "CD4_positive") },
  });
  const state = s as CoreState;
  return { state, id: (name: string) => (name === "All Events" ? state.root_population_id! : named(state, name)) };
}
