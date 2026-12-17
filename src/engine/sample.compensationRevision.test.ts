// Sample.compensationRevision: a number that increases whenever the compensation in use changes
// (the matrix, or the layer installed, activated, dropped or made unavailable) and on nothing
// else, so caches and effects derived from the compensation can key on it. It is in memory only:
// the keys saved in workspaces (activeAssayBindingKey, displayCoordinateBindingKey) stay
// content-based and come back to the same value when the same compensation does.
//
// Synthetic flow file: FSC-A, FL1-A, FL2-A, six events; its own matrix spills FL1-A into FL2-A
// at 5%. A workspace's matrix spills at 10%.

import { describe, expect, it } from "vitest";
import { validateAndCanonicalizeCompensationMatrix } from "./compensationProfile";
import { createCompensationBaselineProfile, type CompensationProfileRecord } from "./compensationProfileRecord";
import type { FcsFile } from "./fcs";
import { getGateMask } from "./gates";
import { newGate, type Gate } from "./models";
import { DEFAULT_FLOW_SOLVER_SETTINGS, FLOW_SOLVER_VERSION } from "./flowCompensationEngine";
import { Sample } from "./sample";

function flowFcs(spillover: FcsFile["spillover"] = { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] }): FcsFile {
  return {
    version: "FCS3.1",
    nEvents: 6,
    instrument: "flow",
    keywords: {},
    channels: [
      { index: 0, name: "FSC-A", marker: null, bits: 32, range: 262_144 },
      { index: 1, name: "FL1-A", marker: null, bits: 32, range: 262_144 },
      { index: 2, name: "FL2-A", marker: null, bits: 32, range: 262_144 },
    ],
    columns: [
      Float32Array.from([100, 200, 300, 400, 500, 600]),
      Float32Array.from([1000, 1000, 1000, 1000, 1000, 1000]),
      Float32Array.from([150, 250, 350, 450, 550, 650]),
    ],
    spillover,
  };
}

const WORKSPACE_MATRIX = { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.1], [0, 1]] };

// The raw gate FL1-A 500-1,500 x FL2-A 120-380: 3 events on Original (FL2-A 150, ..., 650), 2
// under the file's matrix (compensated FL2-A 100, ..., 600) and 3 under the workspace's (50, ..., 550).
const gate = (): Gate => ({
  ...newGate("CD4_positive", "rectangle", "FL1-A", "FL2-A", [[500, 120], [1500, 120], [1500, 380], [500, 380]]),
  space: "raw",
});
const count = (sample: Sample): number => {
  const g = gate();
  return getGateMask(g, sample.gateAssayData().forGate(g)).reduce((total, inside) => total + inside, 0);
};

async function flowProfile(): Promise<CompensationProfileRecord> {
  const matrix = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: ["FL1-A", "FL2-A"], receiverChannels: ["FL1-A", "FL2-A"],
    matrix: [[1, 0.08], [0.02, 1]],
  }, "flow-spillover");
  if (!matrix.ok) throw new Error("fixture matrix failed");
  return createCompensationBaselineProfile({
    kind: "flow-spillover", method: "matrix-inverse", solverVersion: FLOW_SOLVER_VERSION,
    solverSettings: DEFAULT_FLOW_SOLVER_SETTINGS, matrix: matrix.value,
  }, {
    profileId: "flow-profile", name: "Flow matrix", createdAt: "2026-12-15T00:00:00.000Z",
    origin: { type: "uploaded", fileName: "matrix.csv", format: "csv", sourceColumnHeader: "" },
  });
}

