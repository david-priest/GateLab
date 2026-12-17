/**
 * Opening a SingleCellExperiment from the R host: loading its samples and reading the GateLab
 * workspace saved in it (App.tsx split, PR 7; plan "GateLab — splitting App.tsx, plan
 * (2026-12-15)", section 2, `workflows/hostedOpen.ts`).
 *
 * The functions here do the host I/O and the computations of the hosted open, and the changes to
 * the loaded samples a restore makes; App calls them in the order it always has and applies the
 * results to its state.
 */
import type { Sample } from "../engine/sample";
import { decodeDerivedChannel } from "../engine/derivedChannels";
import { withLegacyPopulationColors, type WorkspaceFile } from "../engine/workspace";
import { WORKSPACE_VERSION_3, type WorkspaceFileV3 } from "../engine/workspaceV3";
import type { SampleAssayBinding } from "../engine/workspaceCompensation";
import type { HostedSourceAssayMismatch } from "../hostedSourceAssay";
import type { GateLabHostAssayDescriptor, GateLabHostDatasetDescriptor, GateLabHostDatasetPort } from "../host/datasetContract";
import type { GateLabHostWorkspaceEnvelope, GateLabHostWorkspacePort } from "../host/workspaceContract";
import {
  HostedAssayNotArcsinhError,
  chooseHostedAssay,
  drawableHostedAssay,
  hasLinearHostedAssay,
  linearHostedAssay,
  loadHostedDataset,
  type GateLabHostedSample,
} from "../host/hostedSample";
import { convertHostedGateSpace, hostedAssayIdOf, readHostedWorkspace, type HostedWorkspaceRestore } from "../host/hostedWorkspace";
import { hostedLabelOverrides, savedSampleIdMap, withSavedSampleIds } from "../hostedRestore";
import { hostWords } from "../ui/hostWording";

/** The app's translation function (useI18n's `t`). */
export type Translate = (source: string, values?: Record<string, string | number>) => string;

/** A loaded sample as the hosted open places it in the workspace. */
export interface HostedEntry {
  id: string;
  name: string;
  sample: Sample;
  fcsSource: null;
  handle: null;
  sourcePath: string;
  hostSource: {
    datasetId: string;
    sampleId: string;
    assayId: string;
    assayRevision: number;
    eventIndex: GateLabHostedSample["eventIndex"];
  };
}

/** What a hosted open reads from the host before the workspace is touched. */
export interface HostedDatasetLoad {
  dataset: GateLabHostDatasetDescriptor;
  workspaceEnvelope: GateLabHostWorkspaceEnvelope | null;
  drawnAssay: GateLabHostAssayDescriptor;
  /** Said after the status line: why the assay drawn is not the one the workspace was saved from. */
  drawnAssayNote: string;
  hostedSamples: GateLabHostedSample[];
}

export interface HostedOpenHooks {
  /** Called once the dataset is known, before the saved workspace is read. */
  onDataset(dataset: GateLabHostDatasetDescriptor): void;
  /** Called before the assay is read with a warning that the load may exceed one tab's memory. */
  onOpenWarning(dataset: GateLabHostDatasetDescriptor): void;
}

/**
 * Lists the host's datasets, reads the workspace saved with the first, chooses the assay to draw
 * and loads the samples from it. Throws when the host provides no dataset.
 */
