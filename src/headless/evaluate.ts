// evaluate.ts — a GateLab workspace evaluated for a host such as GateLabR, which has no gating
// engine of its own: the workspace, what each sample is, and every population's membership, in the
// payload the host already stores after "Save to SCE".
//
// The workspace is opened by the headless runner's own steps (workspace.ts openWorkspaceState),
// and memberships are read the way the app reads them for an explicit hosted save
// (host/hostedMemberships.ts buildHostedMemberships): every population of every hierarchy, each
// sample gated under the tree it is assigned (the tree, its group's copy or its own tailored copy).
// Nothing here decides membership; the store's recompute does, as in the app.
//
// It runs in plain Node from the embed build (dist-embed/gatelab-embed.js), with no DOM: the
// .gatelab reader, the FCS reader and the store need none. Gating-ML and FlowJo files, which need
// a DOM parser, are not read here.
//
// Asked to (compensatedColumns), it also hands over each sample's compensated values, the columns
// the gates were evaluated on, as GateLab's engine computed them on opening: a flow matrix from the
// file or the workspace, a portable bundle's carried values, or a profile's layer computed as the
// app recomputes it. A host keeps them beside the file's own values rather than solving them again
// with another solver, whose values an event on a gate edge could fall the other side of.

import { fileHierarchyId } from "../engine/hierarchies";
import { recomputeGating } from "../store";
import {
  buildHostedMemberships,
  gatingStateForTree,
  notEvaluatedNotes,
  type HierarchyTree,
  type HostedMembershipSample,
} from "../host/hostedMemberships";
import type { GateLabHostWorkspaceMemberships } from "../host/workspaceContract";
import type { Sample } from "../engine/sample";
import { CompensationManager } from "../engine/compensationManager";
import { validateAndCanonicalizeCompensationMatrix, type FlowSolverSettingsInput, type NnlsSolverSettingsInput } from "../engine/compensationProfile";
import {
  createCompensationBaselineProfile,
  type CompensationProfileOrigin,
  type CompensationProfileRecord,
} from "../engine/compensationProfileRecord";
import { DEFAULT_FLOW_SOLVER_SETTINGS } from "../engine/flowCompensationEngine";
import { SAMPLE_ASSAY_BINDING_SCHEMA, WORKSPACE_COMPENSATION_SCHEMA, type PersistedCompensatedLayerBinding } from "../engine/workspaceCompensation";
import { WORKSPACE_VERSION_3, validateWorkspaceV3, type WorkspaceV3SampleRestoreContexts } from "../engine/workspaceV3";
import { R_EXTERNAL_PRECOMPUTED_SOLVER_VERSION } from "../host/compensationContract";
import { HeadlessError, type Refusal } from "./headless";
import { openWorkspaceState, type FcsInput } from "./workspace";

export const WORKSPACE_EVALUATION_FORMAT = "gatelab-workspace-evaluation" as const;
export const WORKSPACE_EVALUATION_VERSION = 1 as const;

type Bytes = Uint8Array | ArrayBuffer;

/** An FCS file given with a linked workspace: matched by name and recorded acquisition. */
export interface WorkspaceFcsFile {
  /** The file's name, as the workspace declares it (a basename). */
  name: string;
  bytes: Bytes;
  /** Where it was read from, for messages; the name when absent. */
  path?: string;
}

/**
 * What to evaluate: the bytes of a .gatelab file (a portable bundle, or a linked workspace with
 * its FCS files), or a workspace JSON with its FCS files.
 */
export type WorkspaceArchiveInput =
  | Bytes
  | {
      /** The .gatelab bytes, or the workspace JSON as text. */
      workspace: Bytes | string;
      /** The FCS files a linked workspace declares; none for a portable bundle. */
      fcs?: readonly WorkspaceFcsFile[];
      /** For messages: where the workspace came from. */
      path?: string;
    };

