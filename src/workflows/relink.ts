/**
 * Finding the FCS files a linked workspace declares (App.tsx split, PR 8a; plan "GateLab —
 * splitting App.tsx, plan (2026-12-15)", section 2, `workflows/openWorkspace.ts`, the relink).
 *
 * A declaration is taken, without asking, from an open sample or a remembered handle when it is the
 * acquisition the workspace was saved with; the rest are asked for together in the relink dialog,
 * one folder or set of files at a time. The file system and permission calls, the pickers and the
 * dialog's state and setters are passed in (`RelinkIo`): App passes its own, so these run as they
 * did inside App, and a test passes fakes. The dialog itself stays in App.
 */
import { extractNamedFcsDataSet, parseFcsDataSetFileName, readFcsKeywords } from "../engine/fcs";
import { compareIdentity, describeContradiction, identityKeywords } from "../engine/fileIdentity";
import { fileFitsDeclaration, sameNameIgnoringCase } from "../identity/identity";
import type { PickedDirectory, PickedFileSource, PickFileOptions } from "../engine/fsAccess";
import { pairSidecars } from "../engine/sidecarNames";
import { describeRequirement, planWorkspaceFcsRelink, type WorkspaceFcsRequirement } from "../engine/workspaceRelink";
import type { FcsSource } from "../fcsSource";

export const FCS_WITH_IMAGES_ACCEPT = { "application/octet-stream": [".fcs", ".cvw"] };

export interface ResolvedReferenceFcs {
  bytes: Uint8Array;
  /** The file on disk `bytes` were read from, which the sample keeps in their place; none for a data set cut out of a file. */
  file?: File;
  handle: FileSystemFileHandle | null;
  sourcePath?: string;
  /** For a data set of a multi-data-set file, in the lab build: the whole file it was taken from. */
  dataSetFile?: Uint8Array;
  /** The open sample it was taken from, when it was. */
  openId?: string;
  /** The waveform file found beside it, when the folder or files chosen held one. */
  images?: PickedFileSource;
}

export interface PendingWorkspaceRelink {
  requirements: readonly WorkspaceFcsRequirement[];
  workspaceHandle: FileSystemFileHandle | null;
  /**
   * Files matched by the folders or files chosen so far, by the requirement's data path: the
   * files of a workspace can sit in several folders, chosen one after another.
   */
  found: ReadonlyMap<string, RelinkedSource>;
}

/** A file chosen for a workspace entry, with where it was chosen from, for the path it is reported at. */
export interface RelinkedSource {
  source: PickedFileSource;
  sourceName: string;
  /** The waveform file beside it in the same choice, when there was one. */
  images?: PickedFileSource;
}

/** A declaration and the file chosen for it. */
export interface RelinkTake {
  requirement: WorkspaceFcsRequirement;
  source: PickedFileSource;
  sourceName: string;
  images?: PickedFileSource;
}

/**
 * After a folder scan whose only problem is same-named files that record other acquisitions:
 * the files it would take, if the user explicitly chooses them anyway.
 */
export interface WorkspaceRelinkOverride {
  take: readonly RelinkTake[];
  byChoice: readonly { fileName: string; path: string }[];
}

/** A file relinked over other files of its name that the identity it was saved with does not confirm. */
export interface RelinkedUnconfirmed {
  fileName: string;
  path: string;
  agree: readonly string[];
  setAside: readonly string[];
}

/** An open sample, as the relink reads it (App's SampleEntry). */
export interface OpenSample {
  id: string;
  name: string;
  sample: { fcs: { keywords: Record<string, string> } };
  fcsSource: FcsSource | null;
  handle: FileSystemFileHandle | null;
  sourcePath?: string;
  dataSetFile?: Uint8Array;
}

/**
 * What the relink reads and changes outside itself. The names are App's: its open samples, the
 * file system and permission calls (engine/fsAccess, fcsSource, readFileBytes), the pickers, and
 * the relink dialog's state, setters and refs as the render that calls has them.
 */
