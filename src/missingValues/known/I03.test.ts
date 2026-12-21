// I03 (first code review, 2026-12-10). The flow spillover estimator checks the numbers of positive
// and negative events on the control's own channel, then drops non-finite values in each receiver
// independently (controlFile.ts sortedValues) without checking how many are left. With one finite
// receiver reading in each group, the median absolute deviation is 0, the coefficient is finite,
// its reported uncertainty comes only from the source channel, and no warning names the receiver.
// The coefficient must be unavailable, or the control report must name the receiver.
//
// Synthetic single-stain control D1: 250 positive and 250 negative events on channel A (CD4);
// receiver B (CD8) is NaN except one event in each group (positive 90, negative 10).

import { describe, expect, it } from "vitest";
import type { ControlFile } from "../../compensationControls/controlFile";
import { estimateSpillover, type ControlSpec } from "../../compensationControls/spilloverEstimate";

function handFile(id: string, columns: Record<string, number[]>): ControlFile {
  const keys = Object.keys(columns);
  return {
    id,
    fileName: `${id}.fcs`,
    labels: [],
    eventCount: columns[keys[0]].length,
    channels: keys.map((key) => ({ key, pnn: key, marker: key === "A" ? "CD4" : "CD8", range: 262144 })),
    values: (key) => columns[key] ?? null,
  };
}

const A = [...Array.from({ length: 250 }, (_, k) => 1000 + (k % 10)), ...Array.from({ length: 250 }, (_, k) => 10 + (k % 10))];
const SPEC: ControlSpec = { channel: "A", positive: { fileId: "D1", lower: 500 }, negative: { fileId: "D1", upper: 500 } };

function rowFor(B: number[]) {
  const estimate = estimateSpillover([handFile("D1", { A, B })], ["A", "B"], [SPEC]);
  return { estimate, row: estimate.rows[0] };
}

describe("I03 a flow spillover coefficient from one finite receiver reading per group", () => {
  it("control: a receiver measured in every event gives a coefficient with a non-zero uncertainty and no warning", () => {
    const B = [...Array.from({ length: 250 }, (_, k) => 85 + (k % 10)), ...Array.from({ length: 250 }, (_, k) => 5 + (k % 10))];
    const { row } = rowFor(B);
    expect(row.calculated![1]).toBeCloseTo(80 / 990, 3);
    expect(row.uncertainty![1]).toBeGreaterThan(0);
    expect(row.warnings).toEqual([]);
  });

});