export async function openHostedDataset(
  io: { datasets: GateLabHostDatasetPort; workspaces?: GateLabHostWorkspacePort },
  signal: AbortSignal,
  hooks: HostedOpenHooks,
  t: Translate,
): Promise<HostedDatasetLoad> {
  const datasets = await io.datasets.listDatasets();
  if (datasets.length === 0) {
    throw new Error(hostWords("GateLabR did not provide a SingleCellExperiment dataset."));
  }
  const dataset = datasets[0];
  hooks.onDataset(dataset);
  // The assay to draw: the one the saved workspace was drawn from, so its gates and ranges
  // meet the values they were made on; a hosted workspace saved before an assay could be
  // chosen was drawn from the linear assay; with no workspace, the host's default.
  const workspaceEnvelope = await io.workspaces?.readWorkspace(dataset.id) ?? null;
  const savedAssayId = workspaceEnvelope ? hostedAssayIdOf(workspaceEnvelope.workspaceJson) : undefined;
  const savedAssay = savedAssayId ? dataset.assays.find(({ id }) => id === savedAssayId) : undefined;
  const linear = hasLinearHostedAssay(dataset) ? linearHostedAssay(dataset) : null;
  // A GateLab workspace saved before an assay could be chosen was drawn from the linear
  // assay; a workspace of the legacy GateLabR format was gated in R, on exprs.
  const fromLinear = workspaceEnvelope !== null && workspaceEnvelope.sourceFormat !== "gatelabr-legacy" && linear !== null;
  let drawnAssay = (savedAssay && drawableHostedAssay(savedAssay) ? savedAssay : undefined)
    ?? (fromLinear ? linear! : chooseHostedAssay(dataset));
  let drawnAssayNote = savedAssayId && drawnAssay.id !== savedAssayId
    ? ` · ${t("the saved workspace was drawn from {assay}, which the SCE no longer has or cannot be drawn; drawing {drawn}", { assay: savedAssayId, drawn: drawnAssay.id })}`
    : "";
  // Said before the assay is read: a load past what one tab can hold may not come back to say it.
  hooks.onOpenWarning(dataset);
  let hostedSamples: GateLabHostedSample[];
  try {
    hostedSamples = await loadHostedDataset(io.datasets, dataset, signal, drawnAssay.id);
  } catch (cause) {
    // Declared display-space by its name but holding no arcsinh: drawn from the linear
    // assay instead, and the message says what to declare.
    if (!(cause instanceof HostedAssayNotArcsinhError) || !linear || linear.id === drawnAssay.id) throw cause;
    drawnAssayNote += ` · ${cause.message}`;
    drawnAssay = linear;
    hostedSamples = await loadHostedDataset(io.datasets, dataset, signal, linear.id);
  }
  return { dataset, workspaceEnvelope, drawnAssay, drawnAssayNote, hostedSamples };
}

/** The workspace entries for the loaded samples, in the object's order. */
export function hostedEntriesOf(hostedSamples: readonly GateLabHostedSample[]): HostedEntry[] {
  return hostedSamples.map((hosted): HostedEntry => ({
    id: `${hosted.datasetId}:${hosted.sampleId}`,
    name: hosted.name,
    sample: hosted.sample,
    fcsSource: null,
    handle: null,
    sourcePath: `SingleCellExperiment/${hosted.name}`,
    hostSource: {
      datasetId: hosted.datasetId,
      sampleId: hosted.sampleId,
      assayId: hosted.assayId,
      assayRevision: hosted.assayRevision,
      eventIndex: hosted.eventIndex,
    },
  }));
}

/** The object's colData by entry id (missing values left out), and the column names. */
export function hostedMetadataOf(
  hostedSamples: readonly GateLabHostedSample[],
  entries: readonly { id: string }[],
): { metadata: Record<string, Record<string, string>>; columnNames: string[] } {
  const metadata = Object.fromEntries(hostedSamples.map(
    (hosted: GateLabHostedSample, index) => [
      entries[index].id,
      Object.fromEntries(
        Object.entries(hosted.metadata)
          .filter(([, value]) => value !== null)
          .map(([field, value]) => [field, String(value)]),
      ),
    ],
  ));
  const columnNames = [...new Set(
    hostedSamples.flatMap((hosted) => Object.keys(hosted.metadata)),
  )];
  return { metadata, columnNames };
}

/** The status line after the samples are loaded and before any workspace is restored. */
export function hostedLoadedStatus(
  dataset: GateLabHostDatasetDescriptor,
  sampleCount: number,
  drawnAssay: GateLabHostAssayDescriptor,
  drawnAssayNote: string,
  t: Translate,
): string {
  return `Loaded ${dataset.label} · ${sampleCount} sample` +
    `${sampleCount === 1 ? "" : "s"} · ` +
    `${dataset.eventCount.toLocaleString()} events from R` +
    ` · ${drawnAssay.coordinateSpace === "display"
      ? t("drawing {assay} as stored", { assay: drawnAssay.id })
      : t("drawing {assay}", { assay: drawnAssay.id })}` +
    (drawnAssay.coordinateSpace === "display" && drawnAssay.displayCofactorStated === false
      ? ` (${t("arcsinh cofactor {cofactor} assumed: the object records none", { cofactor: drawnAssay.displayCofactor ?? 5 })})`
      : "") +
    drawnAssayNote;
}

