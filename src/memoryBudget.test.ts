// The memory estimate GateLab gives before a load or a compensation, and how it tells an
// allocation the browser refused. Expected values are events x channels x 4 bytes x copies, worked
// out by hand. Synthetic sizes.

import { describe, expect, it } from "vitest";
import {
  allocationFailureMessage,
  compensationBytes,
  formatGigabytes,
  isAllocationFailure,
  loadBytes,
  MEMORY_BUDGET_BYTES,
  memoryWarning,
  residentBytes,
} from "./memoryBudget";

const GiB = 1024 ** 3;

describe("the memory estimate", () => {
  it("is 8 GiB, half of the 15.75 GiB a Chrome tab can hold in ArrayBuffers", () => {
    expect(MEMORY_BUDGET_BYTES).toBe(8 * GiB);
    expect(MEMORY_BUDGET_BYTES).toBeLessThan(15.75 * GiB / 1.9);
  });

  it("counts an open file's values and their display copy, a compensated layer and its display copy, and kept bytes", () => {
    // 3,000,000 events x 40 channels: 480,000,000 bytes of values, 960,000,000 with the display copy.
    expect(residentBytes([{ events: 3_000_000, channels: 40 }])).toBe(960_000_000);
    // 20 compensated channels add 3,000,000 x 4 x 2 x 20 = 480,000,000; kept FCS bytes 480,002,428.
    expect(residentBytes([{ events: 3_000_000, channels: 40, compensatedChannels: 20, keptBytes: 480_002_428 }]))
      .toBe(960_000_000 + 480_000_000 + 480_002_428);
    expect(residentBytes([])).toBe(0);
  });

  it("adds, while a file is read, its bytes that are not kept, for the largest file only", () => {
    const files = [
      { events: 1_000_000, channels: 10, fileBytes: 40_000_500 },
      { events: 2_000_000, channels: 10, fileBytes: 80_000_500 },
    ];
    // Resident 2 x 4 x (10,000,000 + 20,000,000) = 240,000,000; the larger read 80,000,500.
    expect(loadBytes(files)).toBe(240_000_000 + 80_000_500);
    // Bytes kept whole are counted once, as kept.
    expect(loadBytes(files.map((f) => ({ ...f, keptBytes: f.fileBytes })))).toBe(240_000_000 + 120_001_000);
  });

  it("counts compensation as each compensated channel's values and display copy", () => {
    // 2 files of 1,500,000 events, 30 channels compensated: 3,000,000 x 4 x 2 x 30 = 720,000,000.
    expect(compensationBytes([
      { events: 1_500_000, channels: 0, compensatedChannels: 30 },
      { events: 1_500_000, channels: 0, compensatedChannels: 30 },
    ])).toBe(720_000_000);
  });

  it("warns only above the budget, saying what is needed, what is open and what to do", () => {
    expect(memoryWarning("Loading D1.fcs", 4 * GiB, 4 * GiB, "Load fewer files.")).toBeNull();
    const warning = memoryWarning("Loading D1.fcs", 6 * GiB, 3 * GiB, "Load fewer files.")!;
    expect(warning).toContain(`Loading D1.fcs needs about ${formatGigabytes(6 * GiB)} of memory for event values`);
    expect(warning).toContain(`beside the ${formatGigabytes(3 * GiB)} the open files hold`);
    expect(warning).toContain("more than the 8.6 GB GateLab keeps one browser tab within");
    expect(warning).toMatch(/Load fewer files\.$/);
    // 30,000,000 events x 40 channels, nothing open: 9.6 GB, over the budget.
    expect(memoryWarning("Loading D2.fcs", loadBytes([{ events: 30_000_000, channels: 40 }]), 0, "Load fewer files."))
      .toContain("needs about 14.4 GB");
    expect(formatGigabytes(983_287_844)).toBe("1.0 GB");
  });

  it("tells the browser refusing memory from any other error", () => {
    expect(isAllocationFailure(new RangeError("Array buffer allocation failed"))).toBe(true);
    expect(isAllocationFailure(new RangeError("Invalid typed array length: 4294967296"))).toBe(true);
    expect(isAllocationFailure(new Error("RangeError: Array buffer allocation failed"))).toBe(true);
    expect(isAllocationFailure(new RangeError("Maximum call stack size exceeded"))).toBe(false);
    expect(isAllocationFailure(new Error("The FCS DATA segment is incomplete"))).toBe(false);
    expect(allocationFailureMessage("D2.fcs", "It was not loaded.", "Load fewer files."))
      .toBe("The browser could not give GateLab the memory for D2.fcs. It was not loaded. Load fewer files.");
  });
});
