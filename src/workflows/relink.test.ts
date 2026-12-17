// The relink of a linked workspace's FCS files without the app (App.tsx split, PR 8a): the open
// samples, the remembered handles, the pickers and the relink dialog's state are fakes, and the
// files are synthetic FCS written here (D1, D2, D3; batches B1 and B2 by $BTIM).

import { describe, expect, it, vi } from "vitest";
import { readFcsFileKeywords, readFcsKeywords } from "../engine/fcs";
import { writeFcs } from "../engine/fcsExport";
import { identityKeywords } from "../engine/fileIdentity";
import type { PickedFileSource } from "../engine/fsAccess";
import type { WorkspaceFcsRequirement } from "../engine/workspaceRelink";
import { readFileBytes } from "../readFileBytes";
import {
  cancelPendingWorkspaceRelink,
  choosePendingWorkspaceRelinkFolder,
  requestReferenceFcsFolder,
  resolveKnownReferenceFcs,
  resolveReferenceFcsFolder,
  takeWorkspaceRelinkOverride,
  type OpenSample,
  type PendingWorkspaceRelink,
  type RelinkIo,
  type ResolvedReferenceFcs,
  type WorkspaceRelinkOverride,
} from "./relink";

/** A small FCS whose acquisition the test chooses by its begin time. */
function fcs(btim: string): Uint8Array<ArrayBuffer> {
  const bytes = writeFcs([[1000, 1010, 1020], [100, 150, 200]], [{ name: "FSC-A", desc: "" }, { name: "FL1-A", desc: "CD3" }], {
    keywords: [["$DATE", "01-JAN-2026"], ["$BTIM", btim], ["$ETIM", "23:59:00"]],
  });
  return new Uint8Array(bytes);
}

const B1 = "09:00:00";
const B2 = "15:00:00";

function keywordsOf(bytes: Uint8Array): Record<string, string> {
  return readFcsKeywords(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)!;
}

function requirement(fileName: string, bytes: Uint8Array | null, dataPath = `data/${fileName}`): WorkspaceFcsRequirement {
  return { dataPath, fileName, ...(bytes ? { identity: identityKeywords(keywordsOf(bytes)) } : {}) };
}

function openSample(id: string, name: string, bytes: Uint8Array): OpenSample {
  return { id, name, sample: { fcs: { keywords: keywordsOf(bytes) } }, fcsSource: bytes, handle: null };
}

function picked(relativePath: string, bytes: Uint8Array): PickedFileSource {
  const name = relativePath.split("/").pop()!;
  const file = new File([bytes as BlobPart], name);
  return { handle: { name } as FileSystemFileHandle, file, name, relativePath };
}

/** A relink io over fakes; the dialog state is read as a render would read it, when a function starts. */
function fakeIo(overrides: Partial<RelinkIo> = {}) {
  const state = {
    pending: null as PendingWorkspaceRelink | null,
    override: null as WorkspaceRelinkOverride | null,
    scanning: false,
    error: null as string | null,
    note: null as string | null,
    messages: [] as (string | null)[],
  };
  const io: RelinkIo = {
    samples: [],
    readFcsSource: vi.fn(async (_name: string, source) => source as Uint8Array),
    recallHandle: vi.fn(async () => null),
    readFromHandleIfPermitted: vi.fn(async () => null),
    readPickedFile: vi.fn(async () => { throw new Error("no file"); }),
    readFileBytes,
    readFcsFileKeywords,
    supportsDirectoryAccess: () => true,
    supportsFileSystemAccess: () => true,
    pickDirectoryFiles: vi.fn(async () => null),
    pickFiles: vi.fn(async () => null),
    pickFilesWithChooser: vi.fn(async () => null),
    setImportMsg: (message) => { state.messages.push(message); },
    get pendingWorkspaceRelink() { return state.pending; },
    get workspaceRelinkOverride() { return state.override; },
    get workspaceRelinkScanning() { return state.scanning; },
    setPendingWorkspaceRelink: (pending) => { state.pending = pending; },
    setWorkspaceRelinkOverride: (override) => { state.override = override; },
    setWorkspaceRelinkError: (error) => { state.error = error; },
    setWorkspaceRelinkNote: (note) => { state.note = note; },
    setWorkspaceRelinkScanning: (scanning) => { state.scanning = scanning; },
    workspaceRelinkResolverRef: { current: null },
    relinkedByChoiceRef: { current: [] },
    relinkedUnconfirmedRef: { current: [] },
    ...overrides,
  };
  return { io, state };
}

