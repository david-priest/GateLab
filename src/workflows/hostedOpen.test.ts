// The hosted open's load and restore steps, with an in-memory host (synthetic SCE: samples D1, D2).

import { describe, expect, it, vi } from "vitest";
import {
  GATELAB_DATASET_CONTRACT_VERSION,
  type GateLabHostDatasetDescriptor,
  type GateLabHostDatasetPort,
} from "../host/datasetContract";
import type { GateLabHostWorkspaceEnvelope, GateLabHostWorkspacePort } from "../host/workspaceContract";
import {
  hostedEntriesOf,
  hostedLoadedStatus,
  hostedMetadataOf,
  hostedRestoredStatus,
  openHostedDataset,
  parsedJsonOrNull,
  prepareHostedRestore,
  readHostedRestore,
  restoreSavedDerivedChannels,
  type Translate,
} from "./hostedOpen";

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

const t: Translate = (source, values) =>
  source.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? `{${key}}`));

function dataset(overrides: Partial<GateLabHostDatasetDescriptor> = {}): GateLabHostDatasetDescriptor {
  return {
    contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
    id: "sce",
    label: "Synthetic SCE",
    instrument: "cytof",
    eventCount: 6,
    channels: [
      { id: "142Nd_CD3", label: "CD3", pnn: "Nd142Di", pns: "CD3" },
      { id: "151Eu_CD19", label: "CD19", pnn: "Eu151Di", pns: "CD19" },
    ],
    assays: [
      { id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" },
    ],
    defaultAssayId: "counts",
    samples: [
      { id: "D1", label: "D1", eventCount: 3, metadata: { group: "treated", batch: null }, assayByteLength: 24, eventIndexEncoding: "uint32-le", eventIndexByteLength: 12 },
      { id: "D2", label: "D2", eventCount: 3, metadata: { group: "control", donor: "D2" }, assayByteLength: 24, eventIndexEncoding: "uint32-le", eventIndexByteLength: 12 },
    ],
    ...overrides,
  } as GateLabHostDatasetDescriptor;
}

function hostOf(datasets: GateLabHostDatasetDescriptor[], envelope: GateLabHostWorkspaceEnvelope | null, log: string[] = []) {
  const port: GateLabHostDatasetPort = {
    async listDatasets() {
      log.push("listDatasets");
      return datasets;
    },
    async readAssay(_datasetId, sampleId, assayId) {
      log.push(`readAssay ${sampleId} ${assayId}`);
      return bufferOf(new Float32Array([1, 2, 3, 10, 20, 30]));
    },
    async readEventIndex() {
      return bufferOf(new Uint32Array([0, 1, 2]));
    },
  };
  const workspaces = {
    async readWorkspace(datasetId: string) {
      log.push(`readWorkspace ${datasetId}`);
      return envelope;
    },
  } as unknown as GateLabHostWorkspacePort;
  return { datasets: port, workspaces };
}

const LEGACY_JSON = JSON.stringify({
  gates: {},
  gate_order: [],
  populations: {
    root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: [], event_count: 6, percent_of_parent: 100 },
  },
  root_population_id: "root",
  gate_value_space: "display",
  global_scale_ranges: {},
  saved_at: "2026-12-15 12:00:00",
});

describe("openHostedDataset", () => {
  it("refuses a host with no dataset", async () => {
    await expect(openHostedDataset(hostOf([], null), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t))
      .rejects.toThrow(/did not provide a SingleCellExperiment dataset/);
  });

  it("names the dataset before reading the workspace, and warns before reading the assay", async () => {
    const log: string[] = [];
    const loaded = await openHostedDataset(hostOf([dataset()], null, log), new AbortController().signal, {
      onDataset: (d) => log.push(`onDataset ${d.id}`),
      onOpenWarning: (d) => log.push(`onOpenWarning ${d.id}`),
    }, t);
    expect(log).toEqual([
      "listDatasets", "onDataset sce", "readWorkspace sce", "onOpenWarning sce", "readAssay D1 counts", "readAssay D2 counts",
    ]);
    expect(loaded.workspaceEnvelope).toBeNull();
    expect(loaded.drawnAssay.id).toBe("counts");
    expect(loaded.drawnAssayNote).toBe("");
    expect(loaded.hostedSamples.map(({ sampleId }) => sampleId)).toEqual(["D1", "D2"]);
  });

  it("says so when the assay the workspace was drawn from is gone", async () => {
    const envelope: GateLabHostWorkspaceEnvelope = {
      contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1,
      workspaceJson: JSON.stringify({ format: "gatelab-workspace", hostedAssayId: "logcounts" }),
    };
    const loaded = await openHostedDataset(hostOf([dataset()], envelope), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t);
    expect(loaded.drawnAssay.id).toBe("counts");
    expect(loaded.drawnAssayNote).toBe(
      " · the saved workspace was drawn from logcounts, which the SCE no longer has or cannot be drawn; drawing counts",
    );
  });
});