/** A JSON text parsed, or null when it is not JSON: a hosted workspace's top-level fields its validated form does not carry. */
export function parsedJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The workspace saved in the SCE, read and validated against the loaded samples. */
export interface HostedWorkspaceRead {
  restored: HostedWorkspaceRestore;
  workspace: WorkspaceFile | WorkspaceFileV3;
  /** The sample ids the workspace was saved with, to the ones the object has now. */
  savedSampleIds: ReadonlyMap<string, string>;
  activeIdx: number;
}

/**
 * Reads the workspace saved in the SCE for the loaded entries: validated, in the drawn gate space,
 * with legacy population colours and the saved sample ids put to the object's. Throws when the
 * workspace cannot be restored.
 */
export async function readHostedRestore(
  workspaceEnvelope: GateLabHostWorkspaceEnvelope,
  dataset: GateLabHostDatasetDescriptor,
  entries: readonly { sample: Sample }[],
): Promise<HostedWorkspaceRead> {
  const restored = await readHostedWorkspace(
    workspaceEnvelope,
    dataset,
    entries.map(({ sample: hostedSample }) => hostedSample),
  );
  // An object reopened under another R name has another dataset id: the views and the
  // trees name its samples by the ids they were saved with, put here to the new ones.
  const savedSampleIds = savedSampleIdMap(parsedJsonOrNull(workspaceEnvelope.workspaceJson), dataset);
  const workspace = withSavedSampleIds(withLegacyPopulationColors(convertHostedGateSpace(
    restored.workspace,
    entries[0].sample,
    restored.sourceGateSpace,
  )), savedSampleIds);
  const activeIdx = Math.min(
    Math.max(0, workspace.activeSample),
    entries.length - 1,
  );
  return { restored, workspace, savedSampleIds, activeIdx };
}

/** How the saved compensated layers come back. */
export type HostedRestoreCompensation =
  /** A version 2 workspace: no compensation state. */
  | { kind: "none" }
  /** Drawn as stored: the layers are not installed, and their bindings are carried in every save. */
  | { kind: "carried"; bindings: Map<string, SampleAssayBinding> }
  /**
   * Prepared from the SCE; `commit` installs them on the samples (absent when there are none).
   * A layer computed from another assay than the one drawn is not installed: its binding is in
   * `keptAside`, carried in every save, and `notInstalled` says which (H-D2).
   */
  | {
    kind: "restored";
    commit?: () => void;
    keptAside: Map<string, SampleAssayBinding>;
    notInstalled: readonly HostedSourceAssayMismatch[];
  };

/**
 * Everything a hosted restore needs, worked out before anything changes: the workspace read onto
 * the samples, its scale maps and context, the workspace id, and the compensated layers prepared.
 * Building it changes no state; the one change it makes to the samples, the arcsinh cofactor the
 * workspace saved for each (restoreSavedCytofCofactors), is undone when a step refuses, and a
 * refusal at any step throws.
 */
export interface HostedRestorePlan<Scales> {
  read: HostedWorkspaceRead;
  scaleLock: boolean;
  scaleMaps: ReadonlyMap<string, Scales>;
  scaleContext: string | null;
  nextWorkspaceId: string;
  compensation: HostedRestoreCompensation;
}

