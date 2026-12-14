import type { SamplePnnChannel } from "./compensationCompatibility";
import { strToU8, zipSync } from "fflate";
import type { Sample } from "./sample";
import {
  createPortableAssayArchivePlan,
  PORTABLE_ASSAY_MANIFEST_PATH,
  type PortableAssayPlanOptions,
} from "./workspacePortableAssays";
import {
  streamZipEntryByteLength,
  writeStoredZip,
  type AnyStreamZipEntry,
  type StreamZipWriteOptions,
  type ZipChunkSink,
} from "./workspaceArchiveStream";
import { createStoredAssayArchivePlan, type StoredAssayLayerSource } from "./workspaceStoredAssays";
import {
  createOriginalSampleAssayBinding,
  migrateLegacySampleAssayBinding,
  validateSampleAssayBinding,
  validateWorkspaceCompensationState,
  WORKSPACE_COMPENSATION_SCHEMA,
  type SampleAssayBinding,
  type WorkspaceCompensationState,
} from "./workspaceCompensation";
import {
  migrateWorkspaceToV2,
  validateWorkspace,
  WORKSPACE_FORMAT,
  type WorkspaceFile,
  type WorkspaceStorage,
  type WorkspaceSample,
} from "./workspace";
import { assertKnownWorkspaceFeatures, stampWorkspaceV3 } from "./workspaceFeatures";
import { fitsInZip, formatByteSize, storedZipBytes, ZIP_MAX_BYTES } from "./flowjoExportFolder";

export const WORKSPACE_VERSION_3 = 3 as const;

export type WorkspaceSampleV3 = Omit<WorkspaceSample, "compensationOn"> & {
  assay: SampleAssayBinding;
};

export type WorkspaceFileV3 = Omit<WorkspaceFile, "version" | "samples"> & {
  version: typeof WORKSPACE_VERSION_3;
  samples: WorkspaceSampleV3[];
  compensation: WorkspaceCompensationState;
};

export interface WorkspaceV3SampleRestoreContext {
  readonly sampleChannels: readonly SamplePnnChannel[];
  readonly instrumentKind: "flow" | "cytof";
}

export type WorkspaceV3SampleRestoreContexts = Readonly<
  Record<string, WorkspaceV3SampleRestoreContext>
>;

export type WorkspaceV3ValidationCode =
  | "unrecognized-workspace"
  | "unsupported-workspace-version"
  | "invalid-workspace-v3"
  | "invalid-workspace-sample"
  | "unsafe-legacy-compensation"
  | "invalid-compensation-state"
  | "invalid-sample-assay";

export class WorkspaceV3ValidationError extends Error {
  readonly code: WorkspaceV3ValidationCode;
  readonly sampleIndex?: number;
  readonly dataPath?: string;
  override readonly cause?: unknown;

  constructor(
    code: WorkspaceV3ValidationCode,
    message: string,
    details: { readonly sampleIndex?: number; readonly dataPath?: string; readonly cause?: unknown } = {},
  ) {
    super(`Invalid GateLab workspace v3: ${message}`);
    this.name = "WorkspaceV3ValidationError";
    this.code = code;
    this.sampleIndex = details.sampleIndex;
    this.dataPath = details.dataPath;
    this.cause = details.cause;
  }
}

function invalid(
  code: WorkspaceV3ValidationCode,
  message: string,
  details: { readonly sampleIndex?: number; readonly dataPath?: string; readonly cause?: unknown } = {},
): never {
  throw new WorkspaceV3ValidationError(code, message, details);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function assertObjectKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  allowed: readonly string[],
  label: string,
  code: WorkspaceV3ValidationCode,
  details: { readonly sampleIndex?: number; readonly dataPath?: string } = {},
): void {
  const missing = required.filter((key) => !Object.prototype.hasOwnProperty.call(value, key));
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (missing.length > 0 || extra.length > 0) {
    invalid(
      code,
      `${label} has an invalid field set.` +
        (missing.length > 0 ? ` Missing: ${missing.join(", ")}.` : "") +
        (extra.length > 0 ? ` Unexpected: ${extra.join(", ")}.` : ""),
      details,
    );
  }
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch (cause) {
    invalid("invalid-workspace-v3", "workspace state must be JSON-serializable.", { cause });
  }
}

const WORKSPACE_V3_REQUIRED_KEYS = [
  "format",
  "version",
  "savedAt",
  "app",
  "samples",
  "activeSample",
  "gating",
  "scales",
  "display",
  "compensation",
] as const;

