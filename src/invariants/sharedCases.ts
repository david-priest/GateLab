// sharedCases.ts — the cases GateLab and GateLabR test alike: their inputs (events, matrix or
// profile, assay names and contents, keywords), the values the engine should gate on, the state it
// should record, and the refusal expected where one is. The invariant tests build their inputs from
// here, and expectedValues.test.ts writes the same objects to compensation-expected-values.json for
// the GateLabR session, so both sides test the same cases. Case names follow GateLabR's where they
// match. Test support only.

import {
  CYTOF_CHANNELS, CYTOF_METALS, CYTOF_SPILLOVER, FLOW_CHANNELS, FLOW_DETECTORS, FLOW_SPILLOVER, R_UNIT,
  asinhColumn, compensateOnce, cytofCompensated, cytofStored, flowCompensated, flowStored, withDetectors, withMetals,
} from "./compTransformFixtures";
import type { HostedInput } from "./hostedPayloads";

export interface Refusal {
  /** Words the refusal or question must contain: the evidence it names. */
  mustName: string[];
  /** What it says, in substance. */
  says: string;
}

export interface SharedCase {
  name: string;
  /** Inventory or harness ids the case tests. */
  ids: string[];
  /** "pass" on GateLab master, or "fails" (an it.fails in the GateLab harness). */
  gatelabMaster: "pass" | "fails";
  description: string;
  input: {
    kind: "fcs" | "hosted";
    instrument: "flow" | "cytof";
    channels: readonly { name: string; desc?: string }[];
    /** Stored (or per-assay) values per channel, as float32. */
    stored?: Record<string, number[]>;
    assays?: { id: string; role: string; coordinateSpace: string; displayCofactor?: number; values: Record<string, number[]> }[];
    defaultAssayId?: string;
    keywords?: Record<string, string>;
    spillover?: { channels: string[]; matrix: number[][]; label: string };
    profile?: { id: string; name: string; method: "nnls" | "matrix-inverse"; channels: string[]; matrix: number[][] };
    cytofCofactor?: number;
    /** The step GateLab takes on the input. */
    action: string;
  };
  expected: {
    /** The values the engine gates on, per channel, float32 (linear unless stated). */
    gatesOn?: Record<string, number[]>;
    /** Their space: "linear" values, or "asinh(x/5)" display values. */
    space?: string;
    state?: Record<string, unknown>;
    refusal?: Refusal;
  };
  tolerance: string;
}

const TOL = "|got - expected| <= 1e-6 * max(1, |expected|) per value";
const arr = (v: ArrayLike<number>): number[] => Array.from(v);
const byName = (names: readonly string[], cols: readonly ArrayLike<number>[]): Record<string, number[]> =>
  Object.fromEntries(names.map((n, i) => [n, arr(cols[i])]));

const flowNames = FLOW_CHANNELS.map((c) => c.name);
const cytofNames = CYTOF_CHANNELS.map((c) => c.name);

// ── Hosted inputs (what GateLab receives from GateLabR) ──────────────────────────────────────

export function rHostUnitInput(): HostedInput {
  return {
    instrument: "flow",
    channels: R_UNIT.channels.map((c) => ({ id: c, pnn: c })),
    assays: [{ descriptor: { id: "counts", role: "counts", coordinateSpace: "linear" }, columns: [R_UNIT.counts.A, R_UNIT.counts.B] }],
    defaultAssayId: "counts",
    compensationMatrix: { kind: "flow-spillover", name: "unit", sourceChannels: [...R_UNIT.channels], receiverChannels: [...R_UNIT.channels], matrix: R_UNIT.matrix.map((r) => [...r]) },
  };
}
export const rHostUnitCompensated = (): Float32Array[] => compensateOnce([R_UNIT.counts.A, R_UNIT.counts.B], R_UNIT.matrix.map((r) => [...r]));

const flowHostedChannels = FLOW_CHANNELS.map((c) => ({ id: c.name, pnn: c.name, ...(c.desc ? { pns: c.desc } : {}) }));
const m1Descriptor = { kind: "flow-spillover" as const, name: "M1 matrix", sourceChannels: [...FLOW_DETECTORS], receiverChannels: [...FLOW_DETECTORS], matrix: FLOW_SPILLOVER };

/** D1 hosted with counts and compcounts (compensated with M1, role compensated), and M1 stored. */
export function hostedFlowCompcountsInput(): HostedInput {
  const stored = flowStored();
  return {
    instrument: "flow",
    channels: flowHostedChannels,
    assays: [
      { descriptor: { id: "counts", role: "counts", coordinateSpace: "linear" }, columns: stored },
      { descriptor: { id: "compcounts", role: "compensated", coordinateSpace: "linear" }, columns: withDetectors(stored, flowCompensated()) },
    ],
    defaultAssayId: "counts",
    compensationMatrix: m1Descriptor,
  };
}