describe("resolveKnownReferenceFcs", () => {
  it("gives two declarations of one name each its own open file (PERS-3)", async () => {
    const d1b1 = fcs(B1);
    const d1b2 = fcs(B2);
    // B2's file was opened first, so a match by name alone would give it to both declarations.
    const { io } = fakeIo({ samples: [openSample("open-b2", "D1.fcs", d1b2), openSample("open-b1", "D1.fcs", d1b1)] });
    const first = requirement("D1.fcs", d1b1, "B1/D1.fcs");
    const second = requirement("D1.fcs", d1b2, "B2/D1.fcs");
    const taken = new Set<string>();
    const forFirst = await resolveKnownReferenceFcs(io, first, true, taken);
    expect(forFirst?.openId).toBe("open-b1");
    taken.add(forFirst!.openId!);
    const forSecond = await resolveKnownReferenceFcs(io, second, true, taken);
    expect(forSecond?.openId).toBe("open-b2");
    expect(forFirst?.bytes).toBe(d1b1);
    expect(forSecond?.bytes).toBe(d1b2);
  });

  it("does not take an open file of the name that records another acquisition", async () => {
    const { io } = fakeIo({ samples: [openSample("open-d2", "D2.fcs", fcs(B2))] });
    expect(await resolveKnownReferenceFcs(io, requirement("D2.fcs", fcs(B1)))).toBeNull();
    expect(io.recallHandle).toHaveBeenCalledWith("fcs:D2.fcs");
  });

  it("takes a remembered handle only when the browser has already granted it and it is the acquisition", async () => {
    const d3 = fcs(B1);
    const handle = { name: "D3.fcs" } as FileSystemFileHandle;
    const { io } = fakeIo({
      recallHandle: vi.fn(async () => handle),
      readFromHandleIfPermitted: vi.fn(async () => ({ bytes: d3, name: "D3.fcs" })),
    });
    const found = await resolveKnownReferenceFcs(io, requirement("D3.fcs", d3));
    expect(found?.bytes).toBe(d3);
    expect(found?.handle).toBe(handle);
    expect(io.readFromHandleIfPermitted).toHaveBeenCalledTimes(1);
    expect(await resolveKnownReferenceFcs(io, requirement("D3.fcs", fcs(B2)))).toBeNull();
    const notGranted = fakeIo({ recallHandle: vi.fn(async () => handle) }).io;
    expect(await resolveKnownReferenceFcs(notGranted, requirement("D3.fcs", d3))).toBeNull();
  });
});

describe("resolveReferenceFcsFolder", () => {
  it("resolves every declaration from one folder, by name and acquisition, with the cell images beside", async () => {
    const d1 = fcs(B1);
    const d2 = fcs(B2);
    const cvw = picked("D1.cvw", new Uint8Array([1, 2, 3]));
    const { io, state } = fakeIo({
      pickDirectoryFiles: vi.fn(async () => ({ handle: {} as FileSystemDirectoryHandle, name: "run1", files: [picked("D1.fcs", d1), cvw, picked("sub/D2.fcs", d2)] })),
    });
    const requirements = [requirement("D1.fcs", d1), requirement("D2.fcs", d2)];
    const outcome = await resolveReferenceFcsFolder(io, requirements, null, "folder", new Map());
    expect(outcome?.status).toBe("complete");
    const resolved = outcome?.status === "complete" ? outcome.resolved : new Map<string, ResolvedReferenceFcs>();
    expect(resolved.get("data/D1.fcs")?.sourcePath).toBe("run1/D1.fcs");
    expect(resolved.get("data/D2.fcs")?.sourcePath).toBe("run1/sub/D2.fcs");
    expect([...resolved.get("data/D1.fcs")!.bytes]).toEqual([...d1]);
    expect(resolved.get("data/D1.fcs")?.images).toBe(cvw);
    expect(resolved.get("data/D2.fcs")?.images).toBeUndefined();
    expect(state.override).toBeNull();
    expect(io.pickDirectoryFiles).toHaveBeenCalledWith([".fcs", ".cvw"], {});
  });

  it("keeps what one folder found and says what is still to find", async () => {
    const d1 = fcs(B1);
    const { io } = fakeIo({
      pickDirectoryFiles: vi.fn(async () => ({ handle: {} as FileSystemDirectoryHandle, name: "run1", files: [picked("D1.fcs", d1)] })),
    });
    const requirements = [requirement("D1.fcs", d1), requirement("D3.fcs", fcs(B2))];
    const outcome = await resolveReferenceFcsFolder(io, requirements, null, "folder", new Map());
    expect(outcome?.status).toBe("partial");
    if (outcome?.status !== "partial") return;
    expect([...outcome.found.keys()]).toEqual(["data/D1.fcs"]);
    expect(outcome.note).toBe('1 of 2 found in "run1"; 1 still to find: D3.fcs. Choose another folder, or the files themselves.');
    expect(outcome.error).toBeNull();
  });

  it("offers a same-named file of another acquisition only as an explicit choice", async () => {
    const d2 = fcs(B1);
    const { io, state } = fakeIo({
      pickDirectoryFiles: vi.fn(async () => ({ handle: {} as FileSystemDirectoryHandle, name: "run1", files: [picked("D2.fcs", fcs(B2))] })),
    });
    const outcome = await resolveReferenceFcsFolder(io, [requirement("D2.fcs", d2)], null, "folder", new Map());
    expect(outcome?.status).toBe("partial");
    expect(outcome?.status === "partial" ? outcome.error : null).toMatch(/^Another acquisition: .*No workspace data were changed\.$/);
    expect(state.override?.byChoice).toEqual([{ fileName: "D2.fcs", path: "run1/D2.fcs" }]);
  });

  it("uses the file picker where the browser cannot pick folders, and the plain chooser where it has no handles", async () => {
    const d1 = fcs(B1);
    const withFiles = fakeIo({ supportsDirectoryAccess: () => false, pickFiles: vi.fn(async () => [picked("D1.fcs", d1)]) });
    expect((await resolveReferenceFcsFolder(withFiles.io, [requirement("D1.fcs", d1)], null, "folder", new Map()))?.status).toBe("complete");
    expect(withFiles.io.pickDirectoryFiles).not.toHaveBeenCalled();
    const chooser = fakeIo({
      supportsDirectoryAccess: () => false,
      supportsFileSystemAccess: () => false,
      pickFilesWithChooser: vi.fn(async () => [picked("D1.fcs", d1)]),
    });
    const outcome = await resolveReferenceFcsFolder(chooser.io, [requirement("D1.fcs", d1)], null, "folder", new Map());
    expect(outcome?.status === "complete" ? outcome.resolved.get("data/D1.fcs")?.sourcePath : null).toBe("D1.fcs");
  });

  it("answers null when the picker is dismissed", async () => {
    const { io } = fakeIo();
    expect(await resolveReferenceFcsFolder(io, [requirement("D1.fcs", fcs(B1))], null, "folder", new Map())).toBeNull();
  });
});