export interface RelinkIo {
  samples: readonly OpenSample[];
  readFcsSource(fileName: string, source: FcsSource): Promise<Uint8Array>;
  recallHandle(key: string): Promise<FileSystemFileHandle | null>;
  readFromHandleIfPermitted(handle: FileSystemFileHandle): Promise<{ bytes: Uint8Array; name: string } | null>;
  readPickedFile(handle: FileSystemFileHandle): Promise<File>;
  readFileBytes(file: Blob): Promise<Uint8Array<ArrayBuffer>>;
  readFcsFileKeywords(file: Blob): Promise<Record<string, string> | null>;
  supportsDirectoryAccess(): boolean;
  supportsFileSystemAccess(): boolean;
  pickDirectoryFiles(extensions: readonly string[], options?: PickFileOptions): Promise<PickedDirectory | null>;
  pickFiles(accept: Record<string, string[]>, description: string, options?: PickFileOptions): Promise<PickedFileSource[] | null>;
  pickFilesWithChooser(accept: readonly string[]): Promise<PickedFileSource[] | null>;
  setImportMsg(message: string | null): void;
  pendingWorkspaceRelink: PendingWorkspaceRelink | null;
  workspaceRelinkOverride: WorkspaceRelinkOverride | null;
  workspaceRelinkScanning: boolean;
  setPendingWorkspaceRelink(pending: PendingWorkspaceRelink | null): void;
  setWorkspaceRelinkOverride(override: WorkspaceRelinkOverride | null): void;
  setWorkspaceRelinkError(error: string | null): void;
  setWorkspaceRelinkNote(note: string | null): void;
  setWorkspaceRelinkScanning(scanning: boolean): void;
  /** The open's wait for the dialog: answered with the files found, or null when cancelled. */
  workspaceRelinkResolverRef: { current: ((resolved: ReadonlyMap<string, ResolvedReferenceFcs> | null) => void) | null };
  /** Files relinked by choice over their recorded acquisition, named in the open's result. */
  relinkedByChoiceRef: { current: readonly { fileName: string; path: string }[] };
  relinkedUnconfirmedRef: { current: readonly RelinkedUnconfirmed[] };
}

/** What finding a declaration among the open samples and remembered handles reads. */
export type KnownFcsIo = Pick<RelinkIo, "samples" | "readFcsSource" | "recallHandle" | "readFromHandleIfPermitted" | "readPickedFile">;
/** What reading the chosen files reads and says. */
export type ReadRelinkedIo = Pick<RelinkIo, "setImportMsg" | "readFileBytes">;
/** What one choice of a folder or of files uses. */
export type FolderRelinkIo = ReadRelinkedIo & Pick<RelinkIo,
  | "supportsDirectoryAccess" | "supportsFileSystemAccess" | "pickDirectoryFiles" | "pickFiles" | "pickFilesWithChooser"
  | "readFcsFileKeywords" | "setWorkspaceRelinkOverride" | "relinkedUnconfirmedRef">;
/** What the relink dialog's buttons use. */
export type RelinkDialogIo = FolderRelinkIo & Pick<RelinkIo,
  | "pendingWorkspaceRelink" | "workspaceRelinkOverride" | "workspaceRelinkScanning" | "setPendingWorkspaceRelink"
  | "setWorkspaceRelinkError" | "setWorkspaceRelinkNote" | "setWorkspaceRelinkScanning" | "workspaceRelinkResolverRef"
  | "relinkedByChoiceRef">;