const cytofHostedChannels = CYTOF_CHANNELS.map((c) => ({ id: c.name, pnn: c.name, ...(c.desc ? { pns: c.desc } : {}) }));
const n1Descriptor = { kind: "cytof-spillover" as const, name: "N1 NNLS", sourceChannels: [...CYTOF_METALS], receiverChannels: [...CYTOF_METALS], matrix: CYTOF_SPILLOVER };
export const CYTOF_HOSTED_IDS = cytofHostedChannels.map((c) => c.id);

/** C1 hosted whose counts CATALYST compensated in place (compCytof(overwrite = TRUE)), N1 stored. */
export function hostedCatalystInput(): HostedInput {
  const compensated = withMetals(cytofStored(), cytofCompensated());
  return {
    instrument: "cytof",
    channels: cytofHostedChannels,
    assays: [
      { descriptor: { id: "counts", role: "counts", coordinateSpace: "linear" }, columns: compensated },
      { descriptor: { id: "exprs", role: "transformed", coordinateSpace: "display", displayCofactor: 5, displayCofactorStated: true }, columns: compensated.map((c) => asinhColumn(c, 5)) },
    ],
    defaultAssayId: "exprs",
    compensationMatrix: n1Descriptor,
  };
}

/** C1 hosted after GateLabR's Apply: counts raw, gatelab_compensated, and exprs still asinh(counts / 5). */
export function hostedAfterApplyInput(): HostedInput {
  const stored = cytofStored();
  return {
    instrument: "cytof",
    channels: cytofHostedChannels,
    assays: [
      { descriptor: { id: "counts", role: "counts", coordinateSpace: "linear" }, columns: stored },
      { descriptor: { id: "gatelab_compensated", role: "compensated", coordinateSpace: "linear" }, columns: withMetals(stored, cytofCompensated()) },
      { descriptor: { id: "exprs", role: "transformed", coordinateSpace: "display", displayCofactor: 5, displayCofactorStated: true }, columns: stored.map((c) => asinhColumn(c, 5)) },
    ],
    defaultAssayId: "exprs",
    compensationMatrix: n1Descriptor,
  };
}

/** C1 hosted with exprs = asinh(counts / 5), the cofactor stated. */
export function hostedExprsInput(scale = 1): HostedInput {
  const stored = cytofStored();
  return {
    instrument: "cytof",
    channels: cytofHostedChannels,
    assays: [
      { descriptor: { id: "counts", role: "counts", coordinateSpace: "linear" }, columns: stored },
      { descriptor: { id: "exprs", role: "transformed", coordinateSpace: "display", displayCofactor: 5, displayCofactorStated: true }, columns: stored.map((c) => asinhColumn(c, 5).map((v) => v * scale)) },
    ],
    defaultAssayId: "exprs",
  };
}

/** C1 hosted with only a logcounts holding asinh(counts / 5), which GateLabR names a counts assay. */
export function hostedLogcountsInput(): HostedInput {
  const stored = cytofStored();
  return {
    instrument: "cytof",
    channels: cytofHostedChannels,
    assays: [{ descriptor: { id: "logcounts", role: "counts", coordinateSpace: "linear" }, columns: stored.map((c) => asinhColumn(c, 5)) }],
    defaultAssayId: "logcounts",
  };
}

const hostedValues = (input: HostedInput) => input.assays.map((a) => ({
  id: a.descriptor.id, role: a.descriptor.role, coordinateSpace: a.descriptor.coordinateSpace,
  ...(a.descriptor.displayCofactor !== undefined ? { displayCofactor: a.descriptor.displayCofactor } : {}),
  values: byName(input.channels.map((c) => c.pnn), a.columns),
}));

// ── The shared cases ─────────────────────────────────────────────────────────────────────────

