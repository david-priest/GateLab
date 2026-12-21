/**
 * Opening a GateLab workspace file, up to its commit (App.tsx split, PR 8b; plan "GateLab —
 * splitting App.tsx, plan (2026-12-15)", section 2, `workflows/openWorkspace.ts`).
 *
 * `prepareOpenedWorkspace` does what `openWorkspaceFromEnvelope` did before it changed App's state:
 * every declared FCS resolved (already read, open, remembered or relinked, `workflows/relink.ts`),
 * the samples built and checked, the version 3 workspace validated against them, channel keys
 * restated, the checkpoint taken and the compensation manager and saved compensation restored.
 * It answers with what App commits through `sessionFromWorkspace` and `applySession`, or with a
 * refusal: the relink cancelled, or the error the open stopped with. The file system, the relink,
 * the checkpoint, the compensation manager, the stored assays and the progress lines are App's,
 * passed in (`OpenWorkspaceIo`) under App's own names and called at the points they were called
 * before.
 */
import type { DriveTarget } from "../drive/types";
import { FcsMultipleDataSetsError } from "../engine/fcs";
import type { Sha256Digest } from "../engine/compensationProfile";
import { decodeDerivedChannel } from "../engine/derivedChannels";
import type { Sample } from "../engine/sample";
import { storedCompensatedOpenWarning } from "../storedCompensatedOpen";
import { imageHandleKey } from "../engine/sidecarNames";
import {
  migrateWorkspaceToV2,
  validateWorkspace,
  type CvwImageRecord,
  type TiffFolderImageRecord,
  type WorkspaceEnvelope,
  type WorkspaceFile,
} from "../engine/workspace";
import { gateChannelKeys, planChannelKeyRemap, remapGateChannels } from "../engine/workspaceChannelKeys";
import { CompensationCancelledError } from "../engine/compensationManager";
import type { PersistedCompensatedLayerBinding } from "../engine/workspaceCompensation";
import { restorePortableAssayLayers } from "../engine/workspacePortableAssays";
import { indistinguishableDuplicateNames, type WorkspaceFcsRequirement } from "../engine/workspaceRelink";
import {
  validateWorkspaceV3,
  WORKSPACE_VERSION_3,
  type WorkspaceFileV3,
  type WorkspaceV3SampleRestoreContexts,
} from "../engine/workspaceV3";
import type { FcsSource } from "../fcsSource";
import { gatingStatesChannelKeys, readGatingStates, type SavedGatingState } from "../gatingStates";
import type { CellImageSource } from "../imaging/imageSource";
import { allocationFailureMessage, isAllocationFailure } from "../memoryBudget";
import type { CompensationApplyUiStatus } from "../ui/CompensationTab";
import type { DivisionProfile } from "../ui/DivisionTab";
import type { ResolvedReferenceFcs } from "./relink";
import { fileNameKey, sameNameIgnoringCase } from "../identity/identity";

type LiveWorkspaceFile = WorkspaceFile | WorkspaceFileV3;

/** What to do when FCS files need more memory than one tab should hold (memoryBudget.ts). */
export const FCS_MEMORY_REMEDY =
  "Load fewer files at once, remove the files you are not gating, or export the populations you need as smaller FCS files (Export ▸ FCS) and gate those.";

/**
 * A saved coordinate binding (Sample.displayCoordinateBindingKey) made on a Compensated layer from
 * a matrix, before a matrix other than the file's own had a key of its own, given the key of the
 * matrix restored with it (Sample.legacyCompensatedBindingKey). Any other binding is returned as is.
 */
function withLegacyMatrixBinding(key: string, matrixKey: string): string {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && parts[0] === "compensated:legacy-embedded-fcs") {
      return JSON.stringify([matrixKey, ...parts.slice(1)]);
    }
  } catch {
    // Not a binding GateLab wrote; it is compared as it stands.
  }
  return key;
}

/** A sample as the open builds it (App's SampleEntry). */
export interface OpenedEntry {
  id: string;
  name: string;
  sample: Sample;
  fcsSource: FcsSource | null;
  handle: FileSystemFileHandle | null;
  dataSetFile?: Uint8Array;
  images?: CellImageSource;
}

