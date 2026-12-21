// @vitest-environment jsdom
//
// E15, fixed 2026-12-20 (expected failure in the bug hunt #1111): (first code review, 2026-12-10). A finite upper bound of exactly 1,000,000,000 that a user
// drew or typed is a bound, not "no bound". The FlowJo export's open-bound test (isOpenBound in
// flowjoExport.ts, and its twin in gates.ts) treats |v| === 1e9 as the legacy importer's sentinel
// for a bound a file left out, so the bound bypasses the half-open-to-closed conversion and is
// written as gating:max="1000000000": FlowJo's closed interval then admits the event at exactly
// 1e9, which GateLab's half-open rectangle leaves out.
//
// Synthetic flow file D1: Time 2, 1e9 and 1e9 + 1024 (all exact in float32), FSC-A 100.

import { describe, expect, it } from "vitest";
import { parseFcs } from "./fcs";
import { writeFcs } from "./fcsExport";
import { exportFlowJoWorkspace } from "./flowjoExport";
import { linkChildToParent, newGate, newGateRef, newPopulation, newRootPopulation, type Gate, type PopulationMap } from "./models";
import { applyGatingStrategy } from "./populations";
import { Sample } from "./sample";

const TIME = [2, 1e9, 1e9 + 1024];
const bytes = writeFcs([Float32Array.from(TIME), Float32Array.from([100, 100, 100])], [{ name: "Time", desc: "" }, { name: "FSC-A", desc: "" }]);
const read = () => new Sample(parseFcs(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer));

describe("E15 FlowJo export of a finite upper bound of one billion", () => {
  it("the FlowJo export writes a drawn upper bound of exactly 1e9 as a bound FlowJo's closed rule holds the same events at [E15]", () => {
    const sample = read();
    const [t, f] = [sample.channels[0].key, sample.channels[1].key];
    const gate = { ...newGate("Early", "rectangle", t, f, [[0, 0], [1e9, 1000]]), space: "raw" as const, bounds: "half-open" as const } as Gate;
    const root = newRootPopulation();
    let populations: PopulationMap = { [root.population_id]: root };
    const pop = newPopulation("CD4_positive", [newGateRef(gate.gate_id)], root.population_id);
    populations[pop.population_id] = pop;
    populations = linkChildToParent(populations, pop.population_id, root.population_id);
    const tree = { gates: { [gate.gate_id]: gate }, gate_order: [gate.gate_id], populations, root_population_id: root.population_id };

    // GateLab: the half-open rectangle holds Time 2 only.
    const { masks } = applyGatingStrategy(tree.gates, structuredClone(tree.populations), tree.root_population_id, sample.gateAssayData());
    expect(Array.from(masks[pop.population_id])).toEqual([1, 0, 0]);

    const { xml, warnings } = exportFlowJoWorkspace({ samples: [{ sample, fileName: "D1.fcs", ...tree }], now: new Date("2026-12-20T00:00:00Z"), producer: "GateLab test" });
    const dim = xml.match(/<gating:dimension([^>]*)>\s*<data-type:fcs-dimension data-type:name="Time"/);
    expect(dim, "no Time dimension written").not.toBeNull();
    const maxAttr = dim![1].match(/gating:max="([^"]+)"/);
    // FlowJo reads gating:max as a closed bound: the written max must lie below 1e9 and at or
    // above 2, so FlowJo holds Time 2 only, as GateLab does.
    const writtenMax = maxAttr ? Number(maxAttr[1]) : Infinity;
    const admitted = TIME.map((v) => (v <= writtenMax ? 1 : 0));
    expect(admitted, `written Time max ${maxAttr?.[1] ?? "(none)"}; warnings ${JSON.stringify(warnings)}`).toEqual([1, 0, 0]);
  });
});