function installProfile(sample: Sample, profile: CompensationProfileRecord, activeLayer: "original" | "compensated"): void {
  const included = profile.scientific.matrix.receiverChannels;
  sample.installCompensatedLayer({
    metadata: {
      profileId: profile.profileId, profileHash: profile.profileHash, matrixHash: profile.matrixHash,
      kind: profile.scientific.kind, method: profile.scientific.method, includedPnns: included,
      channelBindings: included.map((pnn, receiverIndex) => ({
        pnn, fcsColumnIndex: sample.channels.find((c) => c.pnn === pnn)!.columnIndex,
        matrixSourceIndex: profile.scientific.matrix.sourceChannels.indexOf(pnn), matrixReceiverIndex: receiverIndex,
        included: true,
      })),
      transformBinding: { kind: "flow-linear" },
    },
    columns: included.map((pnn) => {
      const channel = sample.channels.find((c) => c.pnn === pnn)!;
      return { pnn, fcsColumnIndex: channel.columnIndex, values: Float32Array.from(sample.originalColumnData(sample.index(channel.key)!)) };
    }),
  }, { activeLayer });
}

/** Runs `change` and returns how much the revision moved. */
function moved(sample: Sample, change: () => void): number {
  const before = sample.compensationRevision;
  change();
  return sample.compensationRevision - before;
}

describe("Sample.compensationRevision increases on each change of the compensation", () => {
  it("on turning the file's own matrix on and off", () => {
    const sample = new Sample(flowFcs());
    expect(sample.compensationRevision).toBe(0);
    expect(moved(sample, () => sample.setCompensation(true))).toBeGreaterThan(0);
    expect(moved(sample, () => sample.setCompensation(false))).toBeGreaterThan(0);
  });

  it("on an external matrix, on Original as on Compensated", () => {
    const sample = new Sample(flowFcs());
    // On Original no layer changes and the data revision stays: only the matrix does.
    const dataBefore = sample.dataRevision;
    const layerBefore = sample.layerRevision;
    expect(moved(sample, () => sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace", { replaceEmbedded: true }))).toBe(1);
    expect(sample.dataRevision).toBe(dataBefore);
    expect(sample.layerRevision).toBe(layerBefore);

    sample.setCompensation(true);
    expect(moved(sample, () => sample.installExternalSpillover({ channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.2], [0, 1]] }, "another", { replaceEmbedded: true }))).toBeGreaterThan(0);
  });

  it("on a rollback that puts the matrix back (COMP-1's path), whether compensation was on or off", () => {
    const sample = new Sample(flowFcs());
    const off = sample.spilloverSnapshot();
    sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace", { replaceEmbedded: true });
    expect(moved(sample, () => sample.restoreSpillover(off))).toBe(1);

    sample.setCompensation(true);
    const on = sample.spilloverSnapshot();
    sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace", { replaceEmbedded: true });
    sample.setCompensation(true);
    expect(moved(sample, () => sample.restoreSpillover(on))).toBeGreaterThan(0);
    expect(sample.compensationEnabled).toBe(true);
  });

  it("on a profile layer installed, activated, put aside and dropped", async () => {
    const sample = new Sample(flowFcs(null));
    const profile = await flowProfile();
    expect(moved(sample, () => installProfile(sample, profile, "original"))).toBeGreaterThan(0);
    expect(moved(sample, () => sample.setActiveLayer("compensated"))).toBeGreaterThan(0);
    expect(moved(sample, () => sample.setActiveLayer("original"))).toBeGreaterThan(0);
    expect(moved(sample, () => installProfile(sample, profile, "compensated"))).toBeGreaterThan(0);
    expect(moved(sample, () => sample.removeCompensatedLayer())).toBeGreaterThan(0);
    expect(sample.activeLayer).toBe("original");
  });

  it("when the installed layer stops being usable, and when the sample is released", async () => {
    const sample = new Sample(flowFcs(null));
    installProfile(sample, await flowProfile(), "compensated");
    // A flow layer on a file read as mass cytometry is unavailable, and the file is on Original.
    expect(moved(sample, () => sample.setInstrumentMode("cytof"))).toBeGreaterThan(0);
    expect(sample.activeLayer).toBe("original");
    expect(moved(sample, () => sample.release())).toBe(1);
  });
});