/**
 * What the open reads and changes outside itself, under App's names: the relink, the entry
 * builder, the handle store and permission check, the checkpoint, the compensation manager and
 * stored assays, and the progress lines.
 */
export interface OpenWorkspaceIo<Entry extends OpenedEntry> {
  resolveKnownReferenceFcs(requirement: WorkspaceFcsRequirement, duplicate?: boolean, taken?: ReadonlySet<string>): Promise<ResolvedReferenceFcs | null>;
  requestReferenceFcsFolder(requirements: readonly WorkspaceFcsRequirement[], workspaceHandle: FileSystemFileHandle | null): Promise<ReadonlyMap<string, ResolvedReferenceFcs> | null>;
  /** Files relinked by choice and without confirmation, emptied before the relink is asked for. */
  relinkedByChoiceRef: { current: readonly unknown[] };
  relinkedUnconfirmedRef: { current: readonly unknown[] };
  createEntry(
    bytes: Uint8Array,
    name: string,
    handle: FileSystemFileHandle | null,
    sourcePath?: string,
    persistedId?: string,
    dataSet?: number,
    onDisk?: File,
  ): Entry;
  rememberHandle(key: string, handle: FileSystemFileHandle): Promise<void>;
  recallHandle(key: string): Promise<FileSystemFileHandle | null>;
  recallDirectoryHandle(key: string): Promise<FileSystemDirectoryHandle | null>;
  ensurePermission(handle: FileSystemFileHandle, mode: "read" | "readwrite"): Promise<boolean>;
  /** Samples saved with compensation on whose matrix is not available now. */
  compensationPendingRef: { current: ReadonlySet<string> };
  checkpointCurrentWorkspace(reason: "before-workspace-open"): Promise<void>;
  makeWorkspaceId(): string;
  compensationManagerRef: { current: { resetWorkspace(workspaceId: string): void } | null };
  storedAssaysRef: {
    current: {
      retainProfiles(profileIds: ReadonlySet<string>): Promise<void>;
      addBundle(archive: NonNullable<WorkspaceEnvelope["storedAssays"]>): unknown;
    };
  };
  readEntriesBytes(entries: readonly Entry[]): Promise<Uint8Array[]>;
  compensationApplyGuardRef: { current: boolean };
  compensationRestoreCancelledRef: { current: boolean };
  setCompensationApplyStatus(status: CompensationApplyUiStatus | null): void;
  setStatusLine(message: string): void;
  fcsDigestsRef: { current: { set(source: FcsSource, digest: Promise<Sha256Digest>): unknown } };
  keepsNothingLocal(): boolean;
  writeCachedCompensatedAssay(fcsDigest: Sha256Digest, sample: Sample, binding: PersistedCompensatedLayerBinding): Promise<unknown>;
  restoreSavedWorkspaceCompensation(ws: WorkspaceFileV3, entries: readonly Entry[]): Promise<void>;
  rememberInstalledLayers(entries: readonly Entry[]): Promise<void>;
}

/** FCS already read for the open. */
export interface OpenLoaded<Entry> {
  /**
   * Every declared FCS, already read (a workspace opened from the lab Drive): taken in place of
   * any open sample, remembered handle or folder relink, and a declaration not in it is refused.
   */
  preResolved?: ReadonlyMap<string, ResolvedReferenceFcs>;
  /** For bytes in `envelope.fcsByPath` read again from an open sample (Revert): that sample. */
  reopened?: ReadonlyMap<Uint8Array, Entry>;
}

/** Where the workspace is opened from. */
export interface OpenWhere {
  /** The workspace file's handle, where the relink's folder picker starts. */
  wsH: FileSystemFileHandle | null;
  /** The lab Drive file the workspace was opened from: no cell images, nothing cached here. */
  driveTarget?: DriveTarget;
}

/**
 * The one-line notice for a file a version 2 workspace saved compensated that opens uncompensated,
 * its matrix not applicable to it now (C-D3): the file and the reason. The headless reader gives
 * the same line among its notes (src/headless/workspace.ts).
 */
export function savedCompensatedOpensUncompensated(fileName: string, reason: string): string {
  return `${fileName} was saved compensated and opens uncompensated, so its gates count the stored values: ${reason}`;
}