/** One column of a sample's FCS file, or a channel GateLab derived and saved with the workspace. */
export interface EvaluatedColumn {
  /** The channel key gates, scales and labels name; null for a column the app does not offer (a raw spectral detector of an unmixed file). */
  key: string | null;
  /** $PnN */
  pnn: string;
  /** $PnS, or null when the file states none. */
  pns: string | null;
  /** The Panel-tab label, where the workspace gives the channel one. */
  label?: string;
  /** 0-based column in the FCS file; null for a derived channel, which the FCS file does not hold. */
  fcsColumn: number | null;
  /** True for a channel GateLab computed and saved by value with the workspace. */
  derived?: true;
}

/** Where a sample's compensated values came from. */
export type CompensatedColumnsSource =
  /** A layer bound to a compensation profile the workspace holds (version 3). */
  | { kind: "profile"; profileId: string; profileHash: string }
  /** A spillover matrix: the file's own ($SPILLOVER) or one saved with the workspace. */
  | {
      kind: "matrix";
      origin: "fcs" | "workspace";
      /** The workspace matrix's name; absent for the file's own. */
      label?: string;
      /** $PnN of each row and column, in the matrix's order. */
      pnns: string[];
      /** Row i spills into column j, as $SPILLOVER states it. */
      matrix: number[][];
    };

/**
 * A sample's compensated columns, written as one file through the caller's `write`: the event values
 * of each column listed, little-endian float32, one column after another (channel-major). A column
 * not listed is the file's own value, uncompensated.
 */
export interface CompensatedColumnsFile {
  /** The path given to `write`. */
  path: string;
  encoding: "float32-le";
  layout: "channel-major";
  eventCount: number;
  byteLength: number;
  /** True when the gates are evaluated on these values (the sample's active layer). */
  active: boolean;
  source: CompensatedColumnsSource;
  columns: { key: string; pnn: string; fcsColumn: number }[];
  /** The profile adoptedWorkspaceJson binds these values to (WorkspaceEvaluation.adoptedWorkspaceJson). */
  adoptedProfileId: string;
}

/** What evaluateWorkspaceArchive does besides evaluating. */
export interface EvaluateWorkspaceOptions {
  /**
   * Hand each sample that holds a compensated layer to `write` as one float32 file
   * (CompensatedColumnsFile), and describe it on the sample as `compensatedColumns`. The path is
   * relative: `compensated/<n>.f32`, n the sample's position from 1.
   */
  compensatedColumns?: { write: (path: string, bytes: Uint8Array) => void | Promise<void> };
}

export interface EvaluatedSample {
  /** The id the workspace and the memberships know the sample by. */
  sampleId: string;
  fileName: string;
  /** Where a portable bundle holds the file, or the name a linked workspace declares. */
  dataPath: string;
  eventCount: number;
  instrument: "flow" | "cytof";
  /** Whether the gates are evaluated on compensated values for this sample. */
  compensation: boolean;
  /** The hierarchy the sample is gated under: the tree, its group's copy or its own tailored copy. */
  hierarchyId: string;
  columns: EvaluatedColumn[];
  /** As the headless runner records them per file (report.json files[].refusals). */
  refusals: Refusal[];
  /** The compensated values written, when asked for and the sample holds a compensated layer. */
  compensatedColumns?: CompensatedColumnsFile;
}

export interface WorkspaceEvaluation {
  format: typeof WORKSPACE_EVALUATION_FORMAT;
  version: typeof WORKSPACE_EVALUATION_VERSION;
  storage: "bundle" | "reference";
  /** The workspace JSON as saved, as text, so a host can store it without re-encoding. */
  workspaceJson: string;
  /** Saved channel keys the files now read differently, restated as the app restates them on open. */
  channelKeyRemap: Record<string, string>;
  samples: EvaluatedSample[];
  /** Every population of every hierarchy over every sample, as GateLabR stores it. */
  memberships: GateLabHostWorkspaceMemberships;
  /** What the opening said that is not a refusal, and each population not evaluated for a sample. */
  notes: string[];
  /**
   * With compensatedColumns, when any sample's values were handed over: the workspace restated as
   * version 3 for a host that keeps those values as an assay of its own and adopts them, as
   * GateLabR adopts an existing compensated assay. Each such sample's layer is bound, on the
   * layer it was opened on, to a profile of the matrix GateLab compensated it with, identified as
   * values computed elsewhere (solver r-external-precomputed-v1), and the profile is added to the
   * workspace's compensation lineages; the rest is as saved. Validated as GateLab validates a
   * version 3 workspace it opens. Its bindings name the FCS files' columns.
   */
  adoptedWorkspaceJson?: string;
}