export function sharedCases(): SharedCase[] {
  const flow = flowStored();
  const m1 = flowCompensated();
  const cytof = cytofStored();
  const nnls = cytofCompensated();
  const m1Spill = { channels: [...FLOW_DETECTORS], matrix: FLOW_SPILLOVER, label: "M1 matrix" };
  const n1Profile = { id: "profile-nnls-1", name: "N1 NNLS", method: "nnls" as const, channels: [...CYTOF_METALS], matrix: CYTOF_SPILLOVER };
  const cases: SharedCase[] = [
    {
      name: "flow-m1-compensated", ids: ["C1", "C4"], gatelabMaster: "pass",
      description: "GateLabR's D1 (seed 101, shift 0) carrying the M1 matrix as $SPILLOVER, compensation turned on.",
      input: { kind: "fcs", instrument: "flow", channels: FLOW_CHANNELS, stored: byName(flowNames, flow), spillover: m1Spill, action: "open the FCS, turn compensation on" },
      expected: { gatesOn: byName(FLOW_DETECTORS, m1), space: "linear", state: { activeLayer: "compensated", layer: "legacy-embedded-fcs", spilloverOrigin: "fcs" } },
      tolerance: TOL,
    },
    {
      name: "flow-m1-original", ids: ["C1"], gatelabMaster: "pass",
      description: "The same file on Original.",
      input: { kind: "fcs", instrument: "flow", channels: FLOW_CHANNELS, stored: byName(flowNames, flow), spillover: m1Spill, action: "open the FCS" },
      expected: { gatesOn: byName(FLOW_DETECTORS, flow.slice(2, 6)), space: "linear", state: { activeLayer: "original", layer: null, spilloverOrigin: "fcs" } },
      tolerance: "exact",
    },
    {
      name: "cytof-n1-nnls", ids: ["C25"], gatelabMaster: "pass",
      description: "GateLabR's C1 (seed 11) with the N1 NNLS profile applied at cofactor 5. The expected values are the exact NNLS solution (every active set tried).",
      input: { kind: "fcs", instrument: "cytof", channels: CYTOF_CHANNELS, stored: byName(cytofNames, cytof), profile: n1Profile, cytofCofactor: 5, action: "open the FCS, apply the profile" },
      expected: {
        gatesOn: byName(CYTOF_METALS, nnls), space: "linear; a gate recorded in arcsinh 5 reads asinh(value / 5)",
        state: { activeLayer: "compensated", layer: "profile", profileId: "profile-nnls-1", boundCofactor: 5 },
      },
      tolerance: TOL,
    },
    {
      name: "fcs-gatelab-assay-compensated", ids: ["C-D4", "CI-4"], gatelabMaster: "fails",
      description: "D1's values compensated once with M1 written as stored, with GATELAB_ASSAY=compensated (GateLab's Compensated export) and, for CI-4, M1 as $SPILLOVER again.",
      input: { kind: "fcs", instrument: "flow", channels: FLOW_CHANNELS, stored: byName(flowNames, withDetectors(flow, m1)), keywords: { GATELAB_ASSAY: "compensated" }, spillover: m1Spill, action: "open the FCS, turn compensation on or apply M1" },
      expected: {
        gatesOn: byName(FLOW_DETECTORS, m1), space: "linear", state: { compensationEnabled: false },
        refusal: { mustName: ["GATELAB_ASSAY"], says: "the file's values are already compensated; compensating them again is refused" },
      },
      tolerance: TOL,
    },
    {
      name: "fcs-gatelabr-compensated-values", ids: ["CI-2", "CI-3"], gatelabMaster: "fails",
      description: "D1's values compensated once with M1, written by gatelabWriteWorkspace() from a compensated assay, keyword GATELABR_COMPENSATED_VALUES, M1 also as $SPILLOVER.",
      input: {
        kind: "fcs", instrument: "flow", channels: FLOW_CHANNELS, stored: byName(flowNames, withDetectors(flow, m1)), spillover: m1Spill,
        keywords: { GATELABR_COMPENSATED_VALUES: "compensated: the assay `compcounts`, written as drawn, compensation off" },
        action: "open the FCS and turn compensation on (CI-2), or open a workspace saved with compensationOn over it (CI-3)",
      },
      expected: {
        gatesOn: byName(FLOW_DETECTORS, m1), space: "linear",
        refusal: { mustName: ["GATELABR_COMPENSATED_VALUES"], says: "the values are compensated; compensation turned on over them is refused" },
      },
      tolerance: TOL,
    },
  ];

  const unit = rHostUnitInput();
  const unitComp = rHostUnitCompensated();
  cases.push({
    name: "r-host-unit-flow", ids: ["C31"], gatelabMaster: "pass",
    description: "The R host unit matrix: a flow SCE with counts A and B and the matrix in metadata, compensated by GateLab as each sample's $SPILLOVER.",
    input: { kind: "hosted", instrument: "flow", channels: unit.channels.map((c) => ({ name: c.pnn })), assays: hostedValues(unit), defaultAssayId: "counts", spillover: { channels: [...R_UNIT.channels], matrix: R_UNIT.matrix.map((r) => [...r]), label: "unit" }, action: "draw counts, turn compensation on" },
    expected: { gatesOn: byName(R_UNIT.channels, unitComp), space: "linear", state: { compensationEnabled: true, hostedAssayId: "counts" } },
    tolerance: TOL,
  });

  const compcounts = hostedFlowCompcountsInput();
  cases.push({
    name: "hosted-flow-compcounts", ids: ["CI-5"], gatelabMaster: "fails",
    description: "A flow SCE with counts, compcounts (role compensated, M1 applied) and M1 in metadata; compcounts drawn.",
    input: { kind: "hosted", instrument: "flow", channels: FLOW_CHANNELS, assays: hostedValues(compcounts), defaultAssayId: "counts", spillover: m1Spill, action: "draw compcounts, turn compensation on" },
    expected: {
      gatesOn: byName(FLOW_DETECTORS, m1), space: "linear",
      refusal: { mustName: ["compcounts", "compensated"], says: "the drawn assay is compensated; the stored matrix is not applied to it" },
    },
    tolerance: TOL,
  });

  const catalyst = hostedCatalystInput();
  cases.push({
    name: "hosted-cytof-catalyst-in-place", ids: ["H-D4"], gatelabMaster: "fails",
    description: "A CyTOF SCE whose counts CATALYST compensated in place with N1 (compCytof(overwrite = TRUE)), N1 in metadata$spillover, counts role unstated.",
    input: { kind: "hosted", instrument: "cytof", channels: CYTOF_CHANNELS, assays: hostedValues(catalyst), defaultAssayId: "exprs", profile: n1Profile, action: "draw counts, take the offered N1 matrix and Apply" },
    expected: {
      gatesOn: byName(CYTOF_METALS, nnls), space: "linear",
      refusal: { mustName: ["counts", "spillover"], says: "the object stores a matrix and counts' role is not stated: ask whether counts is already compensated before applying it" },
    },
    tolerance: TOL,
  });

  const afterApply = hostedAfterApplyInput();
  cases.push({
    name: "hosted-exprs-beside-compensated", ids: ["H-D3"], gatelabMaster: "pass",
    description: "After GateLabR's Apply: counts, gatelab_compensated and exprs = asinh(counts / 5) (not compensated); the host's default assay is exprs.",
    input: { kind: "hosted", instrument: "cytof", channels: CYTOF_CHANNELS, assays: hostedValues(afterApply), defaultAssayId: "exprs", action: "open with no saved workspace" },
    expected: {
      state: { drawnAssayRole: "compensated" },
      refusal: { mustName: ["gatelab_compensated", "exprs"], says: "exprs is not compensated while gatelab_compensated is: open on it, or say so" },
    },
    tolerance: "n/a",
  });

  const exprs = hostedExprsInput();
  cases.push({
    name: "hosted-exprs-cofactor-5", ids: ["T22"], gatelabMaster: "pass",
    description: "exprs = asinh(counts / 5), the cofactor stated in metadata(sce)$cofactor and recorded as cytofCofactor 5; drawn as stored.",
    input: { kind: "hosted", instrument: "cytof", channels: CYTOF_CHANNELS, assays: hostedValues(exprs), defaultAssayId: "exprs", cytofCofactor: 5, action: "draw exprs" },
    expected: { gatesOn: byName(CYTOF_METALS, cytof.slice(2, 5).map((c) => asinhColumn(c, 5))), space: "asinh(x/5), as stored", state: { cofactor: 5, hostedAssayId: "exprs" } },
    tolerance: TOL,
  });
  cases.push({
    name: "hosted-display-above-30", ids: ["T22"], gatelabMaster: "pass",
    description: "A display assay whose values go above 30 (exprs x 10): no arcsinh gives them.",
    input: { kind: "hosted", instrument: "cytof", channels: CYTOF_CHANNELS, assays: hostedValues(hostedExprsInput(10)).filter((a) => a.id === "exprs"), defaultAssayId: "exprs", action: "draw exprs" },
    expected: { refusal: { mustName: ["exprs", "linear"], says: "in display space by its name but holds values an arcsinh assay cannot; declare its space" } },
    tolerance: "n/a",
  });
  const logcounts = hostedLogcountsInput();
  cases.push({
    name: "hosted-logcounts-asinh", ids: ["H-D5"], gatelabMaster: "pass",
    description: "Only a logcounts holding asinh(counts / 5), which GateLabR names a counts assay (linear).",
    input: { kind: "hosted", instrument: "cytof", channels: CYTOF_CHANNELS, assays: hostedValues(logcounts), defaultAssayId: "logcounts", action: "draw logcounts" },
    expected: { refusal: { mustName: ["logcounts"], says: "a linear assay whose values all lie below about 20 holds transformed values: refuse or ask, as the display-assay check does in the other direction" } },
    tolerance: "n/a",
  });
  cases.push({
    name: "hosted-cytof-cofactor-restore", ids: ["H-D1"], gatelabMaster: "pass",
    description: "A saved GateLab workspace on a CyTOF SCE recording cytofCofactor 10 for its sample; counts drawn.",
    input: { kind: "hosted", instrument: "cytof", channels: CYTOF_CHANNELS, assays: hostedValues(hostedExprsInput()).filter((a) => a.id === "counts"), defaultAssayId: "counts", cytofCofactor: 10, action: "restore the saved workspace" },
    expected: { state: { cofactor: 10 } },
    tolerance: "n/a",
  });
  return cases;
}
