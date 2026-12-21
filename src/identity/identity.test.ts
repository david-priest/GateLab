// identity.test.ts — the matchers of src/identity/identity.ts behave as the code they stand for.
//
// The re-exports are the engine's own functions; the matchers defined in the module are compared
// with the expressions the fixes of PERS-3, FCS-5 and FCS-6 wrote at their call sites, over every
// case those expressions distinguish. Synthetic files only.

import { describe, expect, it } from "vitest";
import * as engineIdentity from "../engine/fileIdentity";
import * as engineRelink from "../engine/workspaceRelink";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import {
  acquisitionComparison,
  channelKeyForLabel,
  compareIdentity,
  dataSetContradiction,
  fileById,
  fileFitsDeclaration,
  fileNameKey,
  filesNamed,
  filesWithStem,
  fileStemKey,
  identityKeywords,
  pairFile,
  planWorkspaceFcsRelink,
  sameFileName,
  sameNameIgnoringCase,
  savedHostedSampleFor,
  type RecordedIdentity,
  type SavedHostedSample,
} from "./identity";
import { readHostedWorkspace } from "../host/hostedWorkspace";
import type { GateLabHostDatasetDescriptor } from "../host/datasetContract";

const D1: RecordedIdentity = { $TOT: "1000", $DATE: "01-JAN-2026", $BTIM: "10:00:00", $ETIM: "10:05:00" };
const D1_KEYWORDS = { $TOT: "1000", $DATE: "01-JAN-2026", $BTIM: "10:00:00", $ETIM: "10:05:00", $FIL: "D1.fcs" };
const D2_KEYWORDS = { $TOT: "1000", $DATE: "01-JAN-2026", $BTIM: "11:00:00", $ETIM: "11:05:00", $FIL: "D1.fcs" };
const WEAK_KEYWORDS = { $TOT: "1000", $DATE: "01-JAN-2026" };

describe("re-exports", () => {
  it("are the engine's own matchers, not copies", () => {
    expect(compareIdentity).toBe(engineIdentity.compareIdentity);
    expect(identityKeywords).toBe(engineIdentity.identityKeywords);
    expect(sameFileName).toBe(engineIdentity.sameFileName);
    expect(pairFile).toBe(engineIdentity.pairFile);
    expect(planWorkspaceFcsRelink).toBe(engineRelink.planWorkspaceFcsRelink);
  });
});