// Resolve a reference-workspace sample without prompting: an already-open sample of the
// same name → a remembered handle. All unresolved names are handled together below. Either is
// taken only when it is the acquisition the workspace was saved with: the handle is remembered
// by file name, so it is the last file of that name opened anywhere, and an open sample of the
// same name can be another experiment's.
export async function resolveKnownReferenceFcs(
  io: KnownFcsIo,
  requirement: WorkspaceFcsRequirement,
  /** The workspace declares another file of this name: only a confirmed acquisition will do. */
  duplicate = false,
  /** Open samples already taken for another declaration. */
  taken: ReadonlySet<string> = new Set(),
): Promise<ResolvedReferenceFcs | null> {
  const { samples, readFcsSource, recallHandle, readFromHandleIfPermitted } = io;
  const { fileName } = requirement;
  const isIt = (keywords: Record<string, string> | null) => fileFitsDeclaration(requirement.identity, keywords, { duplicate });
  const existing = samples.find((e) => e.name === fileName && !taken.has(e.id) && isIt(e.sample.fcs.keywords));
  if (existing?.fcsSource) {
    // An open file that can no longer be read again is looked for as a file not open.
    const bytes = await readFcsSource(existing.name, existing.fcsSource).catch(() => null);
    if (bytes) {
      return {
        bytes,
        ...(existing.fcsSource instanceof File ? { file: existing.fcsSource } : {}),
        handle: existing.handle,
        ...(existing.sourcePath ? { sourcePath: existing.sourcePath } : {}),
        ...(existing.dataSetFile ? { dataSetFile: existing.dataSetFile } : {}),
        openId: existing.id,
      };
    }
  }
  // One data set of a multi-data-set file is found through the file it came from.
  const dataSet = parseFcsDataSetFileName(fileName);
  const onDisk = dataSet?.fileName ?? fileName;
  const h = await recallHandle("fcs:" + onDisk);
  const readFrom = Date.now();
  const read = h ? await readFromHandleIfPermitted(h) : null;
  if (
    read &&
    read.name.normalize("NFC").toLocaleLowerCase() ===
      onDisk.normalize("NFC").toLocaleLowerCase()
  ) {
    // The acquisition the workspace was saved with is the data set's own, so a data set is
    // compared once it is taken out of the file: the file's first HEADER is its first data set.
    const bytes = dataSet
      ? extractNamedFcsDataSet(read.bytes.slice().buffer, dataSet.index, dataSet.count)
      : read.bytes;
    if (!isIt(readFcsKeywords(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))) return null;
    return dataSet
      ? { bytes, handle: null, ...(__GATELAB_DRIVE__ ? { dataSetFile: read.bytes } : {}) }
      : { bytes, ...(await handleFileAsRead(io, h!, bytes, readFrom)), handle: h };
  }
  return null;
}

/**
 * The file behind a handle, for the sample to keep in place of `bytes`, when it is the file they
 * were read from: of their size, and last changed before the read began (`readFrom`). Otherwise
 * none, and the sample keeps the bytes.
 */
async function handleFileAsRead(io: Pick<RelinkIo, "readPickedFile">, handle: FileSystemFileHandle, bytes: Uint8Array, readFrom: number): Promise<{ file?: File }> {
  const { readPickedFile } = io;
  try {
    const file = await readPickedFile(handle);
    return file.size === bytes.byteLength && file.lastModified <= readFrom ? { file } : {};
  } catch {
    return {};
  }
}

/**
 * One choice of a folder (searched with its subfolders) or of files, matched against the
 * entries not yet found. Complete when every entry has its file; otherwise what was found is
 * kept, so the next choice need only bring the rest -- the files of a workspace can be spread
 * over several folders.
 */
export async function resolveReferenceFcsFolder(
  io: FolderRelinkIo,
  requirements: readonly WorkspaceFcsRequirement[],
  workspaceHandle: FileSystemFileHandle | null,
  mode: "folder" | "files",
  found: ReadonlyMap<string, RelinkedSource>,
): Promise<
  | { status: "complete"; resolved: ReadonlyMap<string, ResolvedReferenceFcs> }
  | { status: "partial"; found: ReadonlyMap<string, RelinkedSource>; note: string; error: string | null }
  | null
