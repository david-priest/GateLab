// @vitest-environment jsdom
// Reopening the Division tab on a file with a saved profile must start from that profile, so
// an unchanged Apply stores the same dye channel, boundaries, division count and output column.
// Synthetic file D1 with two dyes, CFSE (the tab's first dye guess) and CTV.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DivisionTab, type DivisionProfile } from "./DivisionTab";
import type { Derived } from "../store";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { clearPersistedTabState } from "./tabState";

const plots = vi.hoisted(() => ({ render: vi.fn(), bus: { on: vi.fn(() => () => {}) } }));
vi.mock("../plots/loadPlots", () => ({ loadDivisionPlots: () => ({ api: { render: plots.render }, bus: plots.bus }) }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  // As a workspace open does: the tabs' remembered selections are dropped.
  clearPersistedTabState();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function flush() {
  for (let i = 0; i < 4; i++) await act(async () => { await vi.runAllTimersAsync(); });
}

/** CFSE and CTV, each with a bright and a dim population. */
function sampleOf(): Sample {
  const n = 1200;
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: n, instrument: "flow", keywords: {}, spillover: null,
    channels: [
      { index: 0, name: "CFSE-A", marker: "CFSE", bits: 32, range: 262144 },
      { index: 1, name: "CTV-A", marker: "CTV", bits: 32, range: 262144 },
    ],
    columns: [
      Float32Array.from({ length: n }, (_, i) => (i % 2 ? 200 + (i % 50) : 2000 + (i % 50))),
      Float32Array.from({ length: n }, (_, i) => (i % 3 ? 300 + (i % 40) : 5000 + (i % 40))),
    ],
  };
  return new Sample(fcs);
}

/** A channel's key (the tab stores keys, not detector names). */
const keyOf = (sample: Sample, name: string) => sample.channels.find((c) => c.pnn === name)!.key;
const savedOn = (sample: Sample, name: string, colName: string): DivisionProfile => ({
  channelKey: keyOf(sample, name), boundaries: [2, 3], n: 2, colName, coordinateBindingKey: sample.displayCoordinateBindingKey(keyOf(sample, name)),
});

/** Mount the tab for a file with a saved profile and click Apply without changing anything. */
async function reopenAndApply(sample: Sample, saved: DivisionProfile | null, sampleName = "D1.fcs"): Promise<DivisionProfile> {
  const onApply = vi.fn();
  act(() => root.render(
    <DivisionTab key={sampleName} sample={sample} sampleName={sampleName} derived={{ activeMask: null } as Derived} savedProfile={saved} profileStale={false} onApply={onApply} dataRevision={0} />,
  ));
  await flush();
  const apply = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Apply to"))!;
  expect(apply.disabled).toBe(false);
  act(() => apply.click());
  expect(onApply).toHaveBeenCalledTimes(1);
  return onApply.mock.calls[0][0] as DivisionProfile;
}

const columnInput = () => [...host.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.startsWith("Column"))!.querySelector("input")!;

describe("Reopening Division on a saved profile", () => {
  it("keeps a saved CTV profile (not the first dye guess) and its column", async () => {
    const sample = sampleOf();
    const saved = savedOn(sample, "CTV-A", "division_B");
    const got = await reopenAndApply(sample, saved);
    expect({ channelKey: got.channelKey, boundaries: got.boundaries, n: got.n, colName: got.colName }).toEqual({ channelKey: keyOf(sample, "CTV-A"), boundaries: [2, 3], n: 2, colName: "division_B" });
  });

  it("keeps a saved CFSE profile's column", async () => {
    const sample = sampleOf();
    const saved = savedOn(sample, "CFSE-A", "division_B");
    const got = await reopenAndApply(sample, saved);
    // Channel and boundaries survive here, since CFSE is the first guess; the column must too.
    expect({ channelKey: got.channelKey, boundaries: got.boundaries, n: got.n }).toEqual({ channelKey: keyOf(sample, "CFSE-A"), boundaries: [2, 3], n: 2 });
    expect(got.colName).toBe("division_B");
  });

  it("does not carry one file's column name onto another file's saved profile", async () => {
    // D1: the column is typed as division_A and applied.
    const d1 = sampleOf();
    act(() => root.render(
      <DivisionTab key="D1" sample={d1} sampleName="D1.fcs" derived={{ activeMask: null } as Derived} savedProfile={null} profileStale={false} onApply={vi.fn()} dataRevision={0} />,
    ));
    await flush();
    act(() => {
      const el = columnInput();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "division_A");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // D2 already has a CFSE profile writing division_B.
    const d2 = sampleOf();
    const got = await reopenAndApply(d2, savedOn(d2, "CFSE-A", "division_B"), "D2.fcs");
    expect(got.colName).toBe("division_B");
  });

  it("keeps the saved profile across repeated reopening", async () => {
    const sample = sampleOf();
    const saved = savedOn(sample, "CTV-A", "division_B");
    const first = await reopenAndApply(sample, saved);
    act(() => root.render(<div />));
    const second = await reopenAndApply(sample, first);
    expect(second).toEqual(first);
    expect({ channelKey: second.channelKey, boundaries: second.boundaries, colName: second.colName }).toEqual({ channelKey: keyOf(sample, "CTV-A"), boundaries: [2, 3], colName: "division_B" });
  });

  it("keeps a dye chosen after opening, with fresh boundaries, and the saved column", async () => {
    const sample = sampleOf();
    const onApply = vi.fn();
    act(() => root.render(
      <DivisionTab key="D1" sample={sample} sampleName="D1.fcs" derived={{ activeMask: null } as Derived} savedProfile={savedOn(sample, "CTV-A", "division_B")} profileStale={false} onApply={onApply} dataRevision={0} />,
    ));
    await flush();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Dye channel"]')!.click());
    const list = host.querySelector<HTMLSelectElement>(".gl-searchable-select-panel select")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(list, "0");
      list.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Apply to"))!.click());
    const got = onApply.mock.calls[0][0] as DivisionProfile;
    expect(got.channelKey).toBe(keyOf(sample, "CFSE-A"));
    expect(got.boundaries).not.toEqual([2, 3]);
    expect(got.colName).toBe("division_B");
  });

  it("gives a file with no profile the column last typed", async () => {
    const d1 = sampleOf();
    act(() => root.render(
      <DivisionTab key="D1" sample={d1} sampleName="D1.fcs" derived={{ activeMask: null } as Derived} savedProfile={null} profileStale={false} onApply={vi.fn()} dataRevision={0} />,
    ));
    await flush();
    act(() => {
      const el = columnInput();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "division_A");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const got = await reopenAndApply(sampleOf(), null, "D2.fcs");
    expect(got.colName).toBe("division_A");
  });
});
