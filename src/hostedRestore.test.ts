// The saved sample ids of a workspace reopened on an SCE, paired with the object's samples as the
// hosted restore pairs them. Synthetic samples D1, D2 and D3.

import { describe, expect, it } from "vitest";
import { hostedLabelOverrides, hostedMetadataWithSaved, remapSampleIds, savedSampleIdMap } from "./hostedRestore";

const dataset = (id: string) => ({ id, samples: [{ id: "s0", label: "D1" }, { id: "s1", label: "D2" }, { id: "s2", label: "D3" }] });

describe("savedSampleIdMap", () => {
  it("pairs by the new id, then by label, and by place only for a saved sample without an id", () => {
    const saved = {
      samples: [
        { sampleId: "sce-old:s1", fileName: "D2" },
        { sampleId: "sce-new:s0", fileName: "renamed" },
        { fileName: "D3-old" },
      ],
    };
    // s0 by its new id (unchanged, so absent); s1 by label D2; s2 by place, which has no id to map.
    expect([...savedSampleIdMap(saved, dataset("sce-new"))]).toEqual([["sce-old:s1", "sce-new:s1"]]);
  });

  it("maps nothing for an object reopened under its own name, or for a workspace without samples", () => {
    const saved = { samples: [{ sampleId: "sce:s0", fileName: "D1" }, { sampleId: "sce:s1", fileName: "D2" }] };
    expect(savedSampleIdMap(saved, dataset("sce")).size).toBe(0);
    expect(savedSampleIdMap({}, dataset("sce")).size).toBe(0);
    expect(savedSampleIdMap(null, dataset("sce")).size).toBe(0);
  });

  it("leaves a saved sample that pairs with nothing out", () => {
    const saved = { samples: [{ sampleId: "sce-old:gone", fileName: "D9" }, { sampleId: "sce-old:s0", fileName: "D1" }] };
    expect([...savedSampleIdMap(saved, dataset("sce-new"))]).toEqual([["sce-old:s0", "sce-new:s0"]]);
  });
});

describe("savedSampleIdMap, unchanged by its move onto src/identity", () => {
  it("gives two samples of one label the first saved sample of that label, and the second saved id no new id", () => {
    const saved = { samples: [{ sampleId: "sce-old:s0", fileName: "D1" }, { sampleId: "sce-old:s1", fileName: "D1" }] };
    const twoOfOneLabel = { id: "sce-new", samples: [{ id: "s0", label: "D1" }, { id: "s1", label: "D1" }] };
    expect([...savedSampleIdMap(saved, twoOfOneLabel)]).toEqual([["sce-old:s0", "sce-new:s0"]]);
  });

  it("compares a label with a saved name exactly: no case or Unicode form is ignored", () => {
    const nfc = "Caf\u00e9";
    const saved = { samples: [{ sampleId: "sce-old:a", fileName: "D1" }, { sampleId: "sce-old:b", fileName: nfc.normalize("NFD") }] };
    const reopened = { id: "sce-new", samples: [{ id: "s0", label: "d1" }, { id: "s1", label: nfc }] };
    expect(savedSampleIdMap(saved, reopened).size).toBe(0);
  });
});

describe("remapSampleIds", () => {
  it("replaces ids in strings, lists and keys, and leaves every other value as it is", () => {
    const ids = new Map([["a:1", "b:1"]]);
    const value = { sampleId: "a:1", pool: { sampleIds: ["a:1", "a:9"] }, byFile: { "a:1": "tree-1" }, n: 3, flag: true, none: null };
    expect(remapSampleIds(value, ids)).toEqual({ sampleId: "b:1", pool: { sampleIds: ["b:1", "a:9"] }, byFile: { "b:1": "tree-1" }, n: 3, flag: true, none: null });
    expect(remapSampleIds(value, new Map())).toBe(value);
  });
});

describe("hostedMetadataWithSaved", () => {
  const base = {
    entryIds: ["x:0", "x:1"],
    entryNames: ["D1", "D2"],
    hostMetadata: { "x:0": { condition: "treated" }, "x:1": { condition: "control" } },
    hostColumns: ["condition"],
  };

  it("keeps the object's values, restores saved-only columns and leaves a default sample_id out", () => {
    const out = hostedMetadataWithSaved({
      ...base,
      savedMetadata: [{ condition: "edited", batch: "B1", sample_id: "D1" }, { condition: "edited", sample_id: "D2" }],
      savedColumns: [{ name: "sample_id" }, { name: "condition", levels: ["treated", "control"] }, { name: "batch" }],
    });
    expect(out.metadata).toEqual({ "x:0": { condition: "treated", batch: "B1" }, "x:1": { condition: "control" } });
    expect(out.columns).toEqual([{ name: "condition", levels: ["treated", "control"] }, { name: "batch" }]);
  });

  it("restores a typed sample_id the object does not hold, and ignores malformed saved values", () => {
    const out = hostedMetadataWithSaved({
      ...base,
      savedMetadata: [{ sample_id: "donor-A", day: 3 as unknown as string }, undefined],
      savedColumns: "not a list",
    });
    expect(out.metadata).toEqual({ "x:0": { condition: "treated", sample_id: "donor-A" }, "x:1": { condition: "control" } });
    expect(out.columns.map(({ name }) => name)).toEqual(["condition", "sample_id", "day"]);
  });
});

describe("hostedLabelOverrides", () => {
  it("keeps the saved names of channels the object's rowData does not name, and drops malformed ones", () => {
    const channels = [{ id: "CD3", displayLabel: "CD3 (rowData)" }, { id: "CD4", displayLabel: "  " }, { id: "CD8" }];
    expect(hostedLabelOverrides({ CD3: "typed", CD4: "CD4 typed", CD8: 8, CD19: "CD19 typed" }, channels))
      .toEqual({ CD4: "CD4 typed", CD19: "CD19 typed" });
    expect(hostedLabelOverrides(undefined, channels)).toEqual({});
    expect(hostedLabelOverrides(["CD3"], channels)).toEqual({});
  });
});