const WORKSPACE_V3_ALLOWED_KEYS = [
  ...WORKSPACE_V3_REQUIRED_KEYS,
  "workspaceId",
  "illustration",
  "illustrationPresets",
  // The Strategy tab's controls (workspace.ts). Left off this list, a workspace with a
  // compensation profile refused to reopen once the Strategy tab had been opened.
  "strategy",
  "layout",
  "metadataColumns",
  "populationMetadata",
  "populationMetaColumns",
  // The Plotting tab's saved state (#217). Every top-level key the saver writes must be listed
  // here, or a workspace with a compensation profile refuses to reopen with "Unexpected: …".
  "plotting",
  // The Plotting tab's named charts (workspace.ts WorkspacePlottingCharts).
  "plottingCharts",
  // The workspace's figure style (figureStyle.ts), written only when it is not the defaults.
  // Display only: nothing in gating reads it.
  "figureStyle",
  // What the workspace needs of the GateLab that opens it (workspaceFeatures.ts). GateLab 0.8.3
  // does not list it, and so refuses a workspace it would otherwise misread.
  "requiredFeatures",
  // The SCE assay a hosted workspace was drawn from (workspace.ts). Left off this list, a hosted
  // workspace with a compensation lineage was refused on reopening and then overwritten.
  "hostedAssayId",
  "hostedChannelTransforms",
  // The MIFlowCyt items only the author can supply (reports/miflowcytAuthor.ts). Report text
  // only: nothing in gating reads it.
  "miflowcytAuthor",
  // The count below which Statistics and the population tree grey a population
  // (reports/populationChecks.ts). Display only: nothing in gating reads it.
  "minEvents",
  // Why each tailored gate was tailored, as the user gave it (reports/tailoringReport.ts). Text
  // only: nothing in gating reads it.
  "tailoringReasons",
  // The gating saved by name, to return to (gatingStates.ts, Workspace → Gating states…). Read
  // back by readGatingStates; nothing in this workspace's gating reads it. Left off this list, a
  // workspace with a compensation profile and a saved state refused to reopen (2026-11-26).
  "gatingStates",
  // How the app was being looked at when saved: the tab, pooling, selection, colouring and the
  // Gating tab's further plots (workspaceViewState.ts). Display only: nothing in gating reads it.
  // The saver writes it on every save; left off this list, every workspace with a compensation
  // profile saved by 0.11.3 or 0.11.4 refused to reopen ("Unexpected: viewState").
  "viewState",
] as const;

const SAMPLE_V3_REQUIRED_KEYS = ["fileName", "dataPath", "logicleW", "assay"] as const;
// Every key the saver writes per sample (App.tsx buildWorkspaceFile) must be listed here, or a
// workspace saved by the app refuses to reopen: `scatterLinear` and `fluorArcsinh` were added to
// the saver and to validateWorkspace() in 0.7.0 but not to this list, so a workspace saved from
// 0.7.0 onwards failed with "sample 1 has an invalid field set. Unexpected: scatterLinear,
// fluorArcsinh" (nPhos4, 2026-09-03). Their shape is checked by validateWorkspace() below.
const SAMPLE_V3_ALLOWED_KEYS = [
  ...SAMPLE_V3_REQUIRED_KEYS,
  "sampleId",
  "scatterCofactor",
  "scatterLinear",
  "fluorArcsinh",
  "fluorBiex",
  "fluorBiexRecorded",
  "cytofCofactor",
  "instrumentMode",
  "labels",
  "metadata",
  "division",
  "hierarchyId",
  // A file's group (#236). Missed here when the saver gained it, so a workspace with a group
  // refused to reopen: "sample 1 has an invalid field set. Unexpected: groupId" (2026-09-16).
  "groupId",
  // The file's acquisition keywords, which relinking checks a same-named file against.
  "identity",
  // A matrix the file is compensated with that is not its own (WorkspaceSample.externalSpillover).
  "externalSpillover",
  // Channels GateLab computed for the file, and its attached cell images (workspaceRecords.ts).
  // Left off this list, a workspace with either refused to reopen: "Unexpected: derived".
  "derived",
  "images",
] as const;

/**
 * Convert an already validated v2 workspace without changing any non-compensation JSON value.
 * Legacy compensated state is intentionally blocked until FCS-assisted reconstruction exists.
 */