> {
  const {
    setImportMsg, supportsDirectoryAccess, pickDirectoryFiles, supportsFileSystemAccess, pickFiles, pickFilesWithChooser,
    readFcsFileKeywords, setWorkspaceRelinkOverride, relinkedUnconfirmedRef,
  } = io;
  const remaining = requirements.filter((requirement) => !found.has(requirement.dataPath));
  if (remaining.length === 0) {
    return { status: "complete", resolved: await readRelinkedFcs(io, requirements.map((requirement) => ({ requirement, ...found.get(requirement.dataPath)! }))) };
  }

  setImportMsg(
    `Linked FCS files unavailable · choose the folder containing the ${remaining.length} required file` +
      `${remaining.length === 1 ? "" : "s"}`,
  );

  let sourceName: string;
  let sources: PickedFileSource[];
  if (mode === "folder" && supportsDirectoryAccess()) {
    const picked = await pickDirectoryFiles([".fcs", ".cvw"], {
      ...(workspaceHandle ? { startIn: workspaceHandle } : {}),
    });
    if (!picked) return null;
    sourceName = picked.name;
    sources = picked.files;
  } else if (supportsFileSystemAccess()) {
    setImportMsg(
      `Select the ${remaining.length} required FCS file${remaining.length === 1 ? "" : "s"}`,
    );
    const picked = await pickFiles(
      FCS_WITH_IMAGES_ACCEPT,
      "FCS files required by this workspace",
      {},
    );
    if (!picked) return null;
    sourceName = "selected files";
    sources = picked;
  } else {
    // A browser that gives GateLab no file handles (Firefox, Safari, the Claude app's pane)
    // still has its ordinary chooser; the files are matched as any others are, and the
    // workspace asks for them again next time it is opened.
    setImportMsg(
      `Select the ${remaining.length} required FCS file${remaining.length === 1 ? "" : "s"}`,
    );
    const picked = await pickFilesWithChooser([".fcs", ".cvw"]);
    if (!picked) return null;
    sourceName = "selected files";
    sources = picked;
  }

  // The waveform files beside the FCS files travel with them; only the FCS files are matched.
  const paired = pairSidecars(sources);
  sources = paired.fcs;

  // The files named like a required one are read for their acquisition keywords, so a
  // same-named file of another experiment is never relinked in its place.
  const identities = new Map<PickedFileSource, ReturnType<typeof identityKeywords>>();
  const named = (name: string) => remaining.some((r) =>
    r.identity && sameNameIgnoringCase(r.fileName, name));
  for (const source of sources) {
    if (!named(source.name)) continue;
    const keywords = await readFcsFileKeywords(source.file);
    if (keywords) identities.set(source, identityKeywords(keywords));
  }
  const plan = planWorkspaceFcsRelink(remaining, sources, (source) => identities.get(source) ?? null);
  setWorkspaceRelinkOverride(null);
  const pathOf = (source: PickedFileSource) =>
    sourceName === "selected files" ? source.relativePath : `${sourceName}/${source.relativePath}`;
  relinkedUnconfirmedRef.current = [
    ...relinkedUnconfirmedRef.current,
    ...plan.unconfirmed.map((u) => ({
      fileName: describeRequirement(u.requirement, requirements), path: pathOf(u.candidate),
      agree: u.agree, setAside: u.setAside.map(pathOf),
    })),
  ];
  const nextFound = new Map(found);
  for (const requirement of remaining) {
    const source = plan.matches.get(requirement.dataPath);
    if (source) {
      const images = paired.sidecarOf.get(source);
      nextFound.set(requirement.dataPath, { source, sourceName, ...(images ? { images } : {}) });
    }
  }
  const taken = [...requirements.flatMap((requirement) => {
    const hit = nextFound.get(requirement.dataPath);
    return hit ? [{ requirement, ...hit }] : [];
  })];
  // Only same-named files of another acquisition stand in the way, one for each: offered, by
  // name, as an explicit choice. Nothing else is ever relinked to them.
  if (!plan.missing.length && !plan.ambiguous.length && plan.mismatched.length &&
      plan.mismatched.every((m) => m.candidates.length === 1)) {
    setWorkspaceRelinkOverride({
      take: [
        ...taken,
        ...plan.mismatched.map((m) => {
          const images = paired.sidecarOf.get(m.candidates[0].candidate);
          return { requirement: m.requirement, source: m.candidates[0].candidate, sourceName, ...(images ? { images } : {}) };
        }),
      ],
      // Named so two declarations of one file name read apart: they read identically.
      byChoice: plan.mismatched.map((m) => ({ fileName: describeRequirement(m.requirement, requirements), path: pathOf(m.candidates[0].candidate) })),
    });
  }
  if (plan.missing.length > 0 || plan.ambiguous.length > 0 || plan.mismatched.length > 0) {
    const details: string[] = [];
    if (plan.mismatched.length > 0) {
      details.push(
        "Another acquisition: " +
          plan.mismatched.map(({ requirement, candidates }) =>
            candidates.map(({ candidate, differ }) =>
              describeContradiction(`the workspace's ${describeRequirement(requirement, requirements)}`, differ, candidate.relativePath)).join("; "),
          ).join("; "),
      );
    }
    if (plan.ambiguous.length > 0) {
      details.push(
        "Ambiguous: " +
          plan.ambiguous.map(({ requirement, candidates }) =>
            `${requirement.fileName} (${candidates.length > 0
              ? candidates.map(({ relativePath }) => relativePath).join(" | ")
              : "duplicate workspace filename"})`
          ).join("; "),
      );
    }
    const stillMissing = requirements.filter((requirement) => !nextFound.has(requirement.dataPath));
    const foundNow = plan.matches.size;
    const where = sourceName === "selected files" ? "the selected files" : `"${sourceName}"`;
    const note = foundNow > 0
      ? `${foundNow} of ${remaining.length} found in ${where}; ${stillMissing.length} still to find: ${stillMissing.map(({ fileName }) => fileName).join(", ")}. Choose another folder, or the files themselves.`
      : `Nothing required was found in ${where}. Still to find: ${stillMissing.map(({ fileName }) => fileName).join(", ")}.`;
    return {
      status: "partial",
      found: nextFound,
      note,
      error: details.length ? `${details.join(". ")}. No workspace data were changed.` : null,
    };
  }

  return { status: "complete", resolved: await readRelinkedFcs(io, taken) };
}

