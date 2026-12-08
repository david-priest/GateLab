// The view a saved workspace holds beside the engine's workspace: only well-formed parts are read.

import { describe, expect, it } from "vitest";
import { gatingPlotsFromSaved, readWorkspaceViewState, sizeByFromSaved } from "./workspaceViewState";

const view = (populationId: string | null, xKey: string, yKey: string) =>
  ({ populationId, selectedPopulationIds: [], xKey, yKey, histogram: false, selectedGateId: null, selectedGateIds: [] });

describe("readWorkspaceViewState", () => {
  it("reads every part of a well-formed view", () => {
    const viewState = {
      activeTab: "statistics",
      pooled: true,
      selectedSampleIds: ["a", "b"],
      colourBy: { by: "coldata", column: "condition", palette: "set2", markerPalette: "magma", markerPower: 2 },
      control: { sampleId: "a", opacity: 0.6 },
      sizeBy: { channel: "CD4", class: "2" },
      gatingPlots: { views: [view("root", "CD3", "CD4"), view("p1", "CD4", "CD3")], selected: 1, side: 400 },
    };
    expect(readWorkspaceViewState({ viewState })).toEqual(viewState);
    expect(readWorkspaceViewState({ viewState: { control: { sampleId: null, opacity: 1 }, sizeBy: { channel: null, class: "all" } } }))
      .toEqual({ control: { sampleId: null, opacity: 1 }, sizeBy: { channel: null, class: "all" } });
  });

  it("drops each malformed part and keeps the rest", () => {
    expect(readWorkspaceViewState({
      viewState: {
        activeTab: 3,
        pooled: "yes",
        selectedSampleIds: ["a", 1],
        colourBy: { by: "coldata" },
        control: { sampleId: 5, opacity: 0.6 },
        sizeBy: { channel: "CD4", class: "two" },
        gatingPlots: { views: [view("root", "CD3", "CD4"), { xKey: 1 }], selected: 0 },
      },
    })).toEqual({});
    expect(readWorkspaceViewState({ viewState: { control: { sampleId: "a", opacity: 0 }, sizeBy: { class: "all" } } })).toEqual({});
    expect(readWorkspaceViewState({ viewState: { colourBy: { by: "channel", channel: "CD4", palette: "nope", markerPower: 99 } } }))
      .toEqual({ colourBy: { by: "channel", channel: "CD4", palette: "default", markerPalette: "viridis", markerPower: 3 } });
    expect(readWorkspaceViewState({ viewState: { gatingPlots: { views: Array(5).fill(view("root", "a", "b")) } } })).toEqual({});
    expect(readWorkspaceViewState({ viewState: { gatingPlots: { views: [view(null, "a", "b")], selected: 7, side: -1 } } }).gatingPlots)
      .toEqual({ views: [view(null, "a", "b")], selected: 0, side: null });
    expect(readWorkspaceViewState({})).toEqual({});
    expect(readWorkspaceViewState(null)).toEqual({});
    expect(readWorkspaceViewState({ viewState: [] })).toEqual({});
  });
});

describe("gatingPlotsFromSaved", () => {
  it("numbers the plots afresh and puts what the workspace lacks back to the fallback", () => {
    const plots = gatingPlotsFromSaved(
      { views: [view("root", "CD3", "CD4"), view("gone", "CD9", "CD4")], selected: 1, side: null },
      { population: (id) => id === "root", channel: (key) => key !== "CD9", gate: () => false },
      view("root", "CD3", "CD4"),
    );
    expect(plots).toEqual({
      slots: [{ id: 1, instance: 1, view: view("root", "CD3", "CD4") }, { id: 2, instance: 2, view: view("root", "CD3", "CD4") }],
      selected: 1,
      nextId: 3,
    });
  });
});

describe("sizeByFromSaved", () => {
  const has = (key: string) => key !== "CD9";
  it("keeps the channel the file has, with a class the restored colouring has", () => {
    expect(sizeByFromSaved({ channel: "CD4", class: "3" }, has, 4)).toEqual({ channel: "CD4", class: "3" });
    expect(sizeByFromSaved({ channel: "CD4", class: "all" }, has, 4)).toEqual({ channel: "CD4", class: "all" });
  });
  it("sizes all cells when the colouring has no such class, and none when the file lacks the channel", () => {
    expect(sizeByFromSaved({ channel: "CD4", class: "4" }, has, 4)).toEqual({ channel: "CD4", class: "all" });
    expect(sizeByFromSaved({ channel: "CD4", class: "1" }, has, 0)).toEqual({ channel: "CD4", class: "all" });
    expect(sizeByFromSaved({ channel: "CD9", class: "1" }, has, 4)).toEqual({ channel: null, class: "all" });
    expect(sizeByFromSaved({ channel: null, class: "1" }, has, 4)).toEqual({ channel: null, class: "all" });
  });
});
