// Opening a workspace file up to its commit, without the app (App.tsx split, PR 8b): the relink,
// the handle store, the checkpoint and the compensation manager are fakes that record when they are
// called, and the FCS files are synthetic, written here (D1, D2, D3; batches B1 and B2 by $BTIM).

import { describe, expect, it, vi } from "vitest";
import { parseFcs, readFcsKeywords } from "../engine/fcs";
import { writeFcs } from "../engine/fcsExport";
import { identityKeywords } from "../engine/fileIdentity";
import { Sample } from "../engine/sample";
import type { WorkspaceEnvelope } from "../engine/workspace";
import type { WorkspaceFcsRequirement } from "../engine/workspaceRelink";
import { migrateWorkspaceV2ToV3 } from "../engine/workspaceV3";
import { prepareOpenedWorkspace, type OpenedEntry, type OpenWorkspaceIo } from "./openWorkspace";
import type { ResolvedReferenceFcs } from "./relink";

const B1 = "09:00:00";
const B2 = "15:00:00";

function fcs(btim: string): Uint8Array {
  return writeFcs([[1000, 1010, 1020], [100, 150, 200], [50, 70, 90]], [
    { name: "FSC-A", desc: "" },
    { name: "FL1-A", desc: "CD3" },
    { name: "FL2-A", desc: "CD4" },
  ], { keywords: [["$DATE", "01-JAN-2026"], ["$BTIM", btim], ["$ETIM", "23:59:00"]] });
}

function identityOf(bytes: Uint8Array) {
  return identityKeywords(readFcsKeywords(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer));
}

interface Declared { sampleId: string; fileName: string; dataPath: string; identity?: ReturnType<typeof identityOf> }

/** A version 2 workspace declaring `declared`, gated on CD3 and CD4. */
function workspace(declared: readonly Declared[]): Record<string, unknown> {
  return {
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "ws-saved",
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    samples: declared.map((d) => ({ ...d, logicleW: {}, compensationOn: false, metadata: { group: "treated" } })),
    activeSample: 0,
    gating: {
      gates: {
        g1: { gate_id: "g1", name: "CD4_positive", gate_type: "rectangle", x_channel: "FL1-A", y_channel: "FL2-A", vertices: [[0, 60], [200, 100]], color: "#000000", label_offset: null },
      },
      gate_order: ["g1"],
      populations: {
        root: { population_id: "root", name: "All Events", gate_refs: [], gate_logic: "and", parent_id: null, children: ["p1"], event_count: null, percent_of_parent: 100 },
        p1: { population_id: "p1", name: "CD4_positive", gate_refs: [{ gate_id: "g1", include: true }], gate_logic: "and", parent_id: "root", children: [], event_count: null, percent_of_parent: null },
      },
      root_population_id: "root",
      active_population_id: "root",
      selected_gate_id: null,
    },
    scales: { globalScales: {} },
    display: { xChannel: "FL1-A", yChannel: "FL2-A", mode: "dots", maxEvents: 50000, contourThreshold: 5 },
  };
}

function declaration(fileName: string, index: number, bytes?: Uint8Array): Declared {
  return { sampleId: `file-${index}`, fileName, dataPath: `data/${index}_${fileName}`, ...(bytes ? { identity: identityOf(bytes) } : {}) };
}

function envelope(raw: Record<string, unknown>, fcsByPath: Record<string, Uint8Array> | null = null): WorkspaceEnvelope {
  return { raw, fcsByPath, storage: fcsByPath ? "bundle" : "reference", portableAssays: null } as WorkspaceEnvelope;
}

type Entry = OpenedEntry & { sourcePath?: string };