const asBytes = (b: Bytes): Uint8Array => (b instanceof Uint8Array ? b : new Uint8Array(b));

function isBytes(v: unknown): v is Bytes {
  return v instanceof Uint8Array || v instanceof ArrayBuffer;
}

/**
 * Open a .gatelab workspace with GateLab's engine and return the workspace, each sample's columns,
 * and every population's membership for every hierarchy, packed LSB-first as GateLabR stores them.
 *
 * A compensated layer kept by reference to a compensation profile is computed as the app computes
 * it on reopening (workspace.ts computeProfileLayers); a portable bundle's carried values are used
 * as they are. With `options.compensatedColumns`, each sample's compensated values are also handed
 * to the caller as a float32 file (CompensatedColumnsFile).
 *
 * Refused, with the headless runner's message, where the runner refuses: a linked workspace whose
 * FCS files are not all given or cannot be told apart, FCS files given with a portable bundle, and
 * a sample gated on a layer of a profile whose values another solver computed (GateLabR's), which
 * GateLab's engine does not compute.
 */
export async function evaluateWorkspaceArchive(input: WorkspaceArchiveInput, options: EvaluateWorkspaceOptions = {}): Promise<WorkspaceEvaluation> {
  let bytes: Uint8Array;
  let fcs: FcsInput[] = [];
  let path = "the workspace";
  if (isBytes(input)) {
    bytes = asBytes(input);
  } else if (input && typeof input === "object" && "workspace" in input) {
    bytes = typeof input.workspace === "string" ? new TextEncoder().encode(input.workspace) : asBytes(input.workspace);
    fcs = (input.fcs ?? []).map((f) => ({ name: f.name, path: f.path ?? f.name, bytes: asBytes(f.bytes) }));
    if (input.path) path = input.path;
  } else {
    throw new HeadlessError("evaluateWorkspaceArchive takes the bytes of a .gatelab file, or { workspace, fcs }.");
  }

  const opened = await openWorkspaceState(bytes, path, fcs);
  const { workspace, state, samples, fileIds } = opened;

  const hostSamples: HostedMembershipSample[] = samples.map((sample, index) => ({
    sampleId: fileIds[index],
    eventCount: sample.fcs.nEvents,
    name: workspace.samples[index].fileName,
    hierarchyId: fileHierarchyId(state.file_hierarchies[fileIds[index]], state.hierarchies),
    gatingFor: (tree: HierarchyTree) => recomputeGating(sample, gatingStateForTree(state, tree)),
  }));
  const memberships = buildHostedMemberships(state, hostSamples);

  const evaluated: EvaluatedSample[] = samples.map((sample, index) => {
    const wss = workspace.samples[index];
    const resolved = new Map(sample.channels.map((c) => [c.columnIndex, c]));
    const columns: EvaluatedColumn[] = sample.fcs.channels.map((column) => {
      const channel = resolved.get(column.index);
      return {
        key: channel?.key ?? null,
        pnn: column.name,
        pns: column.marker ?? null,
        ...(channel?.label !== undefined ? { label: channel.label } : {}),
        fcsColumn: column.derived ? null : column.index,
        ...(column.derived ? { derived: true as const } : {}),
      };
    });
    return {
      sampleId: fileIds[index],
      fileName: wss.fileName,
      dataPath: wss.dataPath,
      eventCount: sample.fcs.nEvents,
      instrument: sample.instrument,
      compensation: sample.compensationEnabled,
      hierarchyId: hostSamples[index].hierarchyId,
      columns,
      refusals: [],
    };
  });

  let adoptedWorkspaceJson: string | undefined;
  if (options.compensatedColumns) {
    const adoption = new Adoption(opened.saved, workspace.samples);
    try {
      for (const [index, sample] of samples.entries()) {
        const file = compensatedColumnsFile(sample, index, workspace.samples[index]);
        if (!file) continue;
        const adopted = await adoption.adopt(index, sample, file.description.source);
        await options.compensatedColumns.write(file.path, file.bytes);
        evaluated[index].compensatedColumns = { ...file.description, adoptedProfileId: adopted };
      }
      if (adoption.any) adoptedWorkspaceJson = await adoption.workspaceJson(samples);
    } finally {
      adoption.dispose();
    }
  }

  const notEvaluated = notEvaluatedNotes(memberships.populations.flatMap((p) => p.sampleMasks));
  return {
    format: WORKSPACE_EVALUATION_FORMAT,
    version: WORKSPACE_EVALUATION_VERSION,
    storage: opened.storage,
    workspaceJson: JSON.stringify(opened.saved),
    channelKeyRemap: Object.fromEntries(opened.channelKeyRemap),
    samples: evaluated,
    memberships,
    notes: [...opened.notes, ...notEvaluated],
    ...(adoptedWorkspaceJson !== undefined ? { adoptedWorkspaceJson } : {}),
  };
}

