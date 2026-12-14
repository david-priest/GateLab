// A gating import snapshots every file it touches (spilloverSnapshot) and, when it fails before the
// strategy is committed, puts each back (restoreSpillover). A file on a Compensation-tab profile
// was put back through setCompensation(true), which refuses beside a profile layer: the file was
// left on its Original values and the rollback itself threw. It now goes back on its profile layer.
//
// Six events: FL1-A = 1,000 and FL2-A = 150, 250, ..., 650. The matrix spills FL1-A into FL2-A at
// 5%, so compensated FL2-A = 100, 200, ..., 600. The gate FL1-A 500-1,500 x FL2-A 120-380 holds 2
// events compensated (200, 300) and 3 on Original (150, 250, 350).

import { describe, expect, it } from "vitest";
import { CompensationManager, type CompensationWorkerLike } from "./compensationManager";
import { validateAndCanonicalizeCompensationMatrix } from "./compensationProfile";
import { createCompensationBaselineProfile } from "./compensationProfileRecord";
import type { FcsFile } from "./fcs";
import { getGateMask } from "./gates";
import { newGate, type Gate } from "./models";
import { Sample } from "./sample";
import type { CompensationWorkerRequest, CompensationWorkerResponse } from "../workers/compensationProtocol";
import { createCompensationWorkerRuntime } from "../workers/compensationWorkerRuntime";

class RuntimeWorker implements CompensationWorkerLike {
  onmessage: ((event: MessageEvent<CompensationWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private readonly runtime = createCompensationWorkerRuntime({
    emit: (response) => this.onmessage?.({ data: response } as MessageEvent<CompensationWorkerResponse>),
    yieldToEventLoop: () => Promise.resolve(),
    microbatchEvents: 1,
  });
  postMessage(message: CompensationWorkerRequest): void { this.runtime.dispatch(message); }
  terminate(): void {}
}

function flowFcs(withEmbedded: boolean): FcsFile {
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
      Float32Array.from([100, 100, 100, 100, 100, 100]),
      Float32Array.from([1000, 1000, 1000, 1000, 1000, 1000]),
      Float32Array.from([150, 250, 350, 450, 550, 650]),
    ],
    spillover: withEmbedded ? { channels: ["FL1-A", "FL2-A"], matrix: [[1, 0.05], [0, 1]] } : null,
  };
}

async function profile() {
  const canonical = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: ["FL1-A", "FL2-A"],
    receiverChannels: ["FL1-A", "FL2-A"],
    matrix: [[1, 0.05], [0, 1]],
  }, "flow-spillover");
  if (!canonical.ok) throw new Error("bad matrix");
  return createCompensationBaselineProfile({
    kind: "flow-spillover",
    method: "matrix-inverse",
    solverVersion: "flow-lu-v1",
    solverSettings: { singularTolerance: 1e-12, conditionWarningThreshold: 1e8 },
    matrix: canonical.value,
  }, {
    profileId: "profile-d1",
    name: "D1 matrix",
    createdAt: "2026-12-12T00:00:00.000Z",
    origin: { type: "uploaded", fileName: "d1.csv", format: "csv", sourceColumnHeader: "channel" },
  });
}

const gate = (): Gate => ({
  ...newGate("CD4_positive", "rectangle", "FL1-A", "FL2-A", [[500, 120], [1500, 120], [1500, 380], [500, 380]]),
  space: "raw",
});

const count = (sample: Sample): number => {
  const g = gate();
  return getGateMask(g, sample.gateAssayData().forGate(g)).reduce((total, inside) => total + inside, 0);
};

async function profileCompensated(withEmbedded: boolean): Promise<Sample> {
  const sample = new Sample(flowFcs(withEmbedded));
  const manager = new CompensationManager({
    workspaceKey: "restore-profile-layer",
    workerFactory: () => new RuntimeWorker(),
    yieldToEventLoop: () => Promise.resolve(),
  });
  await manager.apply({ profile: await profile(), targets: [{ sample, activeLayer: "compensated" }] });
  manager.dispose();
  return sample;
}

describe("restoreSpillover on a file compensated in the Compensation tab", () => {
  it("leaves an unchanged file on its profile layer", async () => {
    const sample = await profileCompensated(false);
    expect(sample.activeLayer).toBe("compensated");
    expect(count(sample)).toBe(2);
    sample.restoreSpillover(sample.spilloverSnapshot());
    expect(sample.activeLayer).toBe("compensated");
    expect(sample.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
    expect(count(sample)).toBe(2);
  });

  it("puts the profile layer back after an import's FCS compensation was refused", async () => {
    // As the import does for a file with its own $SPILLOVER whose gates name "FCS".
    const sample = await profileCompensated(true);
    const snapshot = sample.spilloverSnapshot();
    expect(() => sample.setCompensation(true)).toThrow(/profile-derived layer/);
    sample.restoreSpillover(snapshot);
    expect(sample.activeLayer).toBe("compensated");
    expect(sample.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
    expect(count(sample)).toBe(2);
  });

  it("puts the profile layer back after an import that turned compensation off", async () => {
    // Gates written uncompensated: the import moves the file to Original, then fails later on.
    const sample = await profileCompensated(true);
    const snapshot = sample.spilloverSnapshot();
    sample.setCompensation(false);
    expect(sample.activeLayer).toBe("original");
    expect(count(sample)).toBe(3);
    sample.restoreSpillover(snapshot);
    expect(sample.activeLayer).toBe("compensated");
    expect(count(sample)).toBe(2);
  });

  it("says so when the profile layer is gone, with the matrix itself put back", async () => {
    const sample = await profileCompensated(true);
    const snapshot = sample.spilloverSnapshot();
    sample.removeCompensatedLayer();
    expect(() => sample.restoreSpillover(snapshot)).toThrow(/no longer installed on it/);
    expect(sample.activeLayer).toBe("original");
    expect(sample.spillover).toBe(snapshot.spillover);
    expect(sample.spilloverOrigin).toBe(snapshot.origin);
    expect(count(sample)).toBe(3);
  });
});
