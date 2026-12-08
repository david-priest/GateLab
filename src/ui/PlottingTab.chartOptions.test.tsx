// @vitest-environment jsdom
// The Plotting tab's chart options: tests read from a file (a table with no groups waits for its
// two to be chosen, and the chart then says where its p values come from), the adjustment over the
// chart, a line chart's reference groups and summary mark, a change from a baseline group, the
// shape and block columns, and a stacked bar's event counts, each kept with the chart. Synthetic
// samples D1 and D2; nothing here is a real experiment.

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
import { clearPersistedTabState, readProportionsSettings, restorePlottingState, savedPlottingState } from "./tabState";
import { BASE_PROPORTIONS_SETTINGS, PROPORTIONS_SAMPLE_FACTOR } from "../engine/proportionsSettings";

const chooser = vi.hoisted(() => ({ files: [] as File[] }));
vi.mock("../engine/fsAccess", async (original) => ({
  ...(await original<typeof import("../engine/fsAccess")>()),
  supportsFileSystemAccess: () => false,
  pickFilesWithChooser: async () => chooser.files.map((file) => ({ handle: null, file, name: file.name, relativePath: file.name })),
}));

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

function fixture() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("Lymphocytes", [], rootPop.population_id);
  rootPop.children = [child.population_id];
  Object.assign(state, {
    populations: { [rootPop.population_id]: rootPop, [child.population_id]: child },
    root_population_id: rootPop.population_id,
    active_population_id: rootPop.population_id,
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
  const sample = (id: string) => ({ id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) });
  return { state: state as CoreState, samples: [sample("D1"), sample("D2")] };
}