describe("files", () => {
  const loaded = [
    { id: "f1", name: "D1.fcs" },
    { id: "f2", name: "d1.FCS" },
    { id: "f3", name: "D2.fcs" },
  ];

  it("fileById finds a file by its id, never by its name", () => {
    expect(fileById(loaded, "f2")).toBe(loaded[1]);
    expect(fileById(loaded, "D1.fcs")).toBeUndefined();
    expect(fileById(loaded, null)).toBeUndefined();
  });

  it("filesNamed returns every file a name nominates", () => {
    expect(filesNamed(loaded, "D1.fcs")).toEqual([loaded[0], loaded[1]]);
    expect(filesNamed(loaded, " d1 ")).toEqual([loaded[0], loaded[1]]);
    expect(filesNamed(["D2.fcs", "D3.fcs"], "d2", (n) => n)).toEqual(["D2.fcs"]);
  });

  it("fileNameKey is relinking's comparison: one Unicode form, no case", () => {
    const nfd = "Probe_ü.fcs";
    const nfc = "PROBE_ü.fcs";
    expect(sameNameIgnoringCase(nfd, nfc)).toBe(true);
    expect(fileNameKey(nfd)).toBe(fileNameKey(nfc));
    expect(sameNameIgnoringCase("D1.fcs", "D1")).toBe(false);
    // the engine's relink nominates the same file for the same pair of names
    const plan = planWorkspaceFcsRelink([{ dataPath: "a", fileName: nfc }], [{ name: nfd, relativePath: nfd }]);
    expect(plan.matches.get("a")?.name).toBe(nfd);
  });

  it("acquisitionComparison is null where nothing was recorded", () => {
    expect(acquisitionComparison(undefined, D1_KEYWORDS)).toBeNull();
    expect(acquisitionComparison(D1, D1_KEYWORDS)?.verdict).toBe("confirmed");
    expect(acquisitionComparison(D1, D2_KEYWORDS)?.verdict).toBe("contradicted");
  });

  it("fileFitsDeclaration is the pairing reopening and Revert make (PERS-3), in every case", () => {
    // App resolveKnownReferenceFcs's isIt, as written when PERS-3 was fixed.
    const isIt = (identity: RecordedIdentity | undefined, keywords: Record<string, string> | null, duplicate: boolean) => {
      if (duplicate) {
        return !!identity && !!keywords && compareIdentity(identity, identityKeywords(keywords)).verdict === "confirmed";
      }
      return !identity || !keywords || compareIdentity(identity, identityKeywords(keywords)).verdict !== "contradicted";
    };
    // revertToCheckpoint's pairLoaded test of one loaded file, by name, when PERS-3 was fixed.
    const revert = (identity: RecordedIdentity | undefined, keywords: Record<string, string>, duplicate: boolean) => {
      const verdict = identity ? compareIdentity(identity, identityKeywords(keywords)).verdict : null;
      return duplicate ? verdict === "confirmed" : verdict !== "contradicted";
    };
    for (const identity of [undefined, D1]) {
      for (const keywords of [null, {}, WEAK_KEYWORDS, D1_KEYWORDS, D2_KEYWORDS]) {
        for (const duplicate of [false, true]) {
          const fits = fileFitsDeclaration(identity, keywords, { duplicate });
          expect(fits, JSON.stringify({ identity, keywords, duplicate })).toBe(isIt(identity, keywords, duplicate));
          if (keywords) expect(fits).toBe(revert(identity, keywords, duplicate));
        }
      }
    }
    expect(fileFitsDeclaration(D1, D2_KEYWORDS)).toBe(false);
    expect(fileFitsDeclaration(D1, WEAK_KEYWORDS, { duplicate: true })).toBe(false);
  });

  it("dataSetContradiction refuses a same-named file of another acquisition (FCS-5)", () => {
    expect(dataSetContradiction(D1, D2_KEYWORDS)?.map((d) => d.key)).toEqual(["$BTIM", "$ETIM"]);
    expect(dataSetContradiction(D1, D1_KEYWORDS)).toBeNull();
    expect(dataSetContradiction(D1, WEAK_KEYWORDS)).toBeNull();
    expect(dataSetContradiction(undefined, D2_KEYWORDS)).toBeNull();
  });
});