export interface HostedRestoreDeps<Entry, Scales> {
  /** The saved scale maps by context (App's restoredAxisScaleMaps). */
  scaleMapsOf(scales: (WorkspaceFile | WorkspaceFileV3)["scales"], entries: readonly Entry[], activeIdx: number, lockBetweenFiles: boolean): ReadonlyMap<string, Scales>;
  /** The scale context of the active entry (App's axisScaleContextKey). */
  scaleContextOf(entry: Entry, lockBetweenFiles: boolean): string | null;
  makeWorkspaceId(): string;
  /**
   * Prepares the saved compensated layers; the returned function installs them (App's
   * prepareSavedWorkspaceCompensation). A layer computed from another assay than the one drawn is
   * left out and passed to `onSourceMismatch` (H-D2).
   */
  prepareCompensation(
    workspace: WorkspaceFileV3,
    entries: readonly Entry[],
    onSourceMismatch: (mismatch: HostedSourceAssayMismatch, entry: Entry) => void,
  ): Promise<(() => void) | undefined>;
}

/**
 * Prepares the restore of the workspace saved in the SCE (pattern 8 of "GateLab architecture
 * changes against recurring defects"): every step that can refuse runs here, before App changes
 * its scales, its compensation manager, its checkpoint or any sample. A refusal leaves all of
 * them as they were.
 */
export async function prepareHostedRestore<Entry extends { id: string; sample: Sample }, Scales>(
  workspaceEnvelope: GateLabHostWorkspaceEnvelope,
  dataset: GateLabHostDatasetDescriptor,
  entries: readonly Entry[],
  drawnAssay: GateLabHostAssayDescriptor,
  deps: HostedRestoreDeps<Entry, Scales>,
): Promise<HostedRestorePlan<Scales>> {
  const read = await readHostedRestore(workspaceEnvelope, dataset, entries);
  const { workspace, activeIdx } = read;
  // The arcsinh cofactor each sample was saved at, before anything reads it: a CyTOF compensated
  // layer is bound to the cofactor it was applied at, so its identity is checked at that one
  // (H-D1). workspace.samples are the object's samples in its order (readHostedWorkspace pairs
  // them).
  const undoCofactors = restoreSavedCytofCofactors(entries, workspace.samples.length === entries.length ? workspace.samples : []);
  try {
    const scaleLock = workspace.scales.lockBetweenFiles !== false;
    const scaleMaps = deps.scaleMapsOf(workspace.scales, entries, activeIdx, scaleLock);
    const scaleContext = deps.scaleContextOf(entries[activeIdx], scaleLock);
    const nextWorkspaceId = workspace.workspaceId ?? deps.makeWorkspaceId();
    let compensation: HostedRestoreCompensation = { kind: "none" };
    if (workspace.version === WORKSPACE_VERSION_3) {
      // A compensated layer holds linear values beside counts: while an assay is drawn
      // as stored the layers are not installed, and their bindings are carried in every
      // save until a linear assay is drawn again.
      compensation = drawnAssay.coordinateSpace === "display"
        ? {
          kind: "carried",
          bindings: new Map(workspace.samples.flatMap((workspaceSample, index) =>
            workspaceSample.assay.compensatedLayer && entries[index]
              ? [[entries[index].id, workspaceSample.assay] as const]
              : [])),
        }
        : await (async (): Promise<HostedRestoreCompensation> => {
          // A layer computed from another assay than the one drawn (a workspace saved while
          // gatelab_compensated was drawn) is kept aside, as a display assay's is, not refused.
          const keptAside = new Map<string, SampleAssayBinding>();
          const notInstalled: HostedSourceAssayMismatch[] = [];
          const commit = await deps.prepareCompensation(workspace, entries, (mismatch, entry) => {
            notInstalled.push(mismatch);
            const index = entries.indexOf(entry);
            if (index >= 0) keptAside.set(entry.id, workspace.samples[index].assay);
          });
          return { kind: "restored", commit, keptAside, notInstalled };
        })();
    }
    return { read, scaleLock, scaleMaps, scaleContext, nextWorkspaceId, compensation };
  } catch (cause) {
    undoCofactors();
    throw cause;
  }
}

/**
 * Sets each sample to the arcsinh cofactor the workspace saved for it, as a workspace file's open
 * does: a hosted sample drawn from linear counts was built at the default, and a legacy CyTOF gate
 * or a compensated layer saved at another cofactor would otherwise be evaluated, or checked, at
 * that default (H-D1). A sample drawn as stored keeps the cofactor of the host's arcsinh, which
 * its values are in (Sample.setCytofCofactor leaves it). Returns the function that puts back the
 * cofactors the samples had.
 */
