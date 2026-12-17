import type { WorkspaceFile, WorkspaceSample } from "./workspace";
import type { WorkspaceFileV3, WorkspaceSampleV3 } from "./workspaceV3";

/**
 * The keys a GateLab workspace holds, in one registry read by the saver (buildWorkspaceFile,
 * through registeredWorkspaceKeys) and by the version 3 reader
 * (workspaceV3.ts, whose allowed and required key lists are derived from it).
 *
 * The version 3 reader refuses a workspace with a key it does not list. Each time the saver gained
 * a key the reader's hand-kept list did not, every workspace with a compensation profile refused to
 * reopen: `strategy`, `plotting`, `hostedAssayId`, `groupId`, `scatterLinear`/`fluorArcsinh`,
 * `derived`, `gatingStates`, and `viewState` (PERS-1, every save from 0.11.3). A key added to the
 * saver without an entry here now does not compile, and the reader accepts every key listed here.
 */
export interface WorkspaceKeyEntry {
  /** The version 3 reader refuses a workspace without it. Every other key is optional. */
  readonly required: boolean;
  /** What writes the key, and when. */
  readonly writtenBy: string;
}

const saver = "buildWorkspaceFile";

/** The top-level keys of a workspace, versions 2 and 3. */
export const WORKSPACE_KEYS = {
  format: { required: true, writtenBy: `${saver}, always` },
  version: { required: true, writtenBy: `${saver}, always (2, or 3 with a compensation profile)` },
  savedAt: { required: true, writtenBy: `${saver}, always` },
  app: { required: true, writtenBy: `${saver}, always ("GateLab <version>"); nothing reads it back as a fixed string` },
  samples: { required: true, writtenBy: `${saver}, always; each sample's keys are in WORKSPACE_SAMPLE_KEYS` },
  activeSample: { required: true, writtenBy: `${saver}, always` },
  gating: { required: true, writtenBy: `${saver}, always` },
  scales: { required: true, writtenBy: `${saver}, always` },
  display: { required: true, writtenBy: `${saver}, always` },
  compensation: { required: true, writtenBy: `${saver}, version 3 only` },
  workspaceId: { required: false, writtenBy: `${saver}, always (optional in older workspaces)` },
  illustration: { required: false, writtenBy: `${saver}, when the Illustration tab has settings` },
  illustrationPresets: { required: false, writtenBy: `${saver}, always` },
  strategy: {
    required: false,
    writtenBy: `${saver}, once the Strategy tab has been opened (left off the reader's list, a workspace with a compensation profile refused to reopen)`,
  },
  layout: { required: false, writtenBy: `${saver}, always` },
  metadataColumns: { required: false, writtenBy: `${saver}, always` },
  populationMetadata: { required: false, writtenBy: `${saver}, always` },
  populationMetaColumns: { required: false, writtenBy: `${saver}, always` },
  plotting: { required: false, writtenBy: `${saver}, always: the Plotting tab's saved state (#217)` },
  plottingCharts: { required: false, writtenBy: `${saver}, always: the Plotting tab's named charts` },
  figureStyle: { required: false, writtenBy: `${saver}, when not the defaults (figureStyle.ts); display only` },
  requiredFeatures: {
    required: false,
    writtenBy: "workspaceFeatures.ts stampWorkspaceV3 at packing, and GateLabR; what the workspace needs of the GateLab that opens it",
  },
  hostedAssayId: {
    required: false,
    writtenBy: `${saver}, in a hosted session: the SCE assay drawn from (left off the reader's list, a hosted workspace with a compensation lineage was refused and then overwritten)`,
  },
  hostedChannelTransforms: { required: false, writtenBy: `${saver}, in a hosted session: the axes as drawn, for R` },
  miflowcytAuthor: {
    required: false,
    writtenBy: `${saver} as MIFLOWCYT_AUTHOR_FIELD, when the author has typed any item (reports/miflowcytAuthor.ts); report text only`,
  },
  minEvents: {
    required: false,
    writtenBy: `${saver} as MIN_EVENTS_FIELD, when set (reports/populationChecks.ts); display only`,
  },
  tailoringReasons: {
    required: false,
    writtenBy: `${saver} as TAILORING_REASONS_FIELD, when a tailored gate has a reason (reports/tailoringReport.ts); text only`,
  },
  gatingStates: {
    required: false,
    writtenBy: `${saver} as GATING_STATES_FIELD, when a gating state is saved by name (gatingStates.ts); read back by readGatingStates (left off the reader's list, refused 2026-11-26)`,
  },
  viewState: {
    required: false,
    writtenBy: `${saver} as VIEW_STATE_FIELD, on every save (workspaceViewState.ts); display only (left off the reader's list from 0.11.3: PERS-1)`,
  },
} as const satisfies Record<keyof WorkspaceFile | keyof WorkspaceFileV3, WorkspaceKeyEntry> & Record<string, WorkspaceKeyEntry>;