describe(".cvw to loaded file, by stem (App attachCvwFromOpen)", () => {
  // attachCvwFromOpen as written before it was moved onto filesWithStem.
  const before = <T extends { name: string }>(samples: readonly T[], cvw: string): T | undefined => {
    const stem = (name: string) => name.replace(/\.[^.]*$/, "").normalize("NFC").toLocaleLowerCase();
    return samples.find((entry) => stem(entry.name) === stem(cvw));
  };
  const cafe = "Caf\u00e9";
  const loadedNames = [
    "D1.fcs", "D1 copy.fcs", "d1.FCS", "D1", "D1.v2.fcs", " D1.fcs", "D1.fcs ", "D2.fcs", "D3.FCS",
    `${cafe}.fcs`, `${cafe}.fcs`.normalize("NFD"), "treated.fcs", "control.fcs", "",
  ];
  const cvwNames = [
    "D1.cvw", "d1.CVW", "D1 copy.cvw", "D1.v2.cvw", "D1", " D1.cvw", "D2.cvw", "D3.cvw", "D9.cvw",
    `${cafe}.cvw`, `${cafe}.cvw`.normalize("NFD"), "treated.cvw", "control", ".cvw",
  ];

  it("takes the same loaded file as before for every cvw name, in every order of the loaded files", () => {
    // Every pair of loaded names, both ways round, as two loaded files: the first of a stem is taken.
    let compared = 0;
    for (const a of loadedNames) {
      for (const b of loadedNames) {
        const samples = [{ id: "f1", name: a }, { id: "f2", name: b }];
        for (const cvw of cvwNames) {
          expect(filesWithStem(samples, cvw)[0], JSON.stringify({ a, b, cvw })).toBe(before(samples, cvw));
          compared++;
        }
      }
    }
    expect(compared).toBe(loadedNames.length ** 2 * cvwNames.length);
  });

  it("pairs as before in the cases that matter: same name twice, case, copy, Unicode form", () => {
    // Two files D1.fcs from different folders: the first listed takes the images, as before.
    const twice = [{ id: "f1", name: "D1.fcs" }, { id: "f2", name: "D1.fcs" }];
    expect(filesWithStem(twice, "D1.cvw").map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(filesWithStem(twice, "D1.cvw")[0].id).toBe("f1");
    // Case is ignored; "D1 copy" is another stem; NFD and NFC are one stem.
    const loaded = [{ id: "f1", name: "D1 copy.fcs" }, { id: "f2", name: "d1.FCS" }, { id: "f3", name: `${cafe}.fcs`.normalize("NFD") }];
    expect(filesWithStem(loaded, "D1.cvw")[0].id).toBe("f2");
    expect(filesWithStem(loaded, "D1 copy.cvw")[0].id).toBe("f1");
    expect(filesWithStem(loaded, `${cafe}.cvw`)[0].id).toBe("f3");
    expect(filesWithStem(loaded, "D2.cvw")).toEqual([]);
    expect(fileStemKey("D1.v2.fcs")).toBe("d1.v2");
    expect(fileStemKey(" D1.cvw")).toBe(" d1");
  });
});

describe("saved hosted sample for a reopened SCE sample (hostedRestore savedSampleIdMap)", () => {
  type Saved = SavedHostedSample & { donor: string };
  // savedSampleIdMap's pairing as written before it was moved onto savedHostedSampleFor.
  const before = (saved: readonly Saved[], sample: { id: string; label: string }, datasetId: string, index: number) => {
    const next = `${datasetId}:${sample.id}`;
    const positional = saved[index];
    return (
      saved.find((candidate) => candidate.sampleId === next) ??
      saved.find((candidate) => candidate.fileName === sample.label) ??
      (positional && !positional.sampleId ? positional : undefined)
    );
  };
  const nfc = "Caf\u00e9";
  const savedSets: Saved[][] = [
    [{ sampleId: "sce:s1", fileName: "D1", donor: "a" }, { sampleId: "sce:s2", fileName: "D2", donor: "b" }, { sampleId: "sce:s3", fileName: "D3", donor: "c" }],
    [{ sampleId: "sce:s1", fileName: "D1", donor: "a" }, { sampleId: "sce:s2", fileName: "D1", donor: "b" }],
    [{ fileName: "D1", donor: "a" }, { fileName: "D2", donor: "b" }, { sampleId: "sce:s3", fileName: "D3", donor: "c" }],
    [{ sampleId: "", fileName: "d1", donor: "a" }, { fileName: nfc.normalize("NFD"), donor: "b" }, { sampleId: "old:s9", donor: "c" }],
    [],
  ];
  const sampleSets = [
    [{ id: "s1", label: "D1" }, { id: "s2", label: "D2" }, { id: "s3", label: "D3" }],
    [{ id: "s2", label: "D1" }, { id: "s1", label: "D2" }, { id: "s4", label: "D3" }],
    [{ id: "s1", label: "D1" }, { id: "s2", label: "D1" }],
    [{ id: "s5", label: "d1" }, { id: "s6", label: nfc }, { id: "s7", label: "" }],
    [{ id: "s1", label: "treated" }, { id: "s2", label: "control" }, { id: "s3", label: "D1 copy" }, { id: "s4", label: "D1" }],
  ];

  it("takes the same saved sample as before, for every saved list, SCE sample list and dataset id", () => {
    for (const saved of savedSets) {
      for (const samples of sampleSets) {
        for (const datasetId of ["sce", "sce-new"]) {
          samples.forEach((sample, index) => {
            expect(savedHostedSampleFor(saved, sample, datasetId, index), JSON.stringify({ saved, sample, datasetId, index }))
              .toBe(before(saved, sample, datasetId, index));
          });
        }
      }
    }
  });

  function descriptor(id: string, samples: { id: string; label: string }[]): GateLabHostDatasetDescriptor {
    return {
      contractVersion: 1, id, label: "Test SCE", instrument: "cytof", eventCount: samples.length,
      channels: [{ id: "142Nd_CD3", label: "CD3", pnn: "Nd142Di", pns: "CD3" }],
      assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
      defaultAssayId: "counts",
      samples: samples.map((s) => ({
        id: s.id, label: s.label, eventCount: 1, metadata: {}, assayByteLength: 4,
        eventIndexEncoding: "uint32-le", eventIndexByteLength: 4,
      })),
    } as GateLabHostDatasetDescriptor;
  }
  const legacyJson = JSON.stringify({
    gates: {}, gate_order: [],
    populations: { root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: [], event_count: 1, percent_of_parent: 100 } },
    root_population_id: "root", gate_value_space: "display", global_scale_ranges: {}, saved_at: "2026-12-20 12:00:00",
  });

  it("pairs as the frozen host's restore (hostedSamples) pairs, so the two copies of the rule agree", async () => {
    let paired = 0;
    // A workspace never records an empty sample id (validateWorkspace refuses one), so that set is left out here.
    for (const saved of savedSets.filter((s) => s.length && s.every((x) => x.sampleId !== ""))) {
      // A saved workspace whose samples carry the saved ids, names and a donor each.
      const base = await readHostedWorkspace(
        { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelabr-legacy", revision: 0, workspaceJson: legacyJson },
        descriptor("sce", saved.map((_, i) => ({ id: `x${i}`, label: `x${i}` }))),
      );
      const json = JSON.stringify({
        ...base.workspace,
        samples: base.workspace.samples.map((s, i) => {
          const { sampleId: _id, fileName: _name, ...rest } = s;
          return {
            ...rest,
            ...(saved[i].sampleId !== undefined ? { sampleId: saved[i].sampleId } : {}),
            fileName: saved[i].fileName ?? `unnamed ${i}`,
            metadata: { donor: saved[i].donor },
          };
        }),
      });
      for (const samples of sampleSets) {
        for (const datasetId of ["sce", "sce-new"]) {
          const restored = await readHostedWorkspace(
            { contractVersion: 1, datasetId, sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: json },
            descriptor(datasetId, samples),
          );
          const savedAsWritten = saved.map((s, i) => ({ ...s, fileName: s.fileName ?? `unnamed ${i}` }));
          samples.forEach((sample, index) => {
            const donor = restored.workspace.samples[index].metadata?.donor;
            expect(donor, JSON.stringify({ saved, sample, datasetId })).toBe(savedHostedSampleFor(savedAsWritten, sample, datasetId, index)?.donor);
            if (donor !== undefined) paired++;
          });
        }
      }
    }
    expect(paired).toBeGreaterThan(20);
  });
});

describe("channels", () => {
  // FL1-A and FL2-A both given the Panel-tab label "CD3".
  function twoOfOneLabel(): Sample {
    const fcs: FcsFile = {
      version: "FCS3.1", nEvents: 2, instrument: "flow", keywords: {},
      channels: [
        { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262144 },
        { index: 1, name: "FL1-A", marker: null, bits: 32, range: 262144 },
        { index: 2, name: "FL2-A", marker: null, bits: 32, range: 262144 },
      ],
      columns: [Float32Array.from([1, 2]), Float32Array.from([3, 4]), Float32Array.from([5, 6])],
      spillover: null,
    };
    const sample = new Sample(fcs);
    sample.setChannelLabel(sample.index("FL1-A")!, "CD3");
    sample.setChannelLabel(sample.index("FL2-A")!, "CD3");
    return sample;
  }

  it("a label resolves to the plotted channel that carries it (FCS-6)", () => {
    const sample = twoOfOneLabel();
    const fl1 = sample.index("FL1-A")!, fl2 = sample.index("FL2-A")!, fsc = sample.index("FSC-A")!;
    expect(channelKeyForLabel(sample, "CD3", [fl2, fsc])).toBe("FL2-A");
    expect(channelKeyForLabel(sample, "CD3", [fsc, fl1])).toBe("FL1-A");
    expect(channelKeyForLabel(sample, "FSC-A", [fl2, fsc])).toBe("FSC-A");
  });

  it("without a plotted channel of the label, it is Sample.keyForLabel's answer", () => {
    const sample = twoOfOneLabel();
    for (const label of ["CD3", "FSC-A", "FL1-A", "unknown"]) {
      expect(channelKeyForLabel(sample, label)).toBe(sample.keyForLabel(label));
      expect(channelKeyForLabel(sample, label, [99])).toBe(sample.keyForLabel(label));
    }
    // the first channel of a shared label: what the axis picker and the Strategy tab still get
    expect(channelKeyForLabel(sample, "CD3")).toBe("FL1-A");
  });
});