describe("the relink dialog", () => {
  it("answers the open with the files found once a folder completes", async () => {
    const d1 = fcs(B1);
    const { io, state } = fakeIo({
      pickDirectoryFiles: vi.fn(async () => ({ handle: {} as FileSystemDirectoryHandle, name: "run1", files: [picked("D1.fcs", d1)] })),
    });
    const answer = requestReferenceFcsFolder(io, [requirement("D1.fcs", d1)], null);
    expect(state.pending?.requirements).toHaveLength(1);
    await expect(requestReferenceFcsFolder(io, [], null)).rejects.toThrow("Another workspace relink request is already open.");
    await choosePendingWorkspaceRelinkFolder(io);
    const resolved = await answer;
    expect(resolved?.get("data/D1.fcs")?.sourcePath).toBe("run1/D1.fcs");
    expect(state.pending).toBeNull();
    expect(state.scanning).toBe(false);
    expect(io.workspaceRelinkResolverRef.current).toBeNull();
  });

  it("keeps the dialog open over an incomplete folder, with what is still to find", async () => {
    const d1 = fcs(B1);
    const { io, state } = fakeIo({
      pickDirectoryFiles: vi.fn(async () => ({ handle: {} as FileSystemDirectoryHandle, name: "run1", files: [picked("D1.fcs", d1)] })),
    });
    void requestReferenceFcsFolder(io, [requirement("D1.fcs", d1), requirement("D3.fcs", fcs(B2))], null);
    await choosePendingWorkspaceRelinkFolder(io);
    expect([...state.pending!.found.keys()]).toEqual(["data/D1.fcs"]);
    expect(state.note).toMatch(/^1 of 2 found in "run1"; 1 still to find: D3\.fcs\./);
    expect(state.messages.at(-1)).toBe("Selected FCS location was incomplete · choose another folder");
    expect(io.workspaceRelinkResolverRef.current).not.toBeNull();
  });

  it("answers null when cancelled", async () => {
    const { io, state } = fakeIo();
    const answer = requestReferenceFcsFolder(io, [requirement("D1.fcs", fcs(B1))], null);
    cancelPendingWorkspaceRelink(io);
    expect(await answer).toBeNull();
    expect(state.pending).toBeNull();
  });

  it("relinks the other acquisition only when chosen, and records the choice", async () => {
    const { io, state } = fakeIo({
      pickDirectoryFiles: vi.fn(async () => ({ handle: {} as FileSystemDirectoryHandle, name: "run1", files: [picked("D2.fcs", fcs(B2))] })),
    });
    const answer = requestReferenceFcsFolder(io, [requirement("D2.fcs", fcs(B1))], null);
    await choosePendingWorkspaceRelinkFolder(io);
    expect(state.pending).not.toBeNull();
    expect(state.override).not.toBeNull();
    await takeWorkspaceRelinkOverride(io);
    expect((await answer)?.get("data/D2.fcs")?.sourcePath).toBe("run1/D2.fcs");
    expect(io.relinkedByChoiceRef.current).toEqual([{ fileName: "D2.fcs", path: "run1/D2.fcs" }]);
    expect(state.override).toBeNull();
  });
});