/** Fakes for everything the open reads and changes outside itself; `log` records the order of the calls that change something. */
function fakeIo(overrides: Partial<OpenWorkspaceIo<Entry>> = {}) {
  const log: string[] = [];
  let pending: ReadonlySet<string> = new Set(["before"]);
  const io: OpenWorkspaceIo<Entry> = {
    resolveKnownReferenceFcs: vi.fn(async () => null),
    requestReferenceFcsFolder: vi.fn(async () => null),
    relinkedByChoiceRef: { current: [{ fileName: "stale", path: "stale" }] },
    relinkedUnconfirmedRef: { current: [{ fileName: "stale" }] },
    createEntry: vi.fn((bytes: Uint8Array, name: string, handle: FileSystemFileHandle | null, sourcePath?: string, persistedId?: string, _dataSet?: number, onDisk?: File): Entry => ({
      id: persistedId ?? `new-${name}`,
      name,
      sample: new Sample(parseFcs(bytes.slice().buffer)),
      fcsSource: onDisk ?? bytes,
      handle,
      ...(sourcePath ? { sourcePath } : {}),
    })),
    rememberHandle: vi.fn(async () => undefined),
    recallHandle: vi.fn(async () => null),
    recallDirectoryHandle: vi.fn(async () => null),
    ensurePermission: vi.fn(async () => false),
    compensationPendingRef: {
      get current() { return pending; },
      set current(value) { log.push("pending"); pending = value; },
    },
    checkpointCurrentWorkspace: vi.fn(async () => { log.push("checkpoint"); }),
    makeWorkspaceId: () => "ws-new",
    compensationManagerRef: { current: { resetWorkspace: vi.fn((id: string) => { log.push(`reset ${id}`); }) } },
    storedAssaysRef: { current: { retainProfiles: vi.fn(async () => { log.push("retain"); }), addBundle: vi.fn() } },
    readEntriesBytes: vi.fn(async () => []),
    compensationApplyGuardRef: { current: false },
    compensationRestoreCancelledRef: { current: false },
    setCompensationApplyStatus: vi.fn(),
    setStatusLine: vi.fn(),
    fcsDigestsRef: { current: new WeakMap() },
    keepsNothingLocal: () => false,
    writeCachedCompensatedAssay: vi.fn(async () => "unavailable"),
    restoreSavedWorkspaceCompensation: vi.fn(async () => { log.push("restore compensation"); }),
    rememberInstalledLayers: vi.fn(async () => undefined),
    ...overrides,
  };
  return { io, log, pending: () => pending };
}