/**
 * A sample's compensated layer as one channel-major little-endian float32 file, and its
 * description; null when the sample holds no layer ready to read. The columns are those the layer
 * holds: Sample.compensatedColumnData gives the file's own column for any other.
 */
function compensatedColumnsFile(
  sample: Sample,
  index: number,
  saved: { externalSpillover?: { label: string } | null },
): { path: string; bytes: Uint8Array; description: Omit<CompensatedColumnsFile, "adoptedProfileId"> } | null {
  const status = sample.compensatedLayerStatus();
  if (status.state !== "ready") return null;
  const columns: { key: string; pnn: string; fcsColumn: number; values: ArrayLike<number> }[] = [];
  sample.channels.forEach((channel, idx) => {
    const values = sample.compensatedColumnData(idx);
    if (values !== sample.originalColumnData(idx)) columns.push({ key: channel.key, pnn: channel.pnn, fcsColumn: channel.columnIndex, values });
  });
  if (!columns.length) return null;
  let source: CompensatedColumnsSource;
  if (status.metadata.runtimeIdentity === "profile") {
    source = { kind: "profile", profileId: status.metadata.profileId, profileHash: status.metadata.profileHash };
  } else {
    const spillover = sample.spillover;
    if (!spillover) return null;
    const pnnOf = new Map(sample.channels.map((c) => [c.key, c.pnn]));
    const origin = sample.spilloverOrigin;
    source = {
      kind: "matrix",
      origin: origin.kind === "external" ? "workspace" : "fcs",
      ...(origin.kind === "external" ? { label: origin.label } : saved.externalSpillover ? { label: saved.externalSpillover.label } : {}),
      pnns: spillover.channels.map((key) => pnnOf.get(key) ?? key),
      matrix: spillover.matrix.map((row) => [...row]),
    };
  }
  const n = sample.fcs.nEvents;
  const bytes = new Uint8Array(columns.length * n * 4);
  const view = new DataView(bytes.buffer);
  columns.forEach((column, c) => {
    const offset = c * n * 4;
    for (let i = 0; i < n; i++) view.setFloat32(offset + i * 4, column.values[i], true);
  });
  const path = `compensated/${index + 1}.f32`;
  return {
    path,
    bytes,
    description: {
      path,
      encoding: "float32-le",
      layout: "channel-major",
      eventCount: n,
      byteLength: bytes.byteLength,
      active: sample.activeLayer === "compensated",
      source,
      columns: columns.map(({ key, pnn, fcsColumn }) => ({ key, pnn, fcsColumn })),
    },
  };
}

const ADOPTION_PROVENANCE = {
  estimationMethod: "External precomputed assay",
  estimationSoftware: { name: "GateLab" },
  applicabilityNote: "Compensated by GateLab's engine on opening the workspace, and kept by the host as an assay of its own without recomputation.",
} as const;

type SavedSample = Record<string, unknown>;