export function migrateWorkspaceV2ToV3(workspace: WorkspaceFile): WorkspaceFileV3 {
  validateWorkspace(workspace);
  const cloned = cloneJson(workspace);
  const samples: WorkspaceSampleV3[] = cloned.samples.map((sample, index) => {
    let assay: SampleAssayBinding;
    try {
      assay = migrateLegacySampleAssayBinding(sample.compensationOn);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      invalid(
        "unsafe-legacy-compensation",
        `sample ${index + 1} cannot be migrated safely: ${detail}`,
        { sampleIndex: index, dataPath: sample.dataPath, cause },
      );
    }
    const { compensationOn: _legacyCompensationOn, ...rest } = sample;
    return { ...rest, assay };
  });
  const { version: _legacyVersion, samples: _legacySamples, ...rest } = cloned;
  return {
    ...rest,
    version: WORKSPACE_VERSION_3,
    samples,
    compensation: {
      schema: WORKSPACE_COMPENSATION_SCHEMA,
      lineages: [],
    },
  };
}

/**
 * Validate a v3 workspace and, for every retained compensated layer, prove that the freshly
 * parsed FCS identity mapping can reconstruct the exact persisted scientific state.
 */
export async function validateWorkspaceV3(
  untrusted: unknown,
  sampleContexts: WorkspaceV3SampleRestoreContexts = {},
): Promise<WorkspaceFileV3> {
  if (!isRecord(untrusted) || untrusted.format !== WORKSPACE_FORMAT) {
    invalid("unrecognized-workspace", "unrecognized workspace format.");
  }
  if (untrusted.version !== WORKSPACE_VERSION_3) {
    invalid(
      "unsupported-workspace-version",
      `expected version 3 but found '${String(untrusted.version)}'.`,
    );
  }
  assertObjectKeys(
    untrusted,
    WORKSPACE_V3_REQUIRED_KEYS,
    WORKSPACE_V3_ALLOWED_KEYS,
    "workspace",
    "invalid-workspace-v3",
  );
  try {
    assertKnownWorkspaceFeatures(untrusted.requiredFeatures);
  } catch (cause) {
    invalid("unsupported-workspace-version", cause instanceof Error ? cause.message : String(cause), { cause });
  }
  if (typeof untrusted.savedAt !== "string" || typeof untrusted.app !== "string") {
    invalid("invalid-workspace-v3", "savedAt and app must be strings.");
  }
  if (!Array.isArray(untrusted.samples)) {
    invalid("invalid-workspace-v3", "samples must be an array.");
  }
  for (let index = 0; index < untrusted.samples.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(untrusted.samples, index)) {
      invalid("invalid-workspace-v3", "samples must not contain sparse entries.");
    }
  }

  const cloned = cloneJson(untrusted) as Record<string, unknown>;
  const rawSamples = cloned.samples as unknown[];
  const sampleParts: Array<{ common: Omit<WorkspaceSampleV3, "assay">; assay: unknown }> = [];
  for (let index = 0; index < rawSamples.length; index++) {
    if (!isRecord(rawSamples[index])) {
      invalid("invalid-workspace-sample", `sample ${index + 1} must be an object.`, {
        sampleIndex: index,
      });
    }
    const sample = rawSamples[index] as Record<string, unknown>;
    const dataPath = typeof sample.dataPath === "string" ? sample.dataPath : undefined;
    assertObjectKeys(
      sample,
      SAMPLE_V3_REQUIRED_KEYS,
      SAMPLE_V3_ALLOWED_KEYS,
      `sample ${index + 1}`,
      "invalid-workspace-sample",
      { sampleIndex: index, dataPath },
    );
    const { assay, ...common } = sample;
    sampleParts.push({
      common: common as unknown as Omit<WorkspaceSampleV3, "assay">,
      assay,
    });
  }

  const { compensation: _compensation, version: _version, samples: _samples, requiredFeatures: _features, ...commonWorkspace } =
    cloned as typeof cloned & { requiredFeatures?: unknown };
  const v2Surrogate = {
    ...commonWorkspace,
    version: 2,
    samples: sampleParts.map(({ common }) => ({ ...common, compensationOn: false })),
  } as WorkspaceFile;
  try {
    validateWorkspace(v2Surrogate);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    invalid("invalid-workspace-v3", detail, { cause });
  }

  let compensation: Awaited<ReturnType<typeof validateWorkspaceCompensationState>>;
  try {
    compensation = await validateWorkspaceCompensationState(cloned.compensation);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    invalid("invalid-compensation-state", detail, { cause });
  }

  const samples: WorkspaceSampleV3[] = sampleParts.map(({ common, assay }, index) => {
    const context = sampleContexts[common.dataPath];
    if (
      context &&
      (common.instrumentMode === "flow" || common.instrumentMode === "cytof") &&
      context.instrumentKind !== common.instrumentMode
    ) {
      invalid(
        "invalid-sample-assay",
        `sample ${index + 1} context says ${context.instrumentKind} but its persisted instrument override is ${common.instrumentMode}.`,
        { sampleIndex: index, dataPath: common.dataPath },
      );
    }
    let canonicalAssay: SampleAssayBinding;
    try {
      canonicalAssay = validateSampleAssayBinding(
        assay,
        compensation,
        context
          ? {
              sampleChannels: context.sampleChannels,
              instrumentKind: context.instrumentKind,
              expectedCytofCofactor: common.cytofCofactor ?? 5,
            }
          : {},
      );
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      invalid("invalid-sample-assay", `sample ${index + 1}: ${detail}`, {
        sampleIndex: index,
        dataPath: common.dataPath,
        cause,
      });
    }
    return { ...common, assay: canonicalAssay };
  });

  return {
    ...(commonWorkspace as unknown as Omit<WorkspaceFileV3, "version" | "samples" | "compensation">),
    version: WORKSPACE_VERSION_3,
    samples,
    compensation,
  };
}