export async function readRelinkedFcs(
  io: ReadRelinkedIo,
  take: readonly { requirement: WorkspaceFcsRequirement; source: PickedFileSource; sourceName: string; images?: PickedFileSource }[],
): Promise<ReadonlyMap<string, ResolvedReferenceFcs>> {
  const { setImportMsg, readFileBytes } = io;
  const resolved = new Map<string, ResolvedReferenceFcs>();
  for (let index = 0; index < take.length; index++) {
    const { requirement, source, sourceName, images } = take[index];
    setImportMsg(
      `Relinking from ${sourceName} · ${index + 1} / ${take.length} · ${requirement.fileName}`,
    );
    const whole = await readFileBytes(source.file);
    const dataSet = parseFcsDataSetFileName(requirement.fileName);
    const bytes = dataSet ? extractNamedFcsDataSet(whole.buffer, dataSet.index, dataSet.count) : whole;
    // A data set's file was matched by name alone, since its saved identity is the data set's
    // own (planWorkspaceFcsRelink); it is compared once the data set is out of the file, as the
    // recalled-handle path above does. A same-named file of another acquisition is refused. (A
    // file chosen by name over its recorded acquisition is never a data set's: the plan offers
    // that choice only for files it compared, and it compares no data set's.)
    if (dataSet && requirement.identity) {
      const keywords = readFcsKeywords(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      const comparison = compareIdentity(requirement.identity, identityKeywords(keywords));
      if (comparison.verdict === "contradicted") {
        throw new Error(
          "Another acquisition: " +
            describeContradiction(`the workspace's ${requirement.fileName}`, comparison.differ, `data set ${dataSet.index + 1} of ${source.relativePath}`) +
            ". No workspace data were changed.",
        );
      }
    }
    resolved.set(requirement.dataPath, {
      bytes,
      ...(dataSet ? {} : { file: source.file }),
      handle: dataSet ? null : source.handle,
      sourcePath: sourceName === "selected files"
        ? source.relativePath
        : `${sourceName}/${source.relativePath}`,
      ...(images ? { images } : {}),
      ...(dataSet && __GATELAB_DRIVE__ ? { dataSetFile: whole } : {}),
    });
  }
  return resolved;
}

/** Relink the files that record another acquisition, because the user chose them by name. */
export async function takeWorkspaceRelinkOverride(io: RelinkDialogIo): Promise<void> {
  const {
    workspaceRelinkOverride, workspaceRelinkScanning, setWorkspaceRelinkScanning, relinkedByChoiceRef, workspaceRelinkResolverRef,
    setPendingWorkspaceRelink, setWorkspaceRelinkOverride, setWorkspaceRelinkError, setWorkspaceRelinkNote,
  } = io;
  const override = workspaceRelinkOverride;
  if (!override || workspaceRelinkScanning) return;
  setWorkspaceRelinkScanning(true);
  try {
    const resolved = await readRelinkedFcs(io, override.take);
    relinkedByChoiceRef.current = override.byChoice;
    const resolve = workspaceRelinkResolverRef.current;
    workspaceRelinkResolverRef.current = null;
    setPendingWorkspaceRelink(null);
    setWorkspaceRelinkOverride(null);
    setWorkspaceRelinkError(null);
    setWorkspaceRelinkNote(null);
    resolve?.(resolved);
  } catch (cause) {
    setWorkspaceRelinkError(cause instanceof Error ? cause.message : String(cause));
  } finally {
    setWorkspaceRelinkScanning(false);
  }
}

export function requestReferenceFcsFolder(
  io: RelinkDialogIo,
  requirements: readonly WorkspaceFcsRequirement[],
  workspaceHandle: FileSystemFileHandle | null,
): Promise<ReadonlyMap<string, ResolvedReferenceFcs> | null> {
  const {
    workspaceRelinkResolverRef, setImportMsg, setWorkspaceRelinkError, setWorkspaceRelinkNote, setWorkspaceRelinkScanning,
    relinkedUnconfirmedRef, setPendingWorkspaceRelink,
  } = io;
  if (workspaceRelinkResolverRef.current) {
    return Promise.reject(new Error("Another workspace relink request is already open."));
  }
  setImportMsg(
    `Linked FCS files unavailable · choose one folder for all ${requirements.length} required file` +
      `${requirements.length === 1 ? "" : "s"}`,
  );
  setWorkspaceRelinkError(null);
  setWorkspaceRelinkNote(null);
  setWorkspaceRelinkScanning(false);
  relinkedUnconfirmedRef.current = [];
  setPendingWorkspaceRelink({
    requirements: [...requirements],
    workspaceHandle,
    found: new Map(),
  });
  return new Promise((resolve) => {
    workspaceRelinkResolverRef.current = resolve;
  });
}

export function cancelPendingWorkspaceRelink(io: RelinkDialogIo): void {
  const {
    workspaceRelinkResolverRef, setPendingWorkspaceRelink, setWorkspaceRelinkOverride, setWorkspaceRelinkError, setWorkspaceRelinkNote,
    setWorkspaceRelinkScanning,
  } = io;
  const resolve = workspaceRelinkResolverRef.current;
  workspaceRelinkResolverRef.current = null;
  setPendingWorkspaceRelink(null);
  setWorkspaceRelinkOverride(null);
  setWorkspaceRelinkError(null);
  setWorkspaceRelinkNote(null);
  setWorkspaceRelinkScanning(false);
  resolve?.(null);
}

export async function choosePendingWorkspaceRelinkFolder(io: RelinkDialogIo, mode: "folder" | "files" = "folder"): Promise<void> {
  const {
    pendingWorkspaceRelink, workspaceRelinkScanning, setWorkspaceRelinkScanning, setWorkspaceRelinkError, setPendingWorkspaceRelink,
    setWorkspaceRelinkNote, setImportMsg, workspaceRelinkResolverRef,
  } = io;
  const pendingRelink = pendingWorkspaceRelink;
  if (!pendingRelink || workspaceRelinkScanning) return;
  setWorkspaceRelinkScanning(true);
  setWorkspaceRelinkError(null);
  try {
    // This call must begin directly inside the button gesture. Browsers reject a picker
    // launched later from the asynchronous workspace parser.
    const outcome = await resolveReferenceFcsFolder(
      io,
      pendingRelink.requirements,
      pendingRelink.workspaceHandle,
      mode,
      pendingRelink.found,
    );
    if (!outcome) return;
    if (outcome.status === "partial") {
      // What this choice found is kept; the dialog says what is still to find.
      setPendingWorkspaceRelink({ ...pendingRelink, found: outcome.found });
      setWorkspaceRelinkNote(outcome.note);
      setWorkspaceRelinkError(outcome.error);
      setImportMsg("Selected FCS location was incomplete · choose another folder");
      return;
    }
    const resolve = workspaceRelinkResolverRef.current;
    workspaceRelinkResolverRef.current = null;
    setPendingWorkspaceRelink(null);
    setWorkspaceRelinkNote(null);
    resolve?.(outcome.resolved);
  } catch (cause) {
    setWorkspaceRelinkError(cause instanceof Error ? cause.message : String(cause));
    setImportMsg("Selected FCS location was incomplete · choose another folder");
  } finally {
    setWorkspaceRelinkScanning(false);
  }
}
