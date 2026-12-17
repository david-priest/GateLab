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
  identityKeywords,
  pairFile,
  planWorkspaceFcsRelink,
  sameFileName,
  sameNameIgnoringCase,
  type RecordedIdentity,
} from "./identity";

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