/**
 * The profiles and bindings of the compensated values handed to a host, and the workspace
 * restated as version 3 with them (WorkspaceEvaluation.adoptedWorkspaceJson).
 *
 * Each profile describes the matrix GateLab compensated with and names the values as computed
 * elsewhere, as GateLab's own adoptedRProfile (host/compensationContract.ts) restates a profile
 * for an assay GateLabR holds, but with an id and time derived from what was saved, so the same
 * workspace is restated the same way every time. The binding is the one GateLab's compensation
 * manager makes for that profile on the sample (prepareExternalApplyBinding).
 */
class Adoption {
  private readonly manager = new CompensationManager({ workspaceKey: "headless-adoption" });
  private readonly profiles = new Map<string, CompensationProfileRecord>();
  private readonly bindings = new Map<number, PersistedCompensatedLayerBinding>();
  private readonly savedAt: string;

  constructor(
    private readonly saved: unknown,
    private readonly workspaceSamples: readonly { fileName: string }[],
  ) {
    const at = (saved as { savedAt?: unknown } | null)?.savedAt;
    this.savedAt = typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : "1970-01-01T00:00:00.000Z";
  }

  get any(): boolean {
    return this.bindings.size > 0;
  }

  dispose(): void {
    this.manager.dispose();
  }

  /** The adopted profile's id for this sample's values, recording its binding. */
  async adopt(index: number, sample: Sample, source: CompensatedColumnsSource): Promise<string> {
    const profile = await this.profileFor(source, index);
    const { binding } = await this.manager.prepareExternalApplyBinding(profile, sample);
    this.bindings.set(index, binding);
    return profile.profileId;
  }

  private async profileFor(source: CompensatedColumnsSource, index: number): Promise<CompensationProfileRecord> {
    if (source.kind === "profile") {
      const cached = this.profiles.get(`profile:${source.profileId}`);
      if (cached) return cached;
      const original = this.savedProfiles().find((p) => p.profileId === source.profileId);
      if (!original) throw new HeadlessError(`The workspace holds no compensation profile "${source.profileId}".`);
      const settings = Object.fromEntries(original.scientific.solverSettings.map(({ key, value }) => [key, value]));
      const scientific = original.scientific.kind === "cytof-spillover"
        ? {
            kind: "cytof-spillover" as const, method: "nnls" as const, solverVersion: R_EXTERNAL_PRECOMPUTED_SOLVER_VERSION,
            solverSettings: settings as unknown as NnlsSolverSettingsInput, matrix: original.scientific.matrix,
            includedChannels: original.scientific.includedChannels,
          }
        : {
            kind: "flow-spillover" as const, method: "matrix-inverse" as const, solverVersion: R_EXTERNAL_PRECOMPUTED_SOLVER_VERSION,
            solverSettings: settings as unknown as FlowSolverSettingsInput, matrix: original.scientific.matrix,
          };
      const adopted = await createCompensationBaselineProfile(scientific, {
        profileId: adoptedId(original.profileHash),
        name: original.name,
        createdAt: this.savedAt,
        ...(original.note === null ? {} : { note: original.note }),
        origin: original.origin,
        provenance: { ...(original.provenance ?? {}), ...ADOPTION_PROVENANCE },
      });
      this.profiles.set(`profile:${source.profileId}`, adopted);
      return adopted;
    }
    const key = `matrix:${JSON.stringify([source.origin, source.label ?? null, source.pnns, source.matrix])}`;
    const cached = this.profiles.get(key);
    if (cached) return cached;
    const canonical = validateAndCanonicalizeCompensationMatrix(
      { sourceChannels: source.pnns, receiverChannels: source.pnns, matrix: source.matrix }, "flow-spillover");
    if (!canonical.ok) {
      throw new HeadlessError(`${this.workspaceSamples[index].fileName}: the matrix it was compensated with cannot be described as a compensation profile: ${canonical.errors.map((e) => e.message).join(" ")}`);
    }
    const fileName = this.workspaceSamples[index].fileName;
    const origin: CompensationProfileOrigin = source.origin === "fcs"
      ? { type: "embedded-fcs", fileName }
      : { type: "uploaded", fileName: source.label ?? "workspace matrix", format: "csv", sourceColumnHeader: "" };
    const scientific = {
      kind: "flow-spillover" as const, method: "matrix-inverse" as const, solverVersion: R_EXTERNAL_PRECOMPUTED_SOLVER_VERSION,
      solverSettings: { ...DEFAULT_FLOW_SOLVER_SETTINGS }, matrix: canonical.value,
    };
    // Named by the matrix's numbers, so one matrix gives one profile however many files it compensates.
    const probe = await createCompensationBaselineProfile(scientific, { profileId: "probe", name: "probe", createdAt: this.savedAt, origin });
    const adopted = await createCompensationBaselineProfile(scientific, {
      profileId: adoptedId(probe.profileHash),
      name: source.origin === "fcs" ? `$SPILLOVER of ${fileName}` : (source.label ?? "workspace matrix"),
      createdAt: this.savedAt,
      origin,
      provenance: {
        ...ADOPTION_PROVENANCE,
        sourceDescription: source.origin === "fcs"
          ? "The spillover matrix the FCS file carries, which the workspace compensated it with."
          : "A spillover matrix saved with the workspace, which it compensated the file with.",
      },
    });
    this.profiles.set(key, adopted);
    return adopted;
  }