function render(fx: ReturnType<typeof fixture>) {
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={fx.samples}
          activeSampleId="D1"
          state={fx.state}
          derived={recompute(fx.samples[0].sample, fx.state)}
          metadata={{ D1: { donor: "D1" }, D2: { donor: "D2" } }}
          metadataColumns={[{ name: "donor" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
}

const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
const select = (label: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const choose = (element: HTMLSelectElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("Tests read from a file, and p adjusted over the chart", () => {
  it("asks for the two groups of a table that names none, draws it in place of the chart's tests, and keeps it with the chart", async () => {
    render(fixture());
    // A boxplot with the rank test on.
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    const test = [...host.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.trim() === "Rank test between groups")!.querySelector("input")!;
    act(() => test.click());
    chooser.files = [new File(["cluster_id\tlogFC\tp_val\tp_adj\nLymphocytes\t1.1\t0.001\t0.003\n"], "da.tsv")];
    act(() => button("Import tests…")!.click());
    await flush();
    expect(host.querySelector(".gl-prop-import-tests-groups p")!.textContent).toBe("da.tsv names no groups. Which two groups does it compare?");
    const groups = [...select("First group").options].map((option) => option.value).filter(Boolean);
    expect(groups).toHaveLength(2);
    choose(select("First group"), groups[0]);
    choose(select("Second group"), groups[1]);
    act(() => button("Use these groups")!.click());
    expect(host.querySelector(".gl-prop-import-tests-groups")).toBeNull();
    expect(host.querySelector(".gl-prop-import-tests [role=status]")!.textContent).toBe("da.tsv: 1 rows read, the category from cluster_id and the p from p_adj.");
    expect(host.querySelector(".gl-prop-test-description")!.textContent).toBe("Comparisons read from da.tsv, each drawn with the adjusted p given there, in place of the chart's own tests.");
    expect(select("Adjust p").disabled).toBe(true);
    expect(select("Comparisons").disabled).toBe(true);
    const saved = readProportionsSettings(BASE_PROPORTIONS_SETTINGS);
    expect(saved.importedTests).toEqual({ file: "da.tsv", rows: [{ category: "Lymphocytes", group1: groups[0], group2: groups[1], p: 0.003 }] });
    // Kept with the chart over a save and reopening.
    const held = JSON.parse(JSON.stringify(savedPlottingState()));
    clearPersistedTabState();
    restorePlottingState(held);
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS).importedTests).toEqual(saved.importedTests);
    act(() => button("Remove imported tests")!.click());
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS).importedTests).toBeUndefined();
  });

  it("says why a table cannot be used", async () => {
    render(fixture());
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    chooser.files = [new File(["marker,logFC\nCD3,0.4\n"], "fc.csv")];
    act(() => button("Import tests…")!.click());
    await flush();
    expect(host.querySelector(".gl-prop-import-tests [role=status]")!.textContent).toContain("fc.csv has no column naming the category");
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS).importedTests).toBeUndefined();
  });

  it("keeps the adjustment over the chart with the chart, and its absence for each panel's own", () => {
    render(fixture());
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    choose(select("Adjust p"), "chart");
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS).pAdjust).toBe("chart");
    const held = JSON.parse(JSON.stringify(savedPlottingState()));
    clearPersistedTabState();
    restorePlottingState(held);
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS).pAdjust).toBe("chart");
    clearPersistedTabState();
    restorePlottingState({ ...held, "prop.pAdjust": "panel" });
    expect("pAdjust" in readProportionsSettings(BASE_PROPORTIONS_SETTINGS)).toBe(false);
  });

  it("keeps a line chart's reference groups and summary mark with the chart", () => {
    render(fixture());
    const types = [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')];
    expect(types).toHaveLength(6);
    act(() => types[4].click());
    const references = host.querySelector('[aria-label="Reference groups"]')!;
    expect(references.querySelector(".gl-hint")!.textContent).toContain("With the file as the unit");
    const boxes = [...references.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes).toHaveLength(2);
    act(() => boxes[0].click());
    expect(select("Summary").value).toBe("none");
    choose(select("Summary"), "median");
    const saved = readProportionsSettings(BASE_PROPORTIONS_SETTINGS);
    expect(saved.plotType).toBe("lines");
    expect(saved.referenceGroups).toHaveLength(1);
    expect(saved.summaryMark).toBe("median");
    expect(host.querySelector('select[aria-label="Error bar"]')).toBeNull();
  });

  it("keeps a change from a baseline group with the chart, and offers none on a stacked bar", () => {
    render(fixture());
    expect(host.querySelector('select[aria-label="Change from"]')).toBeNull();
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    // With the file as the replicate unit nothing pairs with a baseline: the choice is not offered until a unit such as a donor is chosen.
    expect(select("Change from").disabled).toBe(true);
    const unit = [...host.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Replicate unit"))!.querySelector("select")!;
    choose(unit, "donor");
    const baseline = select("Change from");
    expect(baseline.disabled).toBe(false);
    expect(baseline.value).toBe("");
    expect(host.querySelector('select[aria-label="Change as"]')).toBeNull();
    const group = baseline.options[1].value;
    choose(baseline, group);
    choose(select("Change as"), "log2ratio");
    const saved = readProportionsSettings(BASE_PROPORTIONS_SETTINGS);
    expect(saved.baselineGroup).toBe(group);
    expect(saved.changeKind).toBe("log2ratio");
    const held = JSON.parse(JSON.stringify(savedPlottingState()));
    clearPersistedTabState();
    restorePlottingState(held);
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS)).toMatchObject({ baselineGroup: group, changeKind: "log2ratio" });
    // The difference is the default, kept as the key's absence.
    choose(select("Change as"), "difference");
    expect("changeKind" in readProportionsSettings(BASE_PROPORTIONS_SETTINGS)).toBe(false);
    choose(select("Change from"), "");
    expect("baselineGroup" in readProportionsSettings(BASE_PROPORTIONS_SETTINGS)).toBe(false);
  });

  it("keeps the shape and block columns, and a stacked bar's event counts and floor, with the chart", () => {
    render(fixture());
    // The stacked bar draws no points to shape.
    expect(select("Shape by").disabled).toBe(true);
    act(() => [...host.querySelectorAll<HTMLLabelElement>("label.gl-check")].find((label) => label.textContent === "Event counts")!.querySelector("input")!.click());
    const floor = host.querySelector<HTMLInputElement>('input[aria-label="Floor"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(floor, "500");
      floor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => floor.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    choose(select("Blocks by"), "donor");
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    choose(select("Shape by"), "donor");
    const saved = readProportionsSettings(BASE_PROPORTIONS_SETTINGS);
    expect(saved).toMatchObject({ barCounts: true, countFloor: 500, groupBlockSel: "donor", shapeSel: "donor" });
    const held = JSON.parse(JSON.stringify(savedPlottingState()));
    clearPersistedTabState();
    restorePlottingState(held);
    expect(readProportionsSettings(BASE_PROPORTIONS_SETTINGS)).toMatchObject({ barCounts: true, countFloor: 500, groupBlockSel: "donor", shapeSel: "donor" });
    choose(select("Shape by"), "");
    expect("shapeSel" in readProportionsSettings(BASE_PROPORTIONS_SETTINGS)).toBe(false);
  });

  it("draws no change from a baseline kept with the chart once the replicate unit is the file again", () => {
    render(fixture());
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    const unit = [...host.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Replicate unit"))!.querySelector("select")!;
    choose(unit, "donor");
    choose(select("Change from"), select("Change from").options[1].value);
    expect(select("Change as")).not.toBeNull();
    choose(unit, PROPORTIONS_SAMPLE_FACTOR);
    expect(select("Change from").disabled).toBe(true);
    expect(select("Change from").value).toBe("");
    expect(host.querySelector('select[aria-label="Change as"]')).toBeNull();
    expect(host.querySelector(".gl-prop-change-empty")).toBeNull();
  });

  it("leaves a line chart's reference groups out of the tests in the chart's table, as the chart leaves them out", () => {
    const fx = fixture();
    // Donors B1 and B2 on days D0 and D7, and B3 as a control: a reference group.
    const days: Record<string, Record<string, string>> = {
      D1: { day: "D0", donor: "B1" }, D2: { day: "D0", donor: "B2" }, D3: { day: "D7", donor: "B1" }, D4: { day: "D7", donor: "B2" }, D5: { day: "ctrl", donor: "B3" },
    };
    // Each file's events differ, so the counts differ between the days.
    const events: Record<string, number> = { D1: 3, D2: 4, D3: 6, D4: 8, D5: 5 };
    const fcsOf = (n: number): FcsFile => ({
      ...fx.samples[0].sample.fcs,
      nEvents: n,
      columns: [Float32Array.from({ length: n }, (_, i) => 10 * (i + 1)), Float32Array.from({ length: n }, (_, i) => 10 * (n - i))],
    });
    const samples = Object.keys(days).map((id) => ({ ...fx.samples[0], id, name: `${id}.fcs`, sample: new Sample(fcsOf(events[id])) }));
    restorePlottingState({ "prop.valueKind": "proportion", "prop.plotType": "lines", "prop.proportionValue": "count", "prop.groupSel": "day", "prop.unitSel": "donor", "prop.test": true, "prop.comparisons": "overall", "prop.referenceGroups": ["ctrl"] });
    act(() =>
      root.render(
        <I18nProvider>
          <PlottingTab
            samples={samples}
            activeSampleId="D1"
            state={fx.state}
            derived={recompute(samples[0].sample, fx.state)}
            metadata={days}
            metadataColumns={[{ name: "day" }, { name: "donor" }]}
            divisionProfiles={{}}
            dataRevisionKey="r1"
          />
        </I18nProvider>,
      ),
    );
    const fold = host.querySelector<HTMLDetailsElement>("details.gl-plotting-data")!;
    act(() => {
      fold.open = true;
      fold.dispatchEvent(new Event("toggle"));
    });
    const blocks = [...host.querySelectorAll("table")];
    const testsBlock = blocks.find((table) => [...table.querySelectorAll("th")].some((th) => th.textContent === "Test"))!;
    expect(testsBlock).toBeTruthy();
    const tests = [...testsBlock.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent));
    // Two days tested, paired by donor; the control day takes no part.
    expect(tests.length).toBeGreaterThan(0);
    for (const row of tests) {
      expect(row).toContain("Wilcoxon signed-rank");
      expect(row).not.toContain("Kruskal–Wallis");
      expect(row).not.toContain("ctrl");
    }
  });
});
