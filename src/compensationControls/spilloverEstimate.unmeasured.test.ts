// I03 (first code review, 2026-12-10), fixed 2026-12-20; these were expected failures in the bug hunt (#1111). The flow spillover estimator checks the numbers of positive
// and negative events on the control's own channel, then drops non-finite values in each receiver
// independently (controlFile.ts sortedValues) without checking how many are left. With one finite
// receiver reading in each group, the median absolute deviation is 0, the coefficient is finite,
// its reported uncertainty comes only from the source channel, and no warning names the receiver.
// The coefficient must be unavailable, or the control report must name the receiver.
//
// Synthetic single-stain control D1: 250 positive and 250 negative events on channel A (CD4);
// receiver B (CD8) is NaN except one event in each group (positive 90, negative 10).

import { describe, expect, it } from "vitest";
import type { ControlFile } from "./controlFile";
import { estimateSpillover, type ControlSpec } from "./spilloverEstimate";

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

  it("a flow spillover coefficient from one finite receiver reading per group is not calculated, and a warning names the receiver [I03]", () => {
    const B = A.map(() => NaN);
    B[0] = 90; // one positive event
    B[250] = 10; // one negative event
    const { estimate, row } = rowFor(B);
    const coefficient = row.calculated?.[1] ?? null;
    const named = row.warnings.some((w) => "receiver" in w && w.receiver === "B");
    const unavailable = coefficient === null || !Number.isFinite(coefficient);
    expect(unavailable && named).toBe(true);
    expect(row.warnings).toContainEqual({ code: "receiver-not-measured", receiver: "B", positive: 1, negative: 1 });
    expect(estimate.matrix[0][1]).toBe(0);
    expect(
      unavailable || named,
      `coefficient ${coefficient}, uncertainty ${row.uncertainty?.[1]}, matrix ${JSON.stringify(estimate.matrix[0])}, warnings ${JSON.stringify(row.warnings)}`,
    ).toBe(true);
  });

  it("a flow spillover receiver with no finite reading leaves no NaN in the matrix, and a warning names the receiver [I03]", () => {
    const { estimate, row } = rowFor(A.map(() => NaN));
    const named = row.warnings.some((w) => "receiver" in w && w.receiver === "B");
    expect(named, `matrix row ${String(estimate.matrix[0])}, warnings ${JSON.stringify(row.warnings)}`).toBe(true);
    expect(estimate.matrix.flat().every(Number.isFinite)).toBe(true);
    expect(estimate.diagnostics).not.toBeNull();
  });
});