  private savedProfiles(): CompensationProfileRecord[] {
    const compensation = (this.saved as { compensation?: { lineages?: { records?: CompensationProfileRecord[] }[] } } | null)?.compensation;
    return (compensation?.lineages ?? []).flatMap((lineage) => lineage.records ?? []);
  }

  /** The saved workspace restated as version 3, every handed-over sample's layer bound to its adopted profile. */
  async workspaceJson(samples: readonly Sample[]): Promise<string> {
    const saved = structuredClone(this.saved) as { version: number; samples: SavedSample[]; compensation?: { schema: string; lineages: unknown[] } };
    const adoptedLineages = [...new Map([...this.profiles.values()].map((p) => [p.profileId, p])).values()]
      .map((profile) => ({ baselineProfileId: profile.profileId, records: [profile] }));
    if (saved.version !== WORKSPACE_VERSION_3) {
      // Version 2 or 4: compensationOn becomes each sample's assay binding.
      saved.samples = saved.samples.map((sample, index) => {
        const { compensationOn, ...rest } = sample;
        const binding = this.bindings.get(index);
        return {
          ...rest,
          assay: {
            schema: SAMPLE_ASSAY_BINDING_SCHEMA,
            activeLayer: binding && compensationOn === true ? "compensated" : "original",
            compensatedLayer: binding ?? null,
          },
        };
      });
      saved.version = WORKSPACE_VERSION_3;
      saved.compensation = { schema: WORKSPACE_COMPENSATION_SCHEMA, lineages: [] };
    }
    saved.samples = saved.samples.map((sample, index) => {
      const binding = this.bindings.get(index);
      if (!binding) return sample;
      const assay = sample.assay as { activeLayer: string };
      return { ...sample, assay: { ...assay, compensatedLayer: binding } };
    });
    const kept = (saved.compensation?.lineages ?? []) as { baselineProfileId: string }[];
    const added = adoptedLineages.filter((lineage) => !kept.some((k) => k.baselineProfileId === lineage.baselineProfileId));
    saved.compensation = { schema: WORKSPACE_COMPENSATION_SCHEMA, lineages: [...kept, ...added] };
    const contexts: WorkspaceV3SampleRestoreContexts = Object.freeze(Object.fromEntries(saved.samples.map((wss, index) => [
      wss.dataPath as string,
      Object.freeze({ sampleChannels: samples[index].channels, instrumentKind: samples[index].instrument }),
    ])));
    try {
      await validateWorkspaceV3(saved, contexts);
    } catch (cause) {
      throw new HeadlessError(`The workspace restated with its compensated values adopted is not one GateLab opens: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    return JSON.stringify(saved);
  }
}

/** An adopted profile's id, from the identity of what it adopts. */
function adoptedId(profileHash: string): string {
  return `adopted-${profileHash.replace(/^sha256:/, "").slice(0, 32)}`;
}