export type WorkspaceKey = keyof typeof WORKSPACE_KEYS;

/** The keys of one sample record (workspaceRecords.ts workspaceSampleRecord, through the saver). */
export const WORKSPACE_SAMPLE_KEYS = {
  fileName: { required: true, writtenBy: "workspaceSampleRecord, always" },
  dataPath: { required: true, writtenBy: "workspaceSampleRecord, always" },
  logicleW: { required: true, writtenBy: "workspaceSampleRecord, always" },
  assay: { required: true, writtenBy: `${saver}, version 3 only (in place of compensationOn)` },
  compensationOn: { required: false, writtenBy: "workspaceSampleRecord, version 2 only; the version 3 reader refuses it" },
  sampleId: { required: false, writtenBy: "workspaceSampleRecord, always" },
  scatterCofactor: { required: false, writtenBy: "workspaceSampleRecord" },
  scatterLinear: { required: false, writtenBy: "workspaceSampleRecord since 0.7.0 (left off the reader's list: refused, 2026-09-03)" },
  fluorArcsinh: { required: false, writtenBy: "workspaceSampleRecord since 0.7.0 (as scatterLinear)" },
  fluorBiex: { required: false, writtenBy: "workspaceSampleRecord" },
  fluorBiexRecorded: { required: false, writtenBy: "workspaceSampleRecord" },
  cytofCofactor: { required: false, writtenBy: "workspaceSampleRecord" },
  instrumentMode: { required: false, writtenBy: "workspaceSampleRecord" },
  labels: { required: false, writtenBy: "workspaceSampleRecord" },
  metadata: { required: false, writtenBy: "workspaceSampleRecord" },
  division: { required: false, writtenBy: "workspaceSampleRecord" },
  hierarchyId: { required: false, writtenBy: "workspaceSampleRecord" },
  groupId: { required: false, writtenBy: "workspaceSampleRecord, a file's group (#236; left off the reader's list: refused, 2026-09-16)" },
  identity: { required: false, writtenBy: "workspaceSampleRecord: the acquisition keywords relinking checks" },
  externalSpillover: { required: false, writtenBy: "workspaceSampleRecord: a matrix that is not the file's own" },
  derived: { required: false, writtenBy: "workspaceSampleRecord: channels GateLab computed (left off the reader's list: refused)" },
  images: { required: false, writtenBy: "workspaceSampleRecord: attached cell images" },
} as const satisfies Record<keyof WorkspaceSample | keyof WorkspaceSampleV3, WorkspaceKeyEntry> & Record<string, WorkspaceKeyEntry>;

export type WorkspaceSampleKey = keyof typeof WORKSPACE_SAMPLE_KEYS;

function keysWhere<K extends string>(registry: Readonly<Record<K, WorkspaceKeyEntry>>, required: boolean | null, without: readonly K[] = []): readonly K[] {
  return Object.freeze((Object.keys(registry) as K[]).filter((key) =>
    !without.includes(key) && (required === null || registry[key].required === required)));
}

/** The keys the version 3 reader requires, and every key it accepts. */
export const WORKSPACE_V3_REQUIRED_KEYS = keysWhere(WORKSPACE_KEYS, true);
export const WORKSPACE_V3_ALLOWED_KEYS = keysWhere(WORKSPACE_KEYS, null);
/** A version 3 sample carries `assay` in place of the version 2 `compensationOn`. */
export const SAMPLE_V3_REQUIRED_KEYS = keysWhere(WORKSPACE_SAMPLE_KEYS, true);
export const SAMPLE_V3_ALLOWED_KEYS = keysWhere(WORKSPACE_SAMPLE_KEYS, null, ["compensationOn"]);

/**
 * The workspace object unchanged. Typed so that a top-level key not in WORKSPACE_KEYS does not
 * compile: the saver passes the object it builds through this.
 */
export function registeredWorkspaceKeys<T extends object>(workspace: T & Record<Exclude<keyof T, WorkspaceKey>, never>): T {
  return workspace;
}