export function restoreSavedCytofCofactors(
  entries: readonly { sample: Sample }[],
  savedSamples: readonly SavedSample[],
): () => void {
  const previous = entries.map(({ sample }) => sample.arcsinhCofactor);
  savedSamples.forEach((saved, index) => {
    const cofactor = saved.cytofCofactor;
    if (entries[index] && typeof cofactor === "number" && Number.isFinite(cofactor) && cofactor > 0) {
      entries[index].sample.setCytofCofactor(cofactor);
    }
  });
  return () => entries.forEach(({ sample }, index) => sample.setCytofCofactor(previous[index]));
}

type SavedSample = (WorkspaceFile | WorkspaceFileV3)["samples"][number];

/**
 * Channels GateLab computed for a sample (an image set, a similarity score), saved by value: back
 * before any gate on them is evaluated, as when a workspace file opens. One that does not fit the
 * object's sample (another cell count, a name the object has) is left out, with a console warning.
 * Returns whether any was added.
 */
export function restoreSavedDerivedChannels(
  entries: readonly { name: string; sample: Sample }[],
  savedSamples: readonly SavedSample[],
): boolean {
  let derivedRestored = false;
  savedSamples.forEach((wss, index) => {
    for (const record of wss.derived ?? []) {
      try {
        entries[index].sample.addDerivedChannel(decodeDerivedChannel(record, entries[index].sample.fcs.nEvents));
        derivedRestored = true;
      } catch (cause) {
        console.warn(`${entries[index].name}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
  });
  return derivedRestored;
}

/** The biexponential axes the workspace saved, set on each sample. */
export function applySavedFluorBiex(
  entries: readonly { sample: Sample }[],
  savedSamples: readonly SavedSample[],
): void {
  savedSamples.forEach((wss, index) => {
    entries[index].sample.applyFluorBiex(wss.fluorBiex ?? {}, wss.fluorBiexRecorded ?? {});
  });
}

/** The channel names set in the app; a channel the object's rowData names keeps that name. */
export function applySavedChannelLabels(
  entries: readonly { sample: Sample }[],
  savedSamples: readonly SavedSample[],
  channels: GateLabHostDatasetDescriptor["channels"],
): void {
  savedSamples.forEach((wss, index) => {
    entries[index].sample.applyLabelOverrides(hostedLabelOverrides(wss.labels, channels));
  });
}

/** The status line after a workspace is restored from the SCE. */
export function hostedRestoredStatus(
  workspace: WorkspaceFile | WorkspaceFileV3,
  restored: HostedWorkspaceRestore,
): string {
  // A GatingSet's own hierarchy counts its populations without the root the
  // translation adds; a saved workspace's root is a population of its own.
  const restoredPopulations = Object.keys(workspace.gating.populations).length
    - (restored.sourceFormat === "gatingset-hierarchy" ? 1 : 0);
  return `Restored ${workspace.gating.gate_order.length} gate` +
    `${workspace.gating.gate_order.length === 1 ? "" : "s"} and ` +
    `${restoredPopulations} population` +
    `${restoredPopulations === 1 ? "" : "s"} ` +
    (restored.sourceFormat === "gatingset-hierarchy"
      ? "from the GatingSet's hierarchy"
      : `from ${restored.sourceFormat === "gatelabr-legacy" ? "GateLabR" : "GateLab"} ${hostWords("SCE metadata")}`) +
    (restored.tailoring?.length
      ? ` · with gates of their own on ${restored.tailoring.length} sample` +
        `${restored.tailoring.length === 1 ? "" : "s"}, each opened on its tailored copy: ` +
        restored.tailoring.map(({ sample, gates }) => `${sample} (${gates} gate${gates === 1 ? "" : "s"})`).join(", ")
      : "") +
    (restored.leftOut?.length
      ? ` · not restored: ${restored.leftOut.join("; ")}`
      : "");
}