describe("prepareOpenedWorkspace", () => {
  it("asks once for every file it cannot find, after looking for each without asking", async () => {
    const d1 = fcs(B1);
    const d2 = fcs(B1);
    const d3 = fcs(B2);
    const declared = [declaration("D1.fcs", 0, d1), declaration("D2.fcs", 1, d2), declaration("D3.fcs", 2, d3)];
    let notesWhenAsked: unknown[] = [];
    const { io, log } = fakeIo({
      resolveKnownReferenceFcs: vi.fn(async (requirement: WorkspaceFcsRequirement) =>
        requirement.fileName === "D1.fcs" ? { bytes: d1, handle: null, openId: "open-d1" } : null),
      requestReferenceFcsFolder: vi.fn(async (requirements: readonly WorkspaceFcsRequirement[]) => {
        log.push("ask");
        notesWhenAsked = [...io.relinkedByChoiceRef.current, ...io.relinkedUnconfirmedRef.current];
        return new Map<string, ResolvedReferenceFcs>(requirements.map((r) => [r.dataPath, { bytes: r.fileName === "D2.fcs" ? d2 : d3, handle: null, sourcePath: `run1/${r.fileName}` }]));
      }),
    });
    const wsH = { name: "experiment.gatelab" } as FileSystemFileHandle;
    const prepared = await prepareOpenedWorkspace(envelope(workspace(declared)), io, {}, { wsH });
    expect(io.resolveKnownReferenceFcs).toHaveBeenCalledTimes(3);
    expect(io.requestReferenceFcsFolder).toHaveBeenCalledTimes(1);
    expect(vi.mocked(io.requestReferenceFcsFolder).mock.calls[0][0].map((r) => r.fileName)).toEqual(["D2.fcs", "D3.fcs"]);
    expect(vi.mocked(io.requestReferenceFcsFolder).mock.calls[0][1]).toBe(wsH);
    expect(notesWhenAsked).toEqual([]);
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") return;
    expect(prepared.entries.map((e) => [e.id, e.name, e.sourcePath])).toEqual([
      ["file-0", "D1.fcs", undefined], ["file-1", "D2.fcs", "run1/D2.fcs"], ["file-2", "D3.fcs", "run1/D3.fcs"],
    ]);
    expect(prepared.nextMetadata).toEqual({ "file-0": { group: "treated" }, "file-1": { group: "treated" }, "file-2": { group: "treated" } });
    expect(prepared.nextWorkspaceId).toBe("ws-saved");
    expect(prepared.storage).toBe("reference");
    // The checkpoint and the compensation manager change only after every file is in hand.
    expect(log).toEqual(["ask", "pending", "checkpoint", "reset ws-saved"]);
  });

  it("changes nothing when the relink is cancelled", async () => {
    const { io, log, pending } = fakeIo();
    const prepared = await prepareOpenedWorkspace(envelope(workspace([declaration("D1.fcs", 0, fcs(B1))])), io, {}, { wsH: null });
    expect(prepared).toEqual({ kind: "cancelled" });
    expect(io.requestReferenceFcsFolder).toHaveBeenCalledTimes(1);
    expect(io.createEntry).not.toHaveBeenCalled();
    expect(io.checkpointCurrentWorkspace).not.toHaveBeenCalled();
    expect(log).toEqual([]);
    expect([...pending()]).toEqual(["before"]);
  });

  it("refuses a file it cannot read before the checkpoint, and says the workspace was not changed", async () => {
    const declared = [declaration("D1.fcs", 0), declaration("D2.fcs", 1)];
    const { io, log } = fakeIo();
    const prepared = await prepareOpenedWorkspace(
      envelope(workspace(declared), { "data/0_D1.fcs": fcs(B1), "data/1_D2.fcs": new Uint8Array([1, 2, 3, 4]) }),
      io, {}, { wsH: null },
    );
    expect(prepared.kind).toBe("refused");
    if (prepared.kind !== "refused") return;
    expect(String((prepared.cause as Error).message)).toMatch(/^Could not read D2\.fcs: .*The current workspace was not changed\.$/);
    expect(prepared.compensationWorkspaceReset).toBe(false);
    expect(io.requestReferenceFcsFolder).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("opens a version 2 workspace saved compensated whose file has a matrix it cannot be compensated with, uncompensated, with a one-line notice naming the file and the reason (C-D3)", async () => {
    const bytes = writeFcs([[1000, 1010, 1020], [100, 150, 200], [50, 70, 90]], [
      { name: "FSC-A", desc: "" }, { name: "FL1-A", desc: "CD3" }, { name: "FL2-A", desc: "CD4" },
    ], { keywords: [["$DATE", "01-JAN-2026"], ["$BTIM", B1], ["$ETIM", "23:59:00"], ["$SPILLOVER", "2,FL1-A,FL2-A,1,0.1,0.05,1"]] });
    const raw = workspace([declaration("D1.fcs", 0)]);
    // Saved compensated, the file now read as CyTOF: its flow matrix does not apply.
    (raw.samples as Record<string, unknown>[])[0] = { ...(raw.samples as Record<string, unknown>[])[0], compensationOn: true, instrumentMode: "cytof" };
    const { io, log, pending } = fakeIo();
    const prepared = await prepareOpenedWorkspace(envelope(raw, { "data/0_D1.fcs": bytes }), io, {}, { wsH: null });
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") return;
    // David, 2026-12-16 (decision 5): opened, the file left uncompensated, said in one line.
    expect(prepared.dataSetNotes).toEqual([
      "D1.fcs was saved compensated and opens uncompensated, so its gates count the stored values: " +
        "The spillover matrix applies to flow data, and this file is read as CyTOF (chosen by hand), so it was not compensated.",
    ]);
    const [entry] = prepared.entries;
    expect(entry.sample.compensationEnabled).toBe(false);
    expect(entry.sample.activeLayer).toBe("original");
    // Not pending a matrix: it has one, which does not apply.
    expect(prepared.pendingCompensation).toEqual([]);
    expect([...pending()]).toEqual([]);
    expect(log).toEqual(["pending", "checkpoint", "reset ws-saved"]);
  });

  it("refuses a lab Drive open whose files do not include a declaration", async () => {
    const declared = [declaration("D1.fcs", 0), declaration("D3.fcs", 1)];
    const { io, log } = fakeIo();
    const preResolved = new Map<string, ResolvedReferenceFcs>([["data/0_D1.fcs", { bytes: fcs(B1), handle: null }]]);
    const prepared = await prepareOpenedWorkspace(envelope(workspace(declared)), io, { preResolved }, { wsH: null });
    expect(prepared.kind === "refused" && (prepared.cause as Error).message).toBe("GateLab could not resolve D3.fcs. The current workspace was not changed.");
    expect(io.resolveKnownReferenceFcs).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("gives two declarations of one name each its own loaded file (PERS-3)", async () => {
    const b1 = fcs(B1);
    const b2 = fcs(B2);
    const declared = [declaration("D1.fcs", 0, b1), declaration("D1.fcs", 1, b2)];
    const open = [{ id: "open-b2", bytes: b2 }, { id: "open-b1", bytes: b1 }];
    const takenAtCall: string[][] = [];
    const { io } = fakeIo({
      resolveKnownReferenceFcs: vi.fn(async (requirement: WorkspaceFcsRequirement, duplicate?: boolean, taken?: ReadonlySet<string>) => {
        takenAtCall.push([...(taken ?? [])]);
        expect(duplicate).toBe(true);
        const hit = open.find((o) => !taken?.has(o.id) && identityOf(o.bytes).$BTIM === requirement.identity?.$BTIM);
        return hit ? { bytes: hit.bytes, handle: null, openId: hit.id } : null;
      }),
    });
    const prepared = await prepareOpenedWorkspace(envelope(workspace(declared)), io, {}, { wsH: null });
    expect(takenAtCall).toEqual([[], ["open-b1"]]);
    expect(io.requestReferenceFcsFolder).not.toHaveBeenCalled();
    expect(prepared.kind === "prepared" && prepared.entries.map((e) => e.sample.fcs.keywords.$BTIM)).toEqual([B1, B2]);
  });

  it("rebuilds each declaration from its own bytes on Revert, keeping that sample's file on disk", async () => {
    const b1 = fcs(B1);
    const b2 = fcs(B2);
    const declared = [declaration("D1.fcs", 0, b1), declaration("D1.fcs", 1, b2)];
    const onDiskB1 = new File([b1 as BlobPart], "D1.fcs");
    const onDiskB2 = new File([b2 as BlobPart], "D1.fcs");
    const loadedB1 = { id: "file-0", name: "D1.fcs", sample: new Sample(parseFcs(b1.slice().buffer)), fcsSource: onDiskB1, handle: null } as Entry;
    const loadedB2 = { id: "file-1", name: "D1.fcs", sample: new Sample(parseFcs(b2.slice().buffer)), fcsSource: onDiskB2, handle: null } as Entry;
    const { io } = fakeIo();
    const prepared = await prepareOpenedWorkspace(
      envelope(workspace(declared), { "data/0_D1.fcs": b1, "data/1_D1.fcs": b2 }),
      io,
      { reopened: new Map([[b1, loadedB1], [b2, loadedB2]]) },
      { wsH: null },
    );
    expect(prepared.kind === "prepared" && prepared.entries.map((e) => [e.id, e.sample.fcs.keywords.$BTIM, e.fcsSource])).toEqual([
      ["file-0", B1, onDiskB1],
      ["file-1", B2, onDiskB2],
    ]);
    expect(io.resolveKnownReferenceFcs).not.toHaveBeenCalled();
  });

  it("restores a version 3 workspace's compensation after the checkpoint, and says when a refusal comes after the reset", async () => {
    const d1 = fcs(B1);
    const v3 = migrateWorkspaceV2ToV3(workspace([declaration("D1.fcs", 0)]) as never) as unknown as Record<string, unknown>;
    const ok = fakeIo();
    const prepared = await prepareOpenedWorkspace(envelope(v3, { "data/0_D1.fcs": d1 }), ok.io, {}, { wsH: null });
    expect(prepared.kind).toBe("prepared");
    expect(ok.log).toEqual(["pending", "checkpoint", "reset ws-saved", "retain", "restore compensation"]);
    expect(ok.io.rememberInstalledLayers).toHaveBeenCalledTimes(1);

    const failing = fakeIo({
      storedAssaysRef: { current: { retainProfiles: vi.fn(async () => { throw new Error("stored assays unavailable"); }), addBundle: vi.fn() } },
    });
    const refused = await prepareOpenedWorkspace(envelope(v3, { "data/0_D1.fcs": d1 }), failing.io, {}, { wsH: null });
    expect(refused).toMatchObject({ kind: "refused", compensationWorkspaceReset: true });
    expect(failing.io.restoreSavedWorkspaceCompensation).not.toHaveBeenCalled();
  });
});