describe("Sample.compensationRevision does not move on anything else", () => {
  it("not on a display-scale change, a label, or a derived channel, though the data revision moves for some", () => {
    const sample = new Sample(flowFcs());
    sample.setCompensation(true);
    const fl1 = sample.index("FL1-A")!;
    const fsc = sample.index("FSC-A")!;
    const dataBefore = sample.dataRevision;
    const contextBefore = sample.displayTransformContextKey;
    expect(moved(sample, () => {
      sample.setLogicleW(fl1, 1.2);
      sample.setFluorScale(fl1, "arcsinh");
      sample.setFluorCofactor(fl1, 300);
      sample.setFluorScale(fl1, "logicle");
      sample.setScatterScale(fsc, "arcsinh");
      sample.setScatterCofactor(fsc, 500);
      sample.setChannelLabel(fl1, "CD4 helper");
      sample.setCytofCofactor(7);
      sample.addDerivedChannel({ name: "Objects", feature: "ObjectCount", range: 8, values: Float32Array.from([1, 2, 3, 4, 5, 6]) });
    })).toBe(0);
    // The display did change, and the derived channel is a change of the values read: neither is
    // a change of the compensation.
    expect(sample.displayTransformContextKey).not.toBe(contextBefore);
    expect(sample.dataRevision).toBeGreaterThan(dataBefore);
  });

  it("not on a request that changes nothing", async () => {
    const sample = new Sample(flowFcs());
    sample.setCompensation(true);
    expect(moved(sample, () => sample.setCompensation(true))).toBe(0);
    expect(moved(sample, () => sample.setActiveLayer("compensated"))).toBe(0);
    sample.setCompensation(false);
    expect(moved(sample, () => sample.restoreSpillover(sample.spilloverSnapshot()))).toBe(0);
    // An instrument-mode change with no layer installed leaves the compensation as it was.
    expect(moved(sample, () => sample.setInstrumentMode("cytof"))).toBe(0);
  });
});

describe("the counts under the revision", () => {
  it("are those of the matrix in use, the revision moving with it and not with the display", () => {
    const sample = new Sample(flowFcs());
    // Original: FL2-A 150, 250, 350.
    expect(count(sample)).toBe(3);
    sample.setCompensation(true);
    expect(count(sample)).toBe(2);
    const snapshot = sample.spilloverSnapshot();
    const underOwn = sample.compensationRevision;

    sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace", { replaceEmbedded: true });
    sample.setCompensation(true);
    expect(count(sample)).toBe(3);
    const underWorkspace = sample.compensationRevision;
    expect(underWorkspace).toBeGreaterThan(underOwn);

    sample.setLogicleW(sample.index("FL2-A")!, 1.2);
    expect(count(sample)).toBe(3);
    expect(sample.compensationRevision).toBe(underWorkspace);

    sample.restoreSpillover(snapshot);
    expect(count(sample)).toBe(2);
    expect(sample.compensationRevision).toBeGreaterThan(underWorkspace);
  });
});

describe("the content keys stay content keys", () => {
  it("come back to the saved value with the same compensation, whatever the revision", () => {
    const sample = new Sample(flowFcs());
    sample.setCompensation(true);
    const assay = sample.activeAssayBindingKey;
    const binding = sample.displayCoordinateBindingKey("FL2-A");
    const context = sample.displayTransformContextKey;
    const snapshot = sample.spilloverSnapshot();
    const revision = sample.compensationRevision;

    sample.installExternalSpillover(WORKSPACE_MATRIX, "the workspace", { replaceEmbedded: true });
    sample.setCompensation(true);
    expect(sample.displayCoordinateBindingKey("FL2-A")).not.toBe(binding);
    sample.restoreSpillover(snapshot);

    expect(sample.compensationRevision).toBeGreaterThan(revision);
    expect(sample.activeAssayBindingKey).toBe(assay);
    expect(sample.displayCoordinateBindingKey("FL2-A")).toBe(binding);
    // Nothing a workspace records carries the revision.
    expect(JSON.stringify(Object.keys(sample.spilloverSnapshot()))).not.toContain("evision");
    expect(sample.displayTransformContextKey).toBe(context);
  });
});
