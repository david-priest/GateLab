// expectedValues.test.ts — the cases GateLab and GateLabR share (sharedCases.ts), checked against
// GateLab's engine where master holds them, and written as JSON for the GateLabR session when
// GATELAB_EXPECTED_VALUES_OUT names a file:
//
//   GATELAB_EXPECTED_VALUES_OUT=<path>.json npx vitest run src/invariants/expectedValues.test.ts
//
// Part of the compensation and transform invariant harness (compensation.invariant.test.ts).

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CYTOF_CHANNELS, CYTOF_METALS, CYTOF_SPILLOVER, FLOW_CHANNELS, FLOW_DETECTORS, FLOW_SPILLOVER, R_UNIT, TOLERANCE, WORKSPACE_SPILLOVER,
  applyProfile, cytofFcsBytes, cytofProfile, flowFcsBytes, keyOf, linearColumns, openBytes, stateOf, worstRelative,
} from "./compTransformFixtures";
import { hostedDataset } from "./hostedPayloads";
import { hostedExprsInput, rHostUnitInput, sharedCases } from "./sharedCases";
import { loadHostedDataset } from "../host/hostedSample";

const cases = sharedCases();
const byName = Object.fromEntries(cases.map((c) => [c.name, c]));
const cols = (record: Record<string, number[]>, names: readonly string[]) => names.map((n) => record[n]);

describe("shared cases: expected values hold on GateLab master where the harness says they pass", () => {
  it("names are unique and every case says what master does", () => {
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
    for (const c of cases) expect(["pass", "fails"]).toContain(c.gatelabMaster);
  });

  it("flow-m1-compensated and flow-m1-original", () => {
    const s = openBytes(flowFcsBytes());
    expect(worstRelative(linearColumns(s, FLOW_DETECTORS), cols(byName["flow-m1-original"].expected.gatesOn!, FLOW_DETECTORS))).toBe(0);
    expect(stateOf(s)).toMatchObject(byName["flow-m1-original"].expected.state!);
    s.setCompensation(true);
    expect(worstRelative(linearColumns(s, FLOW_DETECTORS), cols(byName["flow-m1-compensated"].expected.gatesOn!, FLOW_DETECTORS))).toBeLessThanOrEqual(TOLERANCE);
    expect(stateOf(s)).toMatchObject(byName["flow-m1-compensated"].expected.state!);
  });

  it("cytof-n1-nnls", async () => {
    const s = openBytes(cytofFcsBytes());
    await applyProfile(await cytofProfile(), [s]);
    expect(worstRelative(linearColumns(s, CYTOF_METALS), cols(byName["cytof-n1-nnls"].expected.gatesOn!, CYTOF_METALS))).toBeLessThanOrEqual(TOLERANCE);
    expect(stateOf(s)).toMatchObject(byName["cytof-n1-nnls"].expected.state!);
  });

  it("r-host-unit-flow and hosted-exprs-cofactor-5", async () => {
    const unit = hostedDataset(rHostUnitInput());
    const [{ sample: u }] = await loadHostedDataset(unit.port, unit.dataset, undefined, "counts");
    u.setCompensation(true);
    expect(worstRelative(linearColumns(u, R_UNIT.channels), cols(byName["r-host-unit-flow"].expected.gatesOn!, R_UNIT.channels))).toBeLessThanOrEqual(TOLERANCE);
    const exprs = hostedDataset(hostedExprsInput());
    const [{ sample: e }] = await loadHostedDataset(exprs.port, exprs.dataset, undefined, "exprs");
    const display = CYTOF_METALS.map((m) => e.displayColumn(e.index(keyOf(e, m))!));
    expect(worstRelative(display, cols(byName["hosted-exprs-cofactor-5"].expected.gatesOn!, CYTOF_METALS))).toBeLessThanOrEqual(TOLERANCE);
  });

  it("writes compensation-expected-values.json when asked", () => {
    const out = process.env.GATELAB_EXPECTED_VALUES_OUT;
    if (!out) return;
    const json = {
      format: "gatelab-compensation-expected-values",
      version: 1,
      requirement: "David, 2026-12-15: compensation never gives non-compensated or double-compensated values; the same for transforms (arcsinh 5 of CyTOF data).",
      generatedBy: "GateLab-dev src/invariants/expectedValues.test.ts (branch arch/compensation-invariant), from sharedCases.ts",
      inputs: {
        flow: {
          note: "GateLabR tools/workspace-fixtures.ts flowEvents(101, 0) (mulberry32), 240 events, rounded to integers, written as float32 FCS 3.1.",
          channels: FLOW_CHANNELS, m1Matrix: { name: "M1 matrix", channels: FLOW_DETECTORS, rowsAreSources: true, matrix: FLOW_SPILLOVER },
          otherMatrix: { name: "M2 matrix (GateLab harness only)", channels: FLOW_DETECTORS, matrix: WORKSPACE_SPILLOVER },
        },
        cytof: {
          note: "GateLabR tools/workspace-fixtures.ts cytofEvents(11) (mulberry32), 240 events, to two decimals, written as float32.",
          channels: CYTOF_CHANNELS, n1Profile: { id: "profile-nnls-1", name: "N1 NNLS", method: "nnls", channels: CYTOF_METALS, matrix: CYTOF_SPILLOVER, cofactor: 5 },
        },
        rHostUnit: R_UNIT,
      },
      tolerance: "Values: |got - expected| <= 1e-6 * max(1, |expected|) unless a case says exact. Memberships compare by event index (0-based).",
      cases,
    };
    writeFileSync(out, `${JSON.stringify(json, null, 1)}\n`);
  });
});