/** Exact version dispatcher for migration and future-version rejection. */
export async function migrateWorkspaceToV3(
  raw: unknown,
  sampleContexts: WorkspaceV3SampleRestoreContexts = {},
): Promise<WorkspaceFileV3> {
  if (!isRecord(raw) || raw.format !== WORKSPACE_FORMAT) {
    invalid("unrecognized-workspace", "unrecognized workspace format.");
  }
  if (raw.version === WORKSPACE_VERSION_3) {
    return validateWorkspaceV3(raw, sampleContexts);
  }
  if (raw.version !== 1 && raw.version !== 2) {
    invalid(
      "unsupported-workspace-version",
      `unsupported workspace version '${String(raw.version)}'; GateLab supports migration through version 3.`,
    );
  }
  let v2: WorkspaceFile;
  try {
    v2 = migrateWorkspaceToV2(raw);
    validateWorkspace(v2);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    invalid("invalid-workspace-v3", `legacy workspace is invalid: ${detail}`, { cause });
  }
  return validateWorkspaceV3(migrateWorkspaceV2ToV3(v2));
}

export function newEmptyWorkspaceCompensationState(): WorkspaceCompensationState {
  return Object.freeze({
    schema: WORKSPACE_COMPENSATION_SCHEMA,
    lineages: Object.freeze([]),
  });
}

export function newOriginalWorkspaceSampleAssay(): SampleAssayBinding {
  return createOriginalSampleAssayBinding();
}

function assertPackableV3(workspace: WorkspaceFileV3): void {
  if (
    workspace?.format !== WORKSPACE_FORMAT ||
    workspace.version !== WORKSPACE_VERSION_3 ||
    !Array.isArray(workspace.samples) ||
    workspace.samples.length === 0 ||
    workspace.compensation?.schema !== WORKSPACE_COMPENSATION_SCHEMA
  ) {
    throw new Error("Invalid GateLab workspace v3: cannot pack malformed state.");
  }
}

/** Pack an already validated v3 workspace and its original FCS byte sources. */
export function packWorkspaceV3(
  workspace: WorkspaceFileV3,
  fcsByPath: Record<string, Uint8Array>,
  gatingMLXml?: string,
): Uint8Array {
  assertPackableV3(workspace);
  const files: Record<string, Uint8Array> = {
    "workspace.json": strToU8(JSON.stringify(stampWorkspaceV3(workspace), null, 2)),
  };
  for (const sample of workspace.samples) {
    const bytes = fcsByPath[sample.dataPath];
    if (!(bytes instanceof Uint8Array)) {
      throw new Error(
        `Invalid GateLab workspace v3: bundled FCS data is missing for "${sample.fileName}" (${sample.dataPath}).`,
      );
    }
    files[sample.dataPath] = bytes;
  }
  if (gatingMLXml) files["gates.gatingml.xml"] = strToU8(gatingMLXml);
  return zipSync(files, { level: 6 });
}