/** A workspace ready to commit: the samples built, the checkpoint taken, compensation restored. */
export interface PreparedOpen<Entry> {
  kind: "prepared";
  raw: unknown;
  /** Validated, with channel keys restated; legacy population colours are added at the commit. */
  ws: LiveWorkspaceFile;
  storage: WorkspaceEnvelope["storage"];
  entries: Entry[];
  referenceRequirements: WorkspaceFcsRequirement[];
  dataSetNotes: string[];
  nextMetadata: Record<string, Record<string, string>>;
  nextDivision: Record<string, DivisionProfile>;
  nextFileHierarchies: Record<string, string>;
  nextFileGroups: Record<string, string>;
  savedGatingStates: SavedGatingState[];
  channelKeyRemap: ReadonlyMap<string, string>;
  currentKey(key: string): string;
  pendingCompensation: Entry[];
  nextWorkspaceId: string;
}

/**
 * The open did not reach its commit. `cancelled`: the relink dialog was cancelled. `refused`: the
 * error it stopped with (those about the files say the current workspace was not changed);
 * `compensationWorkspaceReset` says whether the compensation manager had already been reset to
 * the opened workspace, for App to put back.
 */
export type OpenRefusal =
  | { kind: "cancelled" }
  | { kind: "refused"; cause: unknown; compensationWorkspaceReset: boolean };

/**
 * Prepares the open of a workspace file: everything before App's workspace state is set, in the
 * order it always ran. Before the checkpoint, only the relink notes, the relink dialog and the
 * pending-compensation set change outside it; after the checkpoint, the compensation manager and
 * the stored assays.
 */