describe("hosted entries, metadata and status", () => {
  it("places each sample under the dataset and sample ids, and leaves missing colData out", async () => {
    const loaded = await openHostedDataset(hostOf([dataset()], null), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t);
    const entries = hostedEntriesOf(loaded.hostedSamples);
    expect(entries.map(({ id, name, sourcePath, fcsSource, handle }) => ({ id, name, sourcePath, fcsSource, handle }))).toEqual([
      { id: "sce:D1", name: "D1", sourcePath: "SingleCellExperiment/D1", fcsSource: null, handle: null },
      { id: "sce:D2", name: "D2", sourcePath: "SingleCellExperiment/D2", fcsSource: null, handle: null },
    ]);
    expect(entries[0].hostSource).toMatchObject({ datasetId: "sce", sampleId: "D1", assayId: "counts" });
    const { metadata, columnNames } = hostedMetadataOf(loaded.hostedSamples, entries);
    expect(metadata).toEqual({ "sce:D1": { group: "treated" }, "sce:D2": { group: "control", donor: "D2" } });
    expect(columnNames).toEqual(["group", "batch", "donor"]);
  });

  it("writes the loaded status line, with the cofactor assumed for a display assay that states none", () => {
    const d = dataset();
    expect(hostedLoadedStatus(d, 2, d.assays[0], "", t)).toBe("Loaded Synthetic SCE · 2 samples · 6 events from R · drawing counts");
    const display = { ...d.assays[0], id: "exprs", coordinateSpace: "display" as const, displayCofactorStated: false, displayCofactor: 5 };
    expect(hostedLoadedStatus(d, 1, display, " · note", t))
      .toBe("Loaded Synthetic SCE · 1 sample · 6 events from R · drawing exprs as stored (arcsinh cofactor 5 assumed: the object records none) · note");
  });
});

describe("readHostedRestore", () => {
  async function loadedEntries() {
    const loaded = await openHostedDataset(hostOf([dataset()], null), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t);
    return hostedEntriesOf(loaded.hostedSamples);
  }

  it("reads a legacy GateLabR workspace onto the loaded samples", async () => {
    const entries = await loadedEntries();
    const read = await readHostedRestore(
      { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelabr-legacy", revision: 0, workspaceJson: LEGACY_JSON },
      dataset(),
      entries,
    );
    expect(read.activeIdx).toBe(0);
    expect(read.workspace.gating.root_population_id).toBe("root");
    expect(hostedRestoredStatus(read.workspace, read.restored)).toMatch(/^Restored 0 gates and 1 population from GateLabR /);
  });

  it("refuses a workspace that cannot be read, and changes no sample", async () => {
    const entries = await loadedEntries();
    const channelsBefore = entries.map(({ sample }) => sample.channels.length);
    await expect(readHostedRestore(
      { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: "{not json" },
      dataset(),
      entries,
    )).rejects.toThrow();
    expect(entries.map(({ sample }) => sample.channels.length)).toEqual(channelsBefore);
  });
});

describe("restoreSavedDerivedChannels", () => {
  it("leaves out a saved channel that does not fit the sample, with a warning, and says whether any was added", async () => {
    const loaded = await openHostedDataset(hostOf([dataset()], null), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t);
    const entries = hostedEntriesOf(loaded.hostedSamples);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const added = restoreSavedDerivedChannels(entries, [
      { derived: [{ broken: true }] },
      {},
    ] as never);
    expect(added).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/^D1: /);
    warn.mockRestore();
  });
});