export function packWorkspaceV3Reference(workspace: WorkspaceFileV3): Uint8Array {
  assertPackableV3(workspace);
  return strToU8(JSON.stringify(stampWorkspaceV3(workspace), null, 2));
}

export function packWorkspaceV3ForStorage(
  workspace: WorkspaceFileV3,
  fcsByPath: Record<string, Uint8Array>,
  storage: WorkspaceStorage,
  gatingMLXml?: string,
): Uint8Array {
  return storage === "bundle"
    ? packWorkspaceV3(workspace, fcsByPath, gatingMLXml)
    : packWorkspaceV3Reference(workspace);
}

export interface PortableWorkspaceV3SampleSource {
  readonly dataPath: string;
  readonly fcsBytes: Uint8Array;
  readonly sample: Sample;
}

export interface PortableWorkspaceV3ArchivePlan {
  readonly entries: readonly AnyStreamZipEntry[];
  readonly payloadByteLength: number;
  readonly embeddedAssayCount: number;
  /** Layers written under `stored-assays/` (workspaceStoredAssays.ts): matrices applied but not in use. */
  readonly storedAssayCount?: number;
}

/** Build the hash-bound, self-contained v3 bundle plan without copying large FCS/assay arrays. */
export async function createPortableWorkspaceV3ArchivePlan(
  workspace: WorkspaceFileV3,
  sources: readonly PortableWorkspaceV3SampleSource[],
  gatingMLXml?: string,
  options: PortableAssayPlanOptions = {},
  /** Compensated values of matrices applied to a file and not in use, written after everything else. */
  storedLayers: readonly StoredAssayLayerSource[] = [],
): Promise<PortableWorkspaceV3ArchivePlan> {
  assertPackableV3(workspace);
  const dataPaths = new Set(workspace.samples.map(({ dataPath }) => dataPath));
  for (const layer of storedLayers) {
    if (!dataPaths.has(layer.dataPath)) {
      throw new Error(`A stored compensated layer names '${layer.dataPath}', which is not a file of this workspace.`);
    }
  }
  const portable = await createPortableAssayArchivePlan(workspace, sources, options);
  const stored = createStoredAssayArchivePlan(storedLayers);
  const entries: AnyStreamZipEntry[] = [
    Object.freeze({
      path: "workspace.json",
      bytes: strToU8(JSON.stringify(stampWorkspaceV3(workspace), null, 2)),
    }),
    // The manifest precedes large payloads so streamed readers can allocate exact buffers.
    Object.freeze({ path: PORTABLE_ASSAY_MANIFEST_PATH, bytes: portable.manifestBytes }),
    ...portable.fcsFiles,
  ];
  if (gatingMLXml) {
    entries.push(Object.freeze({ path: "gates.gatingml.xml", bytes: strToU8(gatingMLXml) }));
  }
  entries.push(...portable.assayFiles);
  if (stored) entries.push(...stored.entries);
  return Object.freeze({
    entries: Object.freeze(entries),
    payloadByteLength: entries.reduce((sum, entry) => sum + streamZipEntryByteLength(entry), 0),
    embeddedAssayCount: portable.manifest.samples.filter(({ assay }) => assay !== null).length,
    storedAssayCount: stored?.manifest.layers.length ?? 0,
  });
}

/** Stream a portable bundle to disk or a Blob-part sink with bounded transient memory. */
export async function writePortableWorkspaceV3Archive(
  plan: PortableWorkspaceV3ArchivePlan,
  sink: ZipChunkSink,
  options: StreamZipWriteOptions = {},
): Promise<void> {
  // Refused before a byte is written where it would not fit: fflate writes no ZIP64, so an
  // archive past 4 GB would be corrupt and could not be reopened.
  const size = storedZipBytes(plan.entries.map((e) => ({ path: e.path, byteLength: streamZipEntryByteLength(e) })));
  if (!fitsInZip({ zipBytes: size, fileCount: plan.entries.length - 1 })) {
    throw new Error(
      `The workspace bundle comes to ${formatByteSize(size)} in ${plan.entries.length} files, more than one .zip can hold ` +
        `(${formatByteSize(ZIP_MAX_BYTES)}, ${0xffff} files); nothing was written.`,
    );
  }
  await writeStoredZip(plan.entries, sink, options);
}
