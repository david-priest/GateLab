// @vitest-environment jsdom
// Every chart option kept with the workspace marks it changed when it is changed (onConfigChange,
// which marks the workspace unsaved and records an undo step): Adjust p, Change from, Change as,
// Summary, reference groups, Shape by, Blocks by, a stacked bar's Event counts and floor, and the
// removal of imported tests, as Comparisons always did. Opening the tab does not. Synthetic files
// D1 to D4, donors A and B, control and treated; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HIERARCHY_ID } from "../engine/hierarchies";
import { newPopulation, newRootPopulation } from "../engine/models";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { initialCoreState, recompute, type CoreState } from "../store";
import { I18nProvider } from "./i18n";
import { PlottingTab } from "./PlottingTab";
import { clearPersistedTabState, savedPlottingState, writeProportionsSettings } from "./tabState";
import type { ProportionsSettings } from "../engine/proportionsSettings";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearPersistedTabState();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const fcs: FcsFile = {
  version: "FCS3.1",
  nEvents: 3,
  instrument: "flow",
  keywords: {},
  spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10, 20, 30]), Float32Array.from([30, 20, 10])],
};

function render(settings: Partial<ProportionsSettings>) {
  const onConfigChange = vi.fn();
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("CD4_positive", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
  });
  const metadata = {
    D1: { condition: "control", donor: "A" },
    D2: { condition: "treated", donor: "A" },
    D3: { condition: "control", donor: "B" },
    D4: { condition: "treated", donor: "B" },
  };
  const samples = Object.keys(metadata).map((id) => ({ id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) }));
  writeProportionsSettings({ files: Object.keys(metadata), groupSel: "condition", unitSel: "donor", facetSel: "", ...settings } as ProportionsSettings);
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={samples}
          activeSampleId="D1"
          state={state as CoreState}
          derived={recompute(samples[0].sample, state as CoreState)}
          metadata={metadata}
          metadataColumns={[{ name: "condition" }, { name: "donor" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
          onConfigChange={onConfigChange}
        />
      </I18nProvider>,
    ),
  );
  return onConfigChange;
}

const select = (label: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const choose = (element: HTMLSelectElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
const checkbox = (text: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.trim() === text)!.querySelector("input")!;

describe("Chart options kept with the workspace mark it changed", () => {
  it("opening the tab does not; Comparisons does", () => {
    const changed = render({ plotType: "box", valueKind: "proportion", test: true });
    expect(changed).not.toHaveBeenCalled();
    choose(select("Comparisons"), "pairwise");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("Adjust p", () => {
    const changed = render({ plotType: "box", valueKind: "proportion", test: true });
    choose(select("Adjust p"), "chart");
    expect(savedPlottingState()["prop.pAdjust"]).toBe("chart");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("Change from, then Change as", () => {
    const changed = render({ plotType: "box", valueKind: "proportion", test: true });
    choose(select("Change from"), "control");
    expect(savedPlottingState()["prop.baselineGroup"]).toBe("control");
    expect(changed).toHaveBeenCalledTimes(1);
    choose(select("Change as"), "log2ratio");
    expect(savedPlottingState()["prop.changeKind"]).toBe("log2ratio");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("a line chart's Summary and reference groups", () => {
    const changed = render({ plotType: "lines", valueKind: "proportion" });
    choose(select("Summary"), "median");
    expect(changed).toHaveBeenCalledTimes(1);
    const reference = host.querySelector('[aria-label="Reference groups"]')!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => reference.click());
    expect((savedPlottingState()["prop.referenceGroups"] as string[]).length).toBe(1);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("Shape by and Blocks by", () => {
    const changed = render({ plotType: "box", valueKind: "proportion" });
    choose(select("Shape by"), "donor");
    expect(changed).toHaveBeenCalledTimes(1);
    choose(select("Blocks by"), "donor");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("a stacked bar's Event counts and floor", () => {
    const changed = render({ plotType: "stacked", valueKind: "proportion" });
    act(() => checkbox("Event counts").click());
    expect(savedPlottingState()["prop.barCounts"]).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    const floor = host.querySelector<HTMLInputElement>('input[aria-label="Floor"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(floor, "500");
      floor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => floor.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(savedPlottingState()["prop.countFloor"]).toBe(500);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("removing imported tests", () => {
    const changed = render({
      plotType: "box",
      valueKind: "proportion",
      test: true,
      importedTests: { file: "tests.csv", rows: [{ category: "CD4_positive", group1: "control", group2: "treated", p: 0.01 }] },
    });
    expect(changed).not.toHaveBeenCalled();
    act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove imported tests")!.click());
    expect(savedPlottingState()["prop.importedTests"] ?? null).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