describe("parsedJsonOrNull", () => {
  it("parses JSON and gives null for text that is not", () => {
    expect(parsedJsonOrNull("{\"a\":1}")).toEqual({ a: 1 });
    expect(parsedJsonOrNull("{not json")).toBeNull();
  });
});

describe("prepareHostedRestore", () => {
  async function loadedEntries() {
    const loaded = await openHostedDataset(hostOf([dataset()], null), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t);
    return hostedEntriesOf(loaded.hostedSamples);
  }
  const legacy: GateLabHostWorkspaceEnvelope = { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelabr-legacy", revision: 0, workspaceJson: LEGACY_JSON };
  const counts = dataset().assays[0];

  function deps(prepareCompensation: () => Promise<(() => void) | undefined> = vi.fn(async () => undefined)) {
    return {
      scaleMapsOf: vi.fn(() => new Map([["ctx-D1", { CD3: [0, 1] as [number, number] }]])),
      scaleContextOf: vi.fn(() => "ctx-D1"),
      makeWorkspaceId: vi.fn(() => "ws-new"),
      prepareCompensation,
    };
  }

  it("works out the scale maps, the context and the workspace id without applying them", async () => {
    const entries = await loadedEntries();
    const d = deps();
    const plan = await prepareHostedRestore(legacy, dataset(), entries, counts, d);
    expect(plan.read.activeIdx).toBe(0);
    expect(plan.scaleContext).toBe("ctx-D1");
    expect([...plan.scaleMaps.keys()]).toEqual(["ctx-D1"]);
    expect(plan.nextWorkspaceId).toBe(plan.read.workspace.workspaceId ?? "ws-new");
    // A legacy workspace is version 2: no compensation state, nothing prepared.
    expect(plan.compensation).toEqual({ kind: "none" });
    expect(d.prepareCompensation).not.toHaveBeenCalled();
    expect(d.scaleMapsOf).toHaveBeenCalledWith(plan.read.workspace.scales, entries, 0, true);
  });

  it("refuses an unreadable workspace before working anything out", async () => {
    const entries = await loadedEntries();
    const d = deps();
    await expect(prepareHostedRestore(
      { ...legacy, sourceFormat: "gatelab-workspace", workspaceJson: "{not json" }, dataset(), entries, counts, d,
    )).rejects.toThrow();
    expect(d.scaleMapsOf).not.toHaveBeenCalled();
    expect(d.prepareCompensation).not.toHaveBeenCalled();
  });

  async function v3Envelope(entries: Awaited<ReturnType<typeof loadedEntries>>): Promise<GateLabHostWorkspaceEnvelope> {
    const { workspace } = await readHostedRestore(legacy, dataset(), entries);
    const { migrateWorkspaceV2ToV3 } = await import("../engine/workspaceV3");
    const v3 = migrateWorkspaceV2ToV3(workspace as never);
    return { contractVersion: 1, datasetId: "sce", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: JSON.stringify(v3) };
  }

  it("prepares the compensated layers of a version 3 workspace and hands back their install, uncalled", async () => {
    const entries = await loadedEntries();
    const install = vi.fn();
    const d = deps(vi.fn(async () => install));
    const plan = await prepareHostedRestore(await v3Envelope(entries), dataset(), entries, counts, d);
    expect(plan.read.workspace.version).toBe(3);
    expect(d.prepareCompensation).toHaveBeenCalledTimes(1);
    expect(d.prepareCompensation).toHaveBeenCalledWith(plan.read.workspace, entries, expect.any(Function));
    expect(plan.compensation).toEqual({ kind: "restored", commit: install, keptAside: new Map(), notInstalled: [] });
    expect(install).not.toHaveBeenCalled();
  });

  it("keeps aside, with the reason, a layer the prepare leaves out as computed from another assay (H-D2)", async () => {
    const entries = await loadedEntries();
    const install = vi.fn();
    const mismatch = { file: "D1", profile: "N1", outputAssayId: "gatelab_compensated", sourceAssayId: "counts", drawnAssayId: "compcounts" };
    const d = deps(vi.fn(async (_workspace: unknown, _entries: unknown, onSourceMismatch: (m: typeof mismatch, entry: unknown) => void) => {
      onSourceMismatch(mismatch, entries[0]);
      return install;
    }) as never);
    const plan = await prepareHostedRestore(await v3Envelope(entries), dataset(), entries, counts, d);
    expect(plan.compensation).toEqual({
      kind: "restored",
      commit: install,
      keptAside: new Map([[entries[0].id, (plan.read.workspace as { samples: { assay: unknown }[] }).samples[0].assay]]),
      notInstalled: [mismatch],
    });
    expect(install).not.toHaveBeenCalled();
  });

  it("passes on a refusal from the compensation prepare, with nothing installed", async () => {
    const entries = await loadedEntries();
    const envelope = await v3Envelope(entries);
    const install = vi.fn();
    const refused = vi.fn(async () => {
      throw new Error("The SCE no longer contains the compensated assay for 'P1'.");
    });
    await expect(prepareHostedRestore(envelope, dataset(), entries, counts, deps(refused)))
      .rejects.toThrow("The SCE no longer contains the compensated assay");
    expect(refused).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
  });

  async function atCofactor(envelope: GateLabHostWorkspaceEnvelope, cofactor: number): Promise<GateLabHostWorkspaceEnvelope> {
    const json = JSON.parse(envelope.workspaceJson) as { samples: { cytofCofactor?: number }[] };
    json.samples.forEach((saved) => { saved.cytofCofactor = cofactor; });
    return { ...envelope, workspaceJson: JSON.stringify(json) };
  }

  // H-D1: a CyTOF layer is bound to the cofactor it was applied at, and its identity is checked
  // against the sample's cofactor; the hosted open built the sample at 5 and never set the saved one.
  it("sets each sample's saved arcsinh cofactor before the compensation prepare reads it", async () => {
    const entries = await loadedEntries();
    const envelope = await atCofactor(await v3Envelope(entries), 10);
    let seen: number[] = [];
    const d = deps(vi.fn(async () => { seen = entries.map(({ sample }) => sample.arcsinhCofactor); return undefined; }));
    const plan = await prepareHostedRestore(envelope, dataset(), entries, counts, d);
    expect(plan.read.workspace.samples.map(({ cytofCofactor }) => cytofCofactor)).toEqual([10, 10]);
    expect(seen).toEqual([10, 10]);
    expect(entries.map(({ sample }) => sample.arcsinhCofactor)).toEqual([10, 10]);
  });

  it("puts the cofactors back when a later step refuses", async () => {
    const entries = await loadedEntries();
    const envelope = await atCofactor(await v3Envelope(entries), 10);
    const refused = vi.fn(async () => { throw new Error("Saved compensation identity changed for 'D1'."); });
    await expect(prepareHostedRestore(envelope, dataset(), entries, counts, deps(refused))).rejects.toThrow("identity changed");
    expect(entries.map(({ sample }) => sample.arcsinhCofactor)).toEqual([5, 5]);
  });

  it("leaves a sample drawn as stored on the host's arcsinh cofactor", async () => {
    const exprs = { id: "exprs", label: "exprs", role: "transformed" as const, coordinateSpace: "display" as const, revision: 0, encoding: "channel-major-float32-le" as const, displayCofactor: 5, displayCofactorStated: true };
    const withExprs = dataset({ assays: [...dataset().assays, exprs], defaultAssayId: "exprs" });
    const loaded = await openHostedDataset(hostOf([withExprs], null), new AbortController().signal, { onDataset: vi.fn(), onOpenWarning: vi.fn() }, t);
    expect(loaded.drawnAssay.id).toBe("exprs");
    const entries = hostedEntriesOf(loaded.hostedSamples);
    const envelope = await atCofactor(await v3Envelope(await loadedEntries()), 10);
    await prepareHostedRestore(envelope, withExprs, entries, exprs, deps());
    expect(entries.map(({ sample }) => sample.arcsinhCofactor)).toEqual([5, 5]);
  });

  it("carries the bindings, and prepares nothing, when the assay is drawn as stored", async () => {
    const entries = await loadedEntries();
    const envelope = await v3Envelope(entries);
    const d = deps();
    const display = { ...counts, id: "exprs", coordinateSpace: "display" as const };
    const plan = await prepareHostedRestore(envelope, dataset(), entries, display, d);
    expect(plan.compensation.kind).toBe("carried");
    expect(d.prepareCompensation).not.toHaveBeenCalled();
  });
});