export async function prepareOpenedWorkspace<Entry extends OpenedEntry>(
  envelope: WorkspaceEnvelope,
  io: OpenWorkspaceIo<Entry>,
  loaded: OpenLoaded<Entry>,
  where: OpenWhere,
): Promise<PreparedOpen<Entry> | OpenRefusal> {
  const {
    resolveKnownReferenceFcs, requestReferenceFcsFolder, relinkedByChoiceRef, relinkedUnconfirmedRef, createEntry, rememberHandle,
    recallHandle, recallDirectoryHandle, ensurePermission, compensationPendingRef, checkpointCurrentWorkspace, makeWorkspaceId,
    compensationManagerRef, storedAssaysRef, readEntriesBytes, compensationApplyGuardRef, compensationRestoreCancelledRef,
    setCompensationApplyStatus, setStatusLine, fcsDigestsRef, keepsNothingLocal, writeCachedCompensatedAssay,
    restoreSavedWorkspaceCompensation, rememberInstalledLayers,
  } = io;
  const { preResolved, reopened } = loaded;
  const { wsH, driveTarget } = where;
  let compensationWorkspaceReset = false;
  try {
    const raw = envelope.raw;
    const rawVersion = raw != null && typeof raw === "object"
      ? (raw as { version?: unknown }).version
      : undefined;
    let ws: LiveWorkspaceFile;
    if (rawVersion === WORKSPACE_VERSION_3) {
      const provisional = raw as Partial<WorkspaceFileV3>;
      if (!Array.isArray(provisional.samples) || provisional.samples.length === 0) {
        throw new Error("Invalid GateLab workspace v3: sample declarations are missing.");
      }
      ws = provisional as WorkspaceFileV3;
    } else {
      ws = migrateWorkspaceToV2(raw);
      validateWorkspace(ws);
    }
    const { fcsByPath, storage } = envelope;

    // Resolve every external FCS before parsing or changing the current workspace. Missing
    // handles are recovered from one user-selected folder, not one picker per sample.
    const referenceRequirements: WorkspaceFcsRequirement[] = [];
    for (const wss of ws.samples) {
      if (typeof wss.fileName !== "string" || typeof wss.dataPath !== "string") {
        throw new Error("Invalid GateLab workspace: a sample declaration is malformed.");
      }
      if (!fcsByPath?.[wss.dataPath]) {
        referenceRequirements.push({
          dataPath: wss.dataPath,
          fileName: wss.fileName,
          ...(wss.identity ? { identity: wss.identity } : {}),
        });
      }
    }

    // A name declared twice is two files the keywords can tell apart when each declaration was
    // saved with its own acquisition identity; it is refused only where they cannot. It used to
    // be refused whatever the declarations recorded.
    const duplicateReferenceNames = indistinguishableDuplicateNames(referenceRequirements);
    if (duplicateReferenceNames.length > 0) {
      throw new Error(
        "This linked workspace contains multiple FCS files with the same filename " +
          `(${duplicateReferenceNames.join(", ")}), and nothing saved with them tells them apart, so GateLab cannot safely distinguish them by folder matching. ` +
          "Open the original files and save a portable workspace instead.",
      );
    }
    const declaredTwice = new Set(referenceRequirements
      .map((r) => fileNameKey(r.fileName))
      .filter((name, i, all) => all.indexOf(name) !== i));

    const resolvedReferenceFcs = new Map<string, ResolvedReferenceFcs>();
    const unresolvedRequirements: WorkspaceFcsRequirement[] = [];
    const takenOpen = new Set<string>();
    for (const requirement of referenceRequirements) {
      if (preResolved) {
        const given = preResolved.get(requirement.dataPath);
        if (!given) {
          throw new Error(`GateLab could not resolve ${requirement.fileName}. The current workspace was not changed.`);
        }
        resolvedReferenceFcs.set(requirement.dataPath, given);
        continue;
      }
      const known = await resolveKnownReferenceFcs(
        requirement, declaredTwice.has(fileNameKey(requirement.fileName)), takenOpen);
      if (known) {
        resolvedReferenceFcs.set(requirement.dataPath, known);
        if (known.openId) takenOpen.add(known.openId);
      } else {
        unresolvedRequirements.push(requirement);
      }
    }
    relinkedByChoiceRef.current = [];
    relinkedUnconfirmedRef.current = [];
    if (unresolvedRequirements.length > 0) {
      const recovered = await requestReferenceFcsFolder(unresolvedRequirements, wsH);
      if (!recovered) {
        return { kind: "cancelled" };
      }
      for (const [dataPath, resolved] of recovered) {
        resolvedReferenceFcs.set(dataPath, resolved);
      }
    }

    // Build an entry for every sample only after all linked files have been resolved.
    const entries: Entry[] = [];
    const dataSetNotes: string[] = [];
    const nextMetadata: Record<string, Record<string, string>> = {};
    const nextDivision: Record<string, DivisionProfile> = {};
    const nextFileHierarchies: Record<string, string> = {};
    const nextFileGroups: Record<string, string> = {};
    for (const wss of ws.samples) {
      let fcsB = fcsByPath?.[wss.dataPath] ?? null;
      let fcsH: FileSystemFileHandle | null = null;
      let sourcePath: string | undefined;
      // A sample reopened from the bytes it already had here (Revert) keeps its file on disk, and
      // the whole file of its data set.
      const reopenedFrom = fcsB ? reopened?.get(fcsB) : undefined;
      let fcsFile = reopenedFrom?.fcsSource instanceof File ? reopenedFrom.fcsSource : undefined;
      let dataSetFile = reopenedFrom?.dataSetFile;
      if (!fcsB) {
        const resolved = resolvedReferenceFcs.get(wss.dataPath);
        if (!resolved) {
          throw new Error(
            `GateLab could not resolve ${wss.fileName}. The current workspace was not changed.`,
          );
        }
        fcsB = resolved.bytes;
        fcsFile = resolved.file;
        fcsH = resolved.handle;
        sourcePath = resolved.sourcePath;
        dataSetFile = resolved.dataSetFile;
      }
      let entry: Entry;
      try {
        try {
          entry = createEntry(fcsB, wss.fileName, fcsH, sourcePath, wss.sampleId, undefined, fcsFile);
        } catch (cause) {
          if (!(cause instanceof FcsMultipleDataSetsError)) throw cause;
          // A workspace saved before GateLab read every data set holds such a file as one
          // sample, which was its first data set. It reopens as it was saved, and says so.
          entry = createEntry(fcsB, wss.fileName, fcsH, sourcePath, wss.sampleId, 0, fcsFile);
          dataSetNotes.push(
            `${wss.fileName} holds ${cause.dataSets.length} data sets and this workspace uses the first, ` +
              "as it was saved; open the file again to add the others",
          );
        }
      } catch (cause) {
        if (isAllocationFailure(cause)) {
          throw new Error(allocationFailureMessage(wss.fileName, "The workspace was not opened, and the current workspace was not changed.", FCS_MEMORY_REMEDY));
        }
        throw new Error(
          `Could not read ${wss.fileName}: ${cause instanceof Error ? cause.message : String(cause)}. ` +
            "The current workspace was not changed.",
        );
      }
      if (wss.instrumentMode === "flow" || wss.instrumentMode === "cytof") {
        entry.sample.setInstrumentMode(wss.instrumentMode);
      }
      if (Number.isFinite(wss.cytofCofactor) && (wss.cytofCofactor ?? 0) > 0) {
        entry.sample.setCytofCofactor(wss.cytofCofactor!);
      }
      entry.handle = fcsH;
      if (dataSetFile) entry.dataSetFile = dataSetFile;
      if (fcsH) void rememberHandle("fcs:" + wss.fileName, fcsH);
      // The cell images the workspace linked: from the folder just chosen when it held them,
      // else through the handle remembered when they were attached. Not found is a note; a
      // file of another recording, or of the wrong length, is refused with its reason.
      const tiffRecord = wss.images?.find((record): record is TiffFolderImageRecord => record.kind === "tiff-folder");
      // Cell images are not read from the lab Drive yet, and a Drive workspace takes none from this computer.
      if ((tiffRecord || wss.images?.some((record) => record.kind === "cvw")) && driveTarget) {
        dataSetNotes.push(`cell images for ${wss.fileName} are not opened from the lab Drive yet`);
      } else if (tiffRecord) {
        // The folder is remembered by the FCS's name, so it is the last folder attached to a file
        // of that name anywhere: taken only when it is the folder this workspace linked, by its
        // name and by how its files are named, as a .cvw is checked by name and recording.
        const found = await recallDirectoryHandle(imageHandleKey("tiff", wss.fileName));
        const remembered = found && sameNameIgnoringCase(found.name, tiffRecord.fileName) ? found : null;
        if (remembered && (await ensurePermission(remembered as unknown as FileSystemFileHandle, "read"))) {
          try {
            const { attachTiffFolder } = await import("../imaging/attach");
            const images = await attachTiffFolder({ folderName: remembered.name, handle: remembered, files: null }, entry.sample.fcs);
            const saved = tiffRecord.naming;
            if (
              images.naming.prefix !== saved.prefix || images.naming.digits !== saved.digits ||
              images.naming.suffix !== saved.suffix || images.naming.layout !== saved.layout
            ) {
              throw new Error(`${remembered.name} holds other files than the folder this workspace linked`);
            }
            entry.images = images;
          } catch (cause) {
            dataSetNotes.push(`cell images not attached to ${wss.fileName}: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        } else {
          dataSetNotes.push(`cell images for ${wss.fileName} (${tiffRecord.fileName}) were not found; attach them again from Import`);
        }
      }
      const imageRecord = wss.images?.find((record): record is CvwImageRecord => record.kind === "cvw");
      if (imageRecord && !entry.images && !driveTarget) {
        const beside = resolvedReferenceFcs.get(wss.dataPath)?.images ?? null;
        let imageFile: File | null = beside?.file ?? null;
        let imageHandle: FileSystemFileHandle | null = beside?.handle ?? null;
        if (!imageFile) {
          const remembered = await recallHandle(imageHandleKey("cvw", wss.fileName));
          if (remembered && (await ensurePermission(remembered, "read"))) {
            try {
              const file = await remembered.getFile();
              if (sameNameIgnoringCase(file.name, imageRecord.fileName)) {
                imageFile = file;
                imageHandle = remembered;
              }
            } catch {
              // The file is gone or unreadable: the note below says so.
            }
          }
        }
        if (imageFile) {
          try {
            const { attachCellImages } = await import("../imaging/attach");
            const images = await attachCellImages(imageFile, imageHandle, entry.sample.fcs);
            if (imageRecord.recordingId && images.recordingId && images.recordingId !== imageRecord.recordingId) {
              throw new Error(`${imageFile.name} is another recording than the one this workspace linked`);
            }
            entry.images = images;
            if (imageHandle) void rememberHandle(imageHandleKey("cvw", wss.fileName), imageHandle);
          } catch (cause) {
            dataSetNotes.push(`cell images not attached to ${wss.fileName}: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        } else {
          dataSetNotes.push(`cell images for ${wss.fileName} (${imageRecord.fileName}) were not found; attach them again from Import`);
        }
      }
      entries.push(entry);
    }

    if (rawVersion === WORKSPACE_VERSION_3) {
      const contexts: WorkspaceV3SampleRestoreContexts = Object.freeze(
        Object.fromEntries(ws.samples.map((wss, index) => [
          wss.dataPath,
          Object.freeze({
            sampleChannels: entries[index].sample.channels,
            instrumentKind: entries[index].sample.instrument,
          }),
        ])),
      );
      ws = await validateWorkspaceV3(raw, contexts);
    }

    // A channel key the workspace was saved with that no file has now -- because the file is
    // read differently, as the MACSQuant FCS 3.1 export and UTF-8 labels are since 2026-09 -- is
    // restated as the key the same FCS parameter has now (workspaceChannelKeys.ts), in the
    // gates, the display channels and each file's channel settings. Axis ranges, divisions and
    // figure settings saved under an old key are not restated and fall back to their defaults.
    const savedGatingStates = readGatingStates(raw);
    const savedChannelKeys = new Set<string>([
      ...gateChannelKeys(ws.gating.gates),
      ...gatingStatesChannelKeys(savedGatingStates),
      ...(ws.gating.stored_hierarchies ?? []).flatMap((h) => [...gateChannelKeys(h.gates ?? {})]),
      ws.display?.xChannel ?? "",
      ws.display?.yChannel ?? "",
      ...ws.samples.flatMap((wss) => [
        ...Object.keys(wss.logicleW ?? {}),
        ...Object.keys(wss.scatterCofactor ?? {}),
        ...(wss.scatterLinear ?? []),
        ...(wss.fluorArcsinh ?? []),
        ...Object.keys(wss.fluorBiex ?? {}),
        ...Object.keys(wss.fluorBiexRecorded ?? {}),
        ...Object.keys(wss.labels ?? {}),
      ]),
    ]);
    const channelKeyRemap = planChannelKeyRemap(savedChannelKeys, entries.map((entry) => entry.sample.channels));
    const currentKey = (key: string): string => channelKeyRemap.get(key) ?? key;
    const currentKeys = <T,>(record: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(record).map(([key, value]) => [currentKey(key), value]));
    if (channelKeyRemap.size > 0) {
      ws = {
        ...ws,
        gating: {
          ...ws.gating,
          gates: remapGateChannels(ws.gating.gates, channelKeyRemap),
          stored_hierarchies: ws.gating.stored_hierarchies?.map((h) =>
            h.gates ? { ...h, gates: remapGateChannels(h.gates, channelKeyRemap) } : h),
        },
      } as LiveWorkspaceFile;
    }

    const pendingCompensation: (typeof entries)[number][] = [];
    for (let index = 0; index < ws.samples.length; index++) {
      const wss = ws.samples[index];
      const entry = entries[index];
      for (const [key, w] of Object.entries(currentKeys(wss.logicleW ?? {}))) {
        const idx = entry.sample.index(key);
        if (idx !== undefined && Number.isFinite(w)) entry.sample.setLogicleW(idx, w);
      }
      for (const [key, cofactor] of Object.entries(currentKeys(wss.scatterCofactor ?? {}))) {
        const idx = entry.sample.index(key);
        if (idx !== undefined && Number.isFinite(cofactor) && cofactor > 0) {
          entry.sample.setScatterCofactor(idx, cofactor);
        }
      }
      entry.sample.applyScatterLinearKeys((wss.scatterLinear ?? []).map(currentKey));
      // After the W overrides above, so a channel restored to arcsinh still carries the W the
      // user set for its logicle and switching back gives them the axis they saved.
      entry.sample.applyFluorArcsinhKeys((wss.fluorArcsinh ?? []).map(currentKey));
      entry.sample.applyFluorBiex(currentKeys(wss.fluorBiex ?? {}), currentKeys(wss.fluorBiexRecorded ?? {}));
      entry.sample.applyLabelOverrides(currentKeys(wss.labels ?? {}));
      if (wss.metadata && Object.keys(wss.metadata).length) nextMetadata[entry.id] = wss.metadata;
      if (wss.hierarchyId) nextFileHierarchies[entry.id] = wss.hierarchyId;
      if (wss.groupId) nextFileGroups[entry.id] = wss.groupId;
      if (wss.division) {
        const restoredCoordinateBinding = wss.division.coordinateBindingKey ??
          (entry.sample.index(wss.division.channelKey) === undefined
            ? `unavailable:${wss.division.channelKey}`
            : entry.sample.displayCoordinateBindingKey(wss.division.channelKey));
        nextDivision[entry.id] = {
          ...wss.division,
          coordinateBindingKey: restoredCoordinateBinding,
        };
      }
      // Channels GateLab computed for the file, saved by value: back before any gate on them is
      // evaluated. One that does not fit the file (relinked to another file) is left out, not fatal.
      for (const record of wss.derived ?? []) {
        try {
          entry.sample.addDerivedChannel(decodeDerivedChannel(record, entry.sample.fcs.nEvents));
        } catch (cause) {
          console.warn(`${wss.fileName}: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      // The matrix the gates were drawn under, when it is not the file's own, before
      // compensation is turned on: the file's own would evaluate every fluorescence gate on
      // other values. One that no longer applies stops the open rather than falling back,
      // and so does one that would leave out other parameters of the file than it did.
      if (wss.externalSpillover) {
        const { label, channels, matrix, leftOut } = wss.externalSpillover;
        try {
          entry.sample.installExternalSpillover({ channels, matrix }, label, { replaceEmbedded: true, leftOut: leftOut ?? [] });
        } catch (cause) {
          throw new Error(
            `${wss.fileName} was compensated with the spillover matrix "${label}", saved with the workspace, ` +
              `which cannot be applied to it: ${cause instanceof Error ? cause.message : String(cause)} ` +
              "The current workspace was not changed.",
          );
        }
        // Saved before a matrix other than the file's own had a key of its own, a Division fit
        // on it carries the key the file's own matrix keeps; it was saved under this matrix,
        // restored with it, so it is read as fitted on it, as it always was.
        const division = nextDivision[entry.id];
        if (division) {
          nextDivision[entry.id] = {
            ...division,
            coordinateBindingKey: withLegacyMatrixBinding(division.coordinateBindingKey, entry.sample.legacyCompensatedBindingKey),
          };
        }
      }
      const stored = entry.sample.storedCompensation;
      if (ws.version === 2 && "compensationOn" in wss && wss.compensationOn && stored) {
        // Saved by an earlier GateLab over values the file states are compensated: opened as
        // stored, said, and not compensated again (David, 2026-12-16, decision 7). Turning
        // compensation on stays refused (Sample.setCompensation). The headless reader says the same.
        dataSetNotes.push(storedCompensatedOpenWarning(wss.fileName, stored));
      } else if (ws.version === 2 && "compensationOn" in wss && wss.compensationOn) {
        // Saved compensated: compensated now, or pending a matrix the file does not carry. A file
        // that has a matrix and cannot be compensated with it opens on its stored values, and a
        // one-line notice names the file and the reason (David, 2026-12-16, decision 5); it used
        // to open so unsaid (C-D3). Sample.setCompensation still throws; the throw is caught here.
        let refused: string | null = null;
        try {
          entry.sample.setCompensation(true);
        } catch (cause) {
          refused = cause instanceof Error ? cause.message : String(cause);
        }
        if (refused === null && !entry.sample.compensationEnabled && entry.sample.spillover !== null) {
          refused = "Its spillover matrix could not be applied.";
        }
        if (refused !== null) {
          dataSetNotes.push(savedCompensatedOpensUncompensated(wss.fileName, refused));
        } else if (!entry.sample.compensationEnabled) {
          pendingCompensation.push(entry);
        }
      }
    }
    compensationPendingRef.current = new Set(pendingCompensation.map((entry) => entry.id));

    await checkpointCurrentWorkspace("before-workspace-open");
    const nextWorkspaceId = ws.workspaceId ?? makeWorkspaceId();
    compensationManagerRef.current!.resetWorkspace(nextWorkspaceId);
    compensationWorkspaceReset = true;
    if (ws.version === WORKSPACE_VERSION_3) {
      // The stored values of this workspace's own matrices are kept (Revert reopens the same
      // workspace) and any other's let go; a bundle adds the ones it carries.
      await storedAssaysRef.current.retainProfiles(new Set(
        ws.compensation.lineages.flatMap(({ records }) => records.map(({ profileId }) => profileId)),
      ));
      if (envelope.storedAssays) storedAssaysRef.current.addBundle(envelope.storedAssays);
      if (envelope.storedAssaysProblem) {
        console.warn(`${envelope.storedAssaysProblem} The workspace opens without them; a matrix not in use is computed again when used.`);
      }
      if (envelope.portableAssays) {
        const totalCompensatedEvents = ws.samples.reduce(
          (total, workspaceSample, index) => total +
            (workspaceSample.assay.compensatedLayer === null ? 0 : entries[index].sample.fcs.nEvents),
          0,
        );
        const hasEmbeddedCompensation = totalCompensatedEvents > 0;
        compensationApplyGuardRef.current = true;
        compensationRestoreCancelledRef.current = false;
        try {
          const restoreBytes = await readEntriesBytes(ws.samples.map((_, index) => entries[index]));
          const restored = await restorePortableAssayLayers(
            envelope.portableAssays,
            ws,
            ws.samples.map((workspaceSample, index) => Object.freeze({
              dataPath: workspaceSample.dataPath,
              fcsBytes: restoreBytes[index],
              sample: entries[index].sample,
            })),
            {
              checkCancelled: () => {
                if (compensationRestoreCancelledRef.current) {
                  throw new CompensationCancelledError("Workspace compensation restore cancelled.");
                }
              },
              onProgress: ({ processedBytes, totalBytes }) => {
                const fraction = totalBytes === 0 ? 1 : processedBytes / totalBytes;
                if (hasEmbeddedCompensation) {
                  setCompensationApplyStatus({
                    phase: "preparing",
                    operation: "restore",
                    profileName: "embedded compensated assays",
                    fraction,
                    processedEvents: Math.round(totalCompensatedEvents * fraction),
                    totalEvents: totalCompensatedEvents,
                  });
                }
                setStatusLine(
                  `${hasEmbeddedCompensation ? "Restoring embedded compensation" : "Checking portable workspace data"}` +
                    ` · ${Math.round(fraction * 100)}%`,
                );
              },
            },
          );
          for (let index = 0; index < ws.samples.length; index++) {
            const binding = ws.samples[index].assay.compensatedLayer;
            const fcsDigest = restored.sourceDigests[ws.samples[index].dataPath];
            const fcsSource = entries[index].fcsSource;
            if (fcsDigest && fcsSource) fcsDigestsRef.current.set(fcsSource, Promise.resolve(fcsDigest));
            if (!binding || !fcsDigest || keepsNothingLocal()) continue;
            void writeCachedCompensatedAssay(
              fcsDigest,
              entries[index].sample,
              binding,
            ).catch(() => "unavailable");
          }
        } finally {
          compensationApplyGuardRef.current = false;
          compensationRestoreCancelledRef.current = false;
          setCompensationApplyStatus(null);
        }
      } else {
        await restoreSavedWorkspaceCompensation(ws, entries);
      }
      void rememberInstalledLayers(entries).catch(() => undefined);
    }
    return {
      kind: "prepared", raw, ws, storage, entries, referenceRequirements, dataSetNotes, nextMetadata, nextDivision, nextFileHierarchies,
      nextFileGroups, savedGatingStates, channelKeyRemap, currentKey, pendingCompensation, nextWorkspaceId,
    };
  } catch (cause) {
    return { kind: "refused", cause, compensationWorkspaceReset };
  }
}
