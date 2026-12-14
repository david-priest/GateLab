// @vitest-environment jsdom
//
// The compensation Apply pool starts with every available worker, min(8, hardwareConcurrency - 1)
// and at least 1, instead of 4 (David, 2026-12-14). A worker count the user chose is kept.

import { afterEach, describe, expect, it, vi } from "vitest";
import { initialCompensationWorkerCount } from "./App";
import { availableCompensationWorkerCount } from "./engine/compensationManager";

const KEY = "gatelab.compensation.applyWorkers";

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.localStorage.removeItem(KEY);
});

function startingWorkers(hardwareConcurrency: number): number {
  vi.stubGlobal("navigator", { hardwareConcurrency });
  return initialCompensationWorkerCount(availableCompensationWorkerCount());
}

describe("the compensation Apply worker pool a session starts with", () => {
  it("is one fewer than the logical processors, at most 8 and at least 1", () => {
    expect(startingWorkers(16)).toBe(8);
    expect(startingWorkers(12)).toBe(8);
    expect(startingWorkers(9)).toBe(8);
    expect(startingWorkers(8)).toBe(7);
    expect(startingWorkers(6)).toBe(5);
    expect(startingWorkers(4)).toBe(3);
    expect(startingWorkers(2)).toBe(1);
    expect(startingWorkers(1)).toBe(1);
  });

  it("keeps a worker count the user chose, within what the machine has", () => {
    globalThis.localStorage.setItem(KEY, "2");
    expect(startingWorkers(16)).toBe(2);
    globalThis.localStorage.setItem(KEY, "4");
    expect(startingWorkers(16)).toBe(4);
    globalThis.localStorage.setItem(KEY, "6");
    expect(startingWorkers(4)).toBe(3);
  });

  it("ignores a stored value that is not a worker count", () => {
    for (const stored of ["0", "-3", "2.5", "many", ""]) {
      globalThis.localStorage.setItem(KEY, stored);
      expect(startingWorkers(16)).toBe(8);
    }
  });

  it("falls back to every available worker when browser storage cannot be read", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage blocked");
      },
      removeItem: () => undefined,
    });
    expect(startingWorkers(16)).toBe(8);
    expect(startingWorkers(4)).toBe(3);
  });
});
