// @vitest-environment jsdom
// The Plotting tab's note on tests read from a file, in a chart faceted by day (review finding
// U12): a row whose two groups are both observed on more than one day is drawn on none, the count
// says so, and the row is named with why it is not drawn. Synthetic samples D1 to D4 in control
// and treated on day1 and day2; nothing here is a real experiment.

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
import { clearPersistedTabState } from "./tabState";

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

function render() {
  const state = initialCoreState();
  const rootPop = newRootPopulation();
  const child = newPopulation("CD4", [], rootPop.population_id);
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
  const samples = ["D1", "D2", "D3", "D4"].map((id) => ({ id, name: `${id}.fcs`, hierarchyId: DEFAULT_HIERARCHY_ID, sample: new Sample(fcs) }));
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab
          samples={samples}
          activeSampleId="D1"
          state={state as CoreState}
          derived={recompute(samples[0].sample, state as CoreState)}
          metadata={{ D1: { condition: "control", day: "day1" }, D2: { condition: "treated", day: "day1" }, D3: { condition: "control", day: "day2" }, D4: { condition: "treated", day: "day2" } }}
          metadataColumns={[{ name: "condition" }, { name: "day" }]}
          divisionProfiles={{}}
          dataRevisionKey="r1"
        />
      </I18nProvider>,
    ),
  );
}

const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
const labelled = (text: string) => [...host.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.trim().startsWith(text))!.querySelector("select")!;
const choose = (element: HTMLSelectElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("Tests read from a file in a faceted chart", () => {
  it("names a row whose groups are both observed on more than one day, and draws it on neither", async () => {
    render();
    choose(labelled("Group"), "condition");
    choose(labelled("Facet"), "day");
    // A boxplot with the rank test on.
    act(() => [...host.querySelectorAll<HTMLInputElement>('input[name="prop-type"]')][1].click());
    const test = [...host.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.trim() === "Rank test between groups")!.querySelector("input")!;
    act(() => test.click());
    chooser.files = [new File(["category,group1,group2,p.adj\nCD4,control,treated,0.012\n"], "tests.csv")];
    act(() => button("Import tests…")!.click());
    await flush();
    const notes = [...host.querySelectorAll(".gl-prop-import-tests .gl-hint")].map((note) => note.textContent);
    expect(notes).toContain("0 of the 1 imported comparisons are drawn in this chart; the others name a category or a group it does not have, two groups not both observed in any one panel, or an adjusted p of 0.05 or more where Brackets shows adjusted p < 0.05.");
    expect([...host.querySelectorAll('[aria-label="Imported comparisons not drawn"] li')].map((item) => item.textContent)).toEqual([
      "CD4, control against treated: not drawn, because more than one facet holds both of its groups.",
    ]);
    expect(host.querySelectorAll(".gl-prop-bracket")).toHaveLength(0);
  });
});
