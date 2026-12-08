// @vitest-environment jsdom
// A Plotting chart made on a tree that is no longer current. A workspace may hold several trees,
// one current, and every file is gated with it; a chart keeps the tree it was made on. Once
// another tree is made current, the chart draws nothing and says which tree it is from; once its
// tree is deleted, it says that, and does not fall back to the current tree's populations.
// Synthetic files D1 and D2; nothing here is a real experiment.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileHierarchyId } from "../engine/hierarchies";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { coreReducer, currentHierarchyId, duplicateHierarchyFamily, initialCoreState, recompute, type CoreState } from "../store";
import { I18nProvider } from "./i18n";
import { PlottingTab } from "./PlottingTab";
import { clearPersistedTabState } from "./tabState";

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
  version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {}, spillover: null,
  channels: [
    { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
    { index: 1, name: "SSC-A", marker: null, bits: 32, range: 262144 },
  ],
  columns: [Float32Array.from([10, 20, 30]), Float32Array.from([30, 20, 10])],
};
const files = [{ id: "D1", name: "D1.fcs", sample: new Sample(fcs) }, { id: "D2", name: "D2.fcs", sample: new Sample(fcs) }];

/** Tree "Main" with CD4; a duplicate "Sort" beside it. */
function twoTrees() {
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: 3 });
  state = coreReducer(state, { type: "addGate", gateType: "rectangle", name: "CD4", xChannel: "FSC-A", yChannel: "SSC-A",
    vertices: [[0, 0], [25, 100]], createPop: { name: "CD4", parentId: state.root_population_id! } });
  const main = currentHierarchyId(state);
  const copy = duplicateHierarchyFamily(state, main, "Sort")!;
  state = coreReducer(state, { type: "addHierarchyFamily", template: copy.template, copies: copy.copies });
  return { state, main, sort: copy.template.id };
}

function mount(state: CoreState) {
  const samples = files.map((file) => ({ ...file, hierarchyId: fileHierarchyId(state.file_hierarchies[file.id], state.hierarchies) }));
  act(() =>
    root.render(
      <I18nProvider>
        <PlottingTab samples={samples} activeSampleId="D1" state={state} derived={recompute(files[0].sample, state)}
          metadata={{}} metadataColumns={[]} divisionProfiles={{}} dataRevisionKey="r1" />
      </I18nProvider>,
    ),
  );
}
const note = () => host.querySelector(".gl-plotting-tree-elsewhere")?.textContent ?? null;
const warnings = () => [...host.querySelectorAll(".gl-plotting-warning")].map((p) => p.textContent);

describe("a Plotting chart made on a tree that is no longer current", () => {
  it("draws on its tree while that tree is current", () => {
    const { state } = twoTrees();
    mount(state);
    expect(note()).toBeNull();
    expect(warnings()).toEqual([]);
  });

  it("names its tree, and counts no file, once another tree is current", () => {
    const { state, sort } = twoTrees();
    mount(state);
    const moved = coreReducer(state, { type: "makeCurrentHierarchy", id: sort });
    mount(moved);
    expect(note()).toBe(`This chart was made on the tree "${state.hierarchies[0].name}", which is not the current tree, so nothing is drawn. Making "${state.hierarchies[0].name}" current draws it again; a new chart uses the current tree.`);
    expect(warnings()).toHaveLength(1);
  });

  it("says its tree was deleted, rather than drawing the current tree's populations", () => {
    const { state, main, sort } = twoTrees();
    mount(state);
    const deleted = coreReducer(coreReducer(state, { type: "makeCurrentHierarchy", id: sort }), { type: "deleteHierarchyFamily", id: main });
    mount(deleted);
    expect(note()).toBe("This chart was made on a tree that has since been deleted; its populations are gone, so nothing is drawn. A new chart uses the current tree.");
    expect(warnings()).toHaveLength(1);
  });
});
