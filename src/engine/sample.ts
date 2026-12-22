// sample.ts — a loaded FCS wrapped with its per-channel display transforms and the
// raw / gating / display coordinate spaces GateLabR uses.
//
// GateLabR distinction (fcs_import.R + app.R is_flow_display_context):
//   • DISPLAY space — what the plot shows (logicle / arcsinh). Gates are DRAWN here.
//   • GATING space  — where masks are computed and gates are STORED. For FLOW this is
//     RAW FCS values (so polygon edges are straight in raw space, invariant to logicle
//     params); for CyTOF it equals the display asinh space (no separate raw display).
// Masking in the wrong space would bend polygon edges and change counts, so this class
// keeps them separate and exposes gating↔display vertex conversion.

import type { FcsFile, NumericColumn } from "./fcs";
import type { AssayData, GateAssayData } from "./gates";
import { drawnRaw, isUnbounded, type Gate, type GateSpace, type GateTransforms, type TransformSpec } from "./models";
import { resolveChannels, type ResolvedChannel, isImagingFeature } from "./channels";
import type { DerivedChannelSpec } from "./derivedChannels";
import { biexTransform, estimateBiexWidthBasis, flogTransform, defaultBiexParams, wspLogTransform, type BiexParams } from "./biex";
import { flowJoGridScale } from "./flowjoGrid";
import { Hyperlog } from "./hyperlog";
import type { MatrixChannelBinding } from "./compensationCompatibility";
import type {
  PersistedCompensatedLayerBinding,
  PersistedTransformBinding,
} from "./workspaceCompensation";
import { encodeFloat32Base64, encodeUint8Base64 } from "./encode";
import { orderedQuantileSample, robustAxisRange, robustAxisRangeOfSorted } from "./axisRange";
import { DEFAULT_DENSITY_COLOR_POWER } from "./pseudocolor";
import { biexIdentity, type ChannelScales } from "./channelScales";
import type { RawPrecision } from "./float32Bounds";
import { logicleTicks, scatterTicks, linearScatterTicks, withoutPiledTicks, type AxisTicks } from "./ticks";
import {
  extractDisplaySpillover,
  type DisplaySpillover,
} from "./compensation";
import {
  DEFAULT_FLOW_SOLVER_SETTINGS,
  FlowCompensationError,
  solveFlowCompensation,
} from "./flowCompensationEngine";
import {
  isImagingGeometryChannel,
  Logicle,
  isCytofRawChannel,
  isQcChannel,
  isScatterChannel,
  estimateLogicleParams,
} from "./transforms";

/** Anything carrying a gate's coordinate-space identity — a Gate satisfies this structurally. */
export interface GateSpaceRef {
  space?: GateSpace;
  transforms?: GateTransforms;
}

export interface ChannelTransform {
  kind: "logicle" | "asinh" | "identity";
  forward(v: number): number; // raw → display
  inverse(v: number): number; // display → raw
}

/**
 * DEFAULT cofactor for arcsinh-displayed FLOW FLUORESCENCE channels.
 *
 * 150 is GateLabR's own value (fcs_import.R:862). It is only a starting point: the cofactor is
 * the sole thing that distinguishes arcsinh from a log axis, because it sets where the linear
 * region around zero gives way to log behaviour. At 150 on data reaching 10M nearly the whole
 * axis is already log, which is why such a plot looks much like the logicle it replaced.
 * Raising the cofactor widens the linear region and packs the near-zero noise into a tighter
 * band; lowering it blows that noise out across the plot. Hence the per-channel control.
 */
export const FLUOR_ARCSINH_COFACTOR = 150;

const IDENTITY: ChannelTransform = { kind: "identity", forward: (v) => v, inverse: (v) => v };
function asinhTransform(cf: number): ChannelTransform {
  return { kind: "asinh", forward: (v) => Math.asinh(v / cf), inverse: (v) => cf * Math.sinh(v) };
}

/**
 * Rebuild a display transform from a serialised spec.
 *
 * A display-space gate carries the transform it was drawn under, so its membership must be
 * computable from the gate alone — never from whatever the sample is currently showing. That is
 * the whole difference between a stable Gating-ML gate and a FlowJo one.
 */
/**
 * Whether Sample.pinnedColumn holds a gate space's values in double precision: Hyperlog, which is
 * evaluated like its definition; every other kind keeps single precision. The Gating-ML exporter
 * places bounds by the same rule (gatingmlExport.ts, exactBound).
 */
export function pinnedInDouble(spec: TransformSpec): boolean {
  return spec.kind === "hyperlog";
}

export function transformFromSpec(spec: TransformSpec): ChannelTransform {
  const bounds = "bounds" in spec ? spec.bounds : undefined;
  if (bounds && (bounds.min !== undefined || bounds.max !== undefined)) {
    // A Gating-ML transformation's boundMin / boundMax: the transformed value is taken to the
    // bound before the gate is tested. NaN, which flog gives below zero, stays NaN, as in flowCore.
    const inner = transformFromSpec({ ...spec, bounds: undefined } as TransformSpec);
    const lo = bounds.min ?? -Infinity;
    const hi = bounds.max ?? Infinity;
    return {
      kind: inner.kind === "identity" ? "asinh" : inner.kind,
      forward: (v) => {
        const y = inner.forward(v);
        return y < lo ? lo : y > hi ? hi : y;
      },
      inverse: inner.inverse,
    };
  }
  if (spec.kind === "identity") return IDENTITY;
  if (spec.kind === "asinh") return asinhTransform(spec.cofactor);
  if (spec.kind === "biex") {
    const t = biexTransform(spec);
    return { kind: "asinh", forward: t.forward, inverse: t.inverse };
  }
  if (spec.kind === "wsplog") {
    const t = wspLogTransform(spec);
    return { kind: "asinh", forward: t.forward, inverse: t.inverse };
  }
  if (spec.kind === "flog") {
    const t = flogTransform(spec);
    return { kind: "asinh", forward: t.forward, inverse: t.inverse };
  }
  if (spec.kind === "flowjoChannels") {
    // FlowJo's gate grid: an event goes to its channel, clamped to the grid; a channel goes back
    // to the raw value in the middle of its events, where a vertex is drawn. Placing a vertex
    // does not use `forward`, which clamps: see Sample.rawToGate.
    const g = flowJoGridScale(spec);
    return { kind: "asinh", forward: g.eventCell, inverse: g.centre };
  }
  if (spec.kind === "hyperlog") {
    const h = new Hyperlog(spec.T, spec.W, spec.M, spec.A);
    return { kind: "asinh", forward: (v) => h.scale(v), inverse: (v) => h.inverse(v) };
  }
  const lg = new Logicle(spec.T, spec.W, spec.M, spec.A);
  const fallback = asinhTransform(150);
  return {
    kind: "logicle",
    forward: (v) => {
      const x = lg.scale(v);
      // Logicle.scale gives NaN for a value it cannot place; -1 is a coordinate like any other (E13).
      return !Number.isFinite(x) ? fallback.forward(v) : x;
    },
    inverse: (v) => lg.inverse(v),
  };
}

type ScatterRole = "forward" | "side" | "other";

/** Classify a resolved flow channel by its original parameter name first. */
function scatterRole(channel: ResolvedChannel): ScatterRole | null {
  const names = [channel.pnn, channel.key];
  if (!names.some((name) => isScatterChannel(name))) return null;
  if (names.some((name) => /^(?:FSC|FS(?:[\s\-_]|$))/i.test(name))) return "forward";
  if (names.some((name) => /^(?:SSC|SS(?:[\s\-_]|$))/i.test(name))) return "side";
  return "other";
}

/** Area/integral scatter is the conventional overview view; height/width are fallbacks. */
function scatterPreference(channel: ResolvedChannel): number {
  const names = [channel.pnn, channel.key];
  if (names.some((name) => /(?:^|[\s._-])A(?:$|[\s.)_-])|AREA|INT(?:EGRAL)?/i.test(name))) return 0;
  if (names.some((name) => /(?:^|[\s._-])H(?:$|[\s.)_-])|HEIGHT/i.test(name))) return 1;
  if (names.some((name) => /(?:^|[\s._-])W(?:$|[\s.)_-])|WIDTH/i.test(name))) return 2;
  return 3;
}

export type DisplayMode = "pseudocolor" | "dots" | "contour";

/** Max points drawn per plot; more are downsampled for speed (gating uses all events). */
export const PLOT_CAP = 50000;

/**
 * The points a payload plots, kept as arrays beside their base64 form for code that needs to go
 * from a plotted point back to an event (hover on a cell image). Only present when asked for.
 */
export interface PlottedPoints {
  /** The event index of each plotted point; null when plotted point k is event k. */
  indices: Int32Array | null;
  /** Display-space coordinates of each plotted point. */
  xd: Float32Array;
  yd: Float32Array;
  /** Pooled plots: which file each point came from, as a position in `sampleIds`. */
  sampleOf?: Uint16Array;
  sampleIds?: string[];
}

export interface ScatterPayload {
  x_b64: string;
  y_b64: string;
  plotted?: PlottedPoints;
  x_label: string;
  y_label: string;
  x_range: [number, number];
  /** Display-transform identity per axis; see scatterPayload. Absent on older payloads. */
  x_binding?: string;
  y_binding?: string;
  y_range: [number, number];
  display_mode: DisplayMode;
  point_alpha: number;
  /** Density-to-palette exponent for pseudocolour rendering. */
  density_color_power: number;
  /** Outer contour threshold as % of peak density (contour mode). */
  contour_threshold: number;
  n_events: number;
  gates: unknown[];
  selected_gate_id?: string | null;
  /** All channel keys, for the axis-label channel picker built into cytof_plot.js. */
  channels: string[];
  // Logicle/scatter axis ticks (null → cytof_plot.js uses D3 default linear ticks).
  x_is_logicle: boolean;
  y_is_logicle: boolean;
  x_logicle_ticks: AxisTicks | null;
  y_logicle_ticks: AxisTicks | null;
  // Colour-by-factor overlay (population / metadata / division): per-plotted-point palette index.
  overlay_mode?: boolean;
  color_b64?: string;
  color_palette?: string[];
  color_labels?: string[];
  /** Per plotted point, a mark radius in tenths of a pixel; 0 is the plot's own size. */
  size_b64?: string;
}

/** Per-event palette index (length = nEvents) + the palette/labels it indexes, for the colour overlay. */
export interface OverlaySpec {
  colors: Uint8Array;
  palette: string[];
  labels: string[];
}

/**
 * Where the active spillover matrix came from.
 *
 * An FCS-embedded matrix and one supplied from outside the file compensate identically, but they
 * are not interchangeable as provenance: only the embedded one can be re-derived from the file,
 * so an external matrix has to be recorded wherever the compensation state is written down.
 */
/**
 * What `Sample.displayTransformSnapshot()` records and `restoreDisplayTransforms()` puts back: the
 * display transforms of the file's channels, as the file holds them and as the shared scales hold
 * them for its context. Opaque to callers.
 */
export interface DisplayTransformSnapshot {
  readonly cytofCofactor: number;
  readonly activeLayer: AssayLayer;
  readonly wOverride: ReadonlyMap<number, number>;
  readonly scatterCofactorOverride: ReadonlyMap<number, number>;
  readonly scatterArcsinh: ReadonlySet<number>;
  readonly fluorArcsinh: ReadonlySet<number>;
  readonly fluorBiexOverride: ReadonlyMap<number, BiexParams>;
  readonly recordedBiexByKey: ReadonlyMap<string, BiexParams>;
  /** The shared scales' settings of this file's channels, under the context it was in. */
  readonly shared: {
    readonly contextKey: string;
    readonly channels: ReadonlyMap<string, {
      readonly w: number | undefined;
      readonly cofactor: number | undefined;
      readonly scatterArcsinh: boolean;
      readonly fluorArcsinh: boolean;
      readonly biex: BiexParams | undefined;
    }>;
  } | null;
}

/** What `Sample.spilloverSnapshot()` records and `restoreSpillover()` puts back. */
export interface SpilloverSnapshot {
  spillover: DisplaySpillover | null;
  origin: SpilloverOrigin;
  compensationEnabled: boolean;
  /** The external matrix as it was supplied, when the origin is external. */
  externalSource?: ExternalSpillover | null;
  /**
   * The profile hash of the Compensation tab's layer when that layer was the active one; absent
   * or null when the file was on Original or on its own or an external matrix. Such a file is put
   * back on that layer, not on the matrix: embedded compensation cannot be enabled beside it.
   */
  activeProfileHash?: string | null;
}

/**
 * A matrix supplied from outside the file, as it was supplied: its label, and its parameters by
 * $PnN with the coefficients, before the file's channels were taken out of it. Installing it
 * again (Sample.installExternalSpillover) gives the same compensation and the same origin, the
 * parameters the file lacks included; a saved workspace records it (WorkspaceSample.externalSpillover).
 */
export interface ExternalSpillover {
  label: string;
  channels: string[];
  matrix: number[][];
  /**
   * The parameters of `channels` the matrix left out on the file it was installed on (not
   * fluorescence parameters of it), when there were any; absent, none. Installed again from a
   * saved workspace, a matrix that would leave out any other parameter, or compensate one of
   * these, is refused: a saved matrix naming a parameter the file lacks lost that row and column,
   * and the file reopened with other counts and no word.
   */
  leftOut?: string[];
}

export type SpilloverOrigin =
  | {
      kind: "fcs";
      /**
       * Parameters the file's own matrix names that are not among this sample's channels, so
       * the matrix was cut down to the rest. Absent when nothing was left out. flowCore and
       * FlowKit refuse such a matrix; GateLab compensates with the channels it has, as it does
       * for a workspace's matrix, and says which it left out.
       */
      droppedChannels?: readonly string[];
    }
  | {
      kind: "external";
      label: string;
      droppedChannels: readonly string[];
      /** True when this replaced a matrix the file itself carried. */
      replacedEmbedded: boolean;
      /** Largest absolute coefficient difference from the replaced matrix, if there was one. */
      maxDeviationFromEmbedded: number | null;
    };

/**
 * Largest absolute difference between two matrices over the channels they share.
 *
 * Used to say how far apart an external matrix and the file's own one are. Channels present in
 * only one of them are ignored: the question is whether the shared coefficients agree.
 */
export function maxCoefficientDelta(a: DisplaySpillover, b: DisplaySpillover): number {
  const ai = new Map(a.channels.map((c, i) => [c, i]));
  const bi = new Map(b.channels.map((c, i) => [c, i]));
  let worst = 0;
  for (const r of a.channels) {
    for (const c of a.channels) {
      if (!bi.has(r) || !bi.has(c)) continue;
      const x = a.matrix[ai.get(r)!][ai.get(c)!];
      const y = b.matrix[bi.get(r)!][bi.get(c)!];
      if (Number.isFinite(x) && Number.isFinite(y)) worst = Math.max(worst, Math.abs(x - y));
    }
  }
  return worst;
}

const spilloverIdentities = new WeakMap<DisplaySpillover, string>();
/** A matrix's channels and coefficients as one exact string, computed once per matrix object. */
function spilloverIdentity(spillover: DisplaySpillover): string {
  let identity = spilloverIdentities.get(spillover);
  if (identity === undefined) {
    identity = JSON.stringify([spillover.channels, spillover.matrix]);
    spilloverIdentities.set(spillover, identity);
  }
  return identity;
}

/**
 * What states that a file's stored values are already compensated. GateLab's Compensated FCS
 * export writes GATELAB_ASSAY "compensated" (fcsExport.ts); GateLabR's gatelabWriteWorkspace()
 * writes GATELABR_COMPENSATED_VALUES on the files of a compensated assay; a host states the role
 * of each SCE assay, and draws one whose role is "compensated" (compcounts, gatelab_compensated).
 * Such values are never compensated again (David, 2026-12-15: compensation never gives
 * double-compensated values): the matrix a file of them carries, or one the host sends, installed
 * or applied over them, would compensate twice.
 */
export type StoredCompensationEvidence =
  | FcsStoredCompensationEvidence
  | Readonly<{ kind: "hosted-assay"; assayId: string; role: "compensated" }>;

/** An FCS keyword stating the stored values compensated. */
export type FcsStoredCompensationEvidence = Readonly<{
  kind: "fcs-keyword";
  keyword: "GATELAB_ASSAY" | "GATELABR_COMPENSATED_VALUES";
  value: string;
}>;

/** The keyword of `keywords` stating the values compensated, or null when none does. */
export function storedCompensationEvidence(
  keywords: Readonly<Record<string, string>>,
): FcsStoredCompensationEvidence | null {
  const assay = keywords["GATELAB_ASSAY"];
  if (assay !== undefined && assay.trim().toLowerCase() === "compensated") {
    return Object.freeze({ kind: "fcs-keyword" as const, keyword: "GATELAB_ASSAY" as const, value: assay.trim() });
  }
  const r = keywords["GATELABR_COMPENSATED_VALUES"];
  if (r !== undefined) {
    return Object.freeze({ kind: "fcs-keyword" as const, keyword: "GATELABR_COMPENSATED_VALUES" as const, value: r.trim() });
  }
  return null;
}

/** The sentence refusing to compensate values the evidence states compensated, naming it. */
export function storedCompensationRefusal(evidence: StoredCompensationEvidence): string {
  if (evidence.kind === "hosted-assay") {
    return `The drawn assay ${evidence.assayId} is compensated (its role is "${evidence.role}"); ` +
      "the stored matrix is not applied to it, and compensating it again is refused.";
  }
  return `The file's values are already compensated (its FCS keyword ${evidence.keyword} is "${evidence.value}"); ` +
    "compensating them again is refused.";
}

/** The axes a flow fluorescence channel can be shown on. */
export type FluorScale = "logicle" | "arcsinh" | "biex";

export interface SampleOpts {
  /** CyTOF arcsinh cofactor (default 5). */
  cytofCofactor?: number;
  /**
   * The SCE assay a hosted sample was built from. A linear assay goes through the instrument
   * transforms as a file does. A display-space assay (an SCE's `exprs`) is drawn as stored: its
   * values are put back to nominal linear ones on load and drawn through the arcsinh they are in
   * (hostedSample.ts), so a gate drawn on it and one drawn on counts share a space, and its
   * cofactor is the assay's, not a setting. The id keeps one assay's axis ranges and display
   * caches apart from another's, whose values are not interchangeable.
   */
  hostedAssay?: {
    id: string;
    space: "linear" | "display";
    /** The role the host states for the assay; "compensated" values are never compensated again. */
    role?: string;
  };
  /**
   * The host object's own transform per channel key (a GatingSet's), so the sample can show a
   * channel on the object's biexponential when asked (fluorScale "biex"); a logicle travels in
   * the keywords instead (hostedSample.ts). Read only for the biexponential.
   */
  channelTransforms?: Readonly<Record<string, TransformSpec>>;
  /**
   * Workspace-wide owner of display scales. When supplied, logicle W and the scatter scale are
   * read from and written to it, so every file drawn together shares one transform per channel
   * — including files loaded after the setting was made. Omitted in unit tests and any
   * single-sample use, where the per-sample fallbacks below behave exactly as before.
   */
  channelScales?: ChannelScales;
}

/** Axis and picker naming: the marker alone, or the marker with its detector. */
export type ChannelLabelMode = "marker" | "channel-marker";

export type AssayLayer = "original" | "compensated";

/** One derived output column, identified only by exact FCS identity. */
export interface CompensatedLayerColumn {
  readonly pnn: string;
  readonly fcsColumnIndex: number;
  /** Apply workers transfer ownership of these arrays to Sample after a complete solve. */
  readonly values: Float32Array;
}

export interface CompensatedLayerInput {
  readonly metadata: PersistedCompensatedLayerBinding;
  readonly columns: readonly CompensatedLayerColumn[];
}

export interface PrepareCompensatedLayerOptions {
  readonly activeLayer?: AssayLayer;
}

export interface BeginCompensatedLayerStagingOptions extends PrepareCompensatedLayerOptions {
  /** Parallel workers may complete disjoint event ranges out of order. */
  readonly allowOutOfOrderChunks?: boolean;
}

export interface CompensatedLayerOutputBinding {
  readonly pnn: string;
  readonly fcsColumnIndex: number;
  /** Source index in the worker's effective square solve (adapted for CyTOF). */
  readonly matrixSourceIndex: number;
}

export interface CompensatedLayerStagingIdentity {
  readonly jobId: string;
  readonly jobToken: string;
  readonly bindingKey: string;
}

const COMPENSATED_LAYER_STAGING: unique symbol = Symbol(
  "GateLab.CompensatedLayerStaging",
);

/** Opaque private-output transaction used while verified worker chunks are copied into Sample. */
export type CompensatedLayerStaging = Readonly<{
  readonly [COMPENSATED_LAYER_STAGING]: true;
}>;

export interface CompensatedLayerStagingChunk extends CompensatedLayerStagingIdentity {
  readonly startEvent: number;
  readonly outputBindings: readonly CompensatedLayerOutputBinding[];
  readonly columns: readonly Float32Array[];
}

const PREPARED_COMPENSATED_LAYER: unique symbol = Symbol(
  "GateLab.PreparedCompensatedLayer",
);

/** Opaque, single-use result of complete Sample-side validation. */
export type PreparedCompensatedLayer = Readonly<{
  readonly [PREPARED_COMPENSATED_LAYER]: true;
}>;

export type ProfileCompensatedLayerMetadata = Readonly<
  PersistedCompensatedLayerBinding & { readonly runtimeIdentity: "profile" }
>;

/**
 * Compatibility state for today's synchronous embedded-$SPILLOVER toggle.
 * It is intentionally not given invented profile/matrix hashes: the canonical
 * SHA-256 boundary is asynchronous and belongs to imported/versioned profiles.
 */
export interface LegacyEmbeddedCompensatedLayerMetadata {
  readonly runtimeIdentity: "legacy-embedded-fcs";
  readonly kind: "flow-spillover";
  readonly method: "matrix-inverse";
  readonly includedPnns: readonly string[];
  readonly channelBindings: readonly MatrixChannelBinding[];
  readonly transformBinding: Readonly<{ kind: "flow-linear" }>;
}

export type CompensatedLayerMetadata =
  | ProfileCompensatedLayerMetadata
  | LegacyEmbeddedCompensatedLayerMetadata;

export type CompensatedLayerStaleReason =
  | "sample-kind-mismatch"
  | "legacy-layer-unverifiable"
  | "profile-id-mismatch"
  | "profile-hash-mismatch"
  | "matrix-hash-mismatch"
  | "kind-mismatch"
  | "method-mismatch"
  | "included-pnns-mismatch"
  | "channel-bindings-mismatch"
  | "transform-binding-mismatch";

export type CompensatedLayerStatus =
  | Readonly<{ state: "missing" }>
  | Readonly<{
      state: "stale";
      metadata: CompensatedLayerMetadata;
      reasons: readonly CompensatedLayerStaleReason[];
    }>
  | Readonly<{ state: "ready"; metadata: CompensatedLayerMetadata }>;

interface RuntimeCompensatedLayer {
  readonly metadata: CompensatedLayerMetadata;
  readonly columnsByFcsIndex: ReadonlyMap<number, Float32Array>;
}

interface AssayPreparationContext {
  readonly sample: Sample;
  readonly fcs: FcsFile;
  readonly eventCount: number;
  readonly dataRevision: number;
  readonly layerRevision: number;
  readonly activeLayer: AssayLayer;
  readonly compensatedLayer: RuntimeCompensatedLayer | null;
  readonly instrumentMode: "auto" | "flow" | "cytof";
  readonly instrument: "flow" | "cytof";
  readonly cytofCofactor: number;
  readonly displayTransformContextKey: string;
}

interface CompensatedLayerStagingRecord {
  readonly sample: Sample;
  readonly context: AssayPreparationContext;
  readonly jobId: string;
  readonly jobToken: string;
  readonly bindingKey: string;
  readonly outputBindings: readonly CompensatedLayerOutputBinding[];
  readonly eventCount: number;
  readonly compensatedLayer: RuntimeCompensatedLayer;
  readonly activeLayer: AssayLayer;
  readonly allowOutOfOrderChunks: boolean;
  readonly writtenRanges: Array<readonly [number, number]>;
  processedEvents: number;
}

interface PreparedCompensatedLayerRecord {
  readonly sample: Sample;
  readonly context: AssayPreparationContext;
  readonly compensatedLayer: RuntimeCompensatedLayer;
  readonly activeLayer: AssayLayer;
}

interface AssayLayerChange {
  readonly sample: Sample;
  readonly compensatedLayer: RuntimeCompensatedLayer | null;
  readonly activeLayer: AssayLayer;
  readonly activeDataChanged: boolean;
  readonly layerChanged: boolean;
}

const compensatedLayerStagings = new WeakMap<
  CompensatedLayerStaging,
  CompensatedLayerStagingRecord
>();
const preparedCompensatedLayers = new WeakMap<
  PreparedCompensatedLayer,
  PreparedCompensatedLayerRecord
>();

const MISSING_COMPENSATED_LAYER = Object.freeze({ state: "missing" }) as CompensatedLayerStatus;

function normalizePnn(value: string): string {
  return value.trim().normalize("NFC");
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameChannelBindings(
  left: readonly MatrixChannelBinding[],
  right: readonly MatrixChannelBinding[],
): boolean {
  return left.length === right.length && left.every((binding, index) => {
    const candidate = right[index];
    return binding.pnn === candidate.pnn &&
      binding.fcsColumnIndex === candidate.fcsColumnIndex &&
      binding.matrixSourceIndex === candidate.matrixSourceIndex &&
      binding.matrixReceiverIndex === candidate.matrixReceiverIndex &&
      binding.included === candidate.included;
  });
}

function sameTransformBinding(
  left: PersistedTransformBinding,
  right: PersistedTransformBinding,
): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind === "flow-linear" ||
    (right.kind === "cytof-asinh" && left.cofactor === right.cofactor);
}

function freezeChannelBindings(
  bindings: readonly MatrixChannelBinding[],
): readonly MatrixChannelBinding[] {
  return Object.freeze(bindings.map((binding) => Object.freeze({ ...binding })));
}

function freezeTransformBinding(
  binding: PersistedTransformBinding,
): PersistedTransformBinding {
  return binding.kind === "flow-linear"
    ? Object.freeze({ kind: "flow-linear" })
    : Object.freeze({ kind: "cytof-asinh", cofactor: binding.cofactor });
}

/**
 * An FCS file GateLab wrote with "Transformed display values" (fcsExport.ts, GATELAB_ASSAY=display),
 * opened again, that does not record the transform of each of its channels (an export written before
 * 2026-12-16, or a pooled one whose files were shown at different cofactors). Its values are already
 * arcsinh, logicle or biex of the measurements, so GateLab can neither show them as they are (every
 * gate, statistic and export reads linear values) nor take them back to linear without guessing.
 * Opened as a measurement file they were transformed a second time (T-D1).
 */
export class DisplayValuesFcsError extends Error {
  constructor(message?: string) {
    super(
      message ??
        "This file holds GateLab's transformed display values (GATELAB_ASSAY=display), not measurements, " +
          "and does not record the transform to undo; GateLab would transform them a second time, so it is not opened. " +
          "Export the population again with Original or Compensated values to gate it in GateLab.",
    );
    this.name = "DisplayValuesFcsError";
  }
}

/**
 * The parameter keyword (P{n}GATELAB_TRANSFORM, "{n}" the parameter's number) in which a display
 * export records the transform each channel's values are in (David, 2026-12-16, decision 6).
 */
export const DISPLAY_TRANSFORM_KEYWORD = "GATELAB_TRANSFORM";

/** How a display export writes a channel's transform: "linear", "asinh(5)", or the spec as JSON. */
export function displayTransformToken(spec: TransformSpec): string {
  if (spec.kind === "identity" && !spec.bounds) return "linear";
  if (spec.kind === "asinh") return `asinh(${spec.cofactor})`;
  return JSON.stringify(spec);
}

/**
 * A display export's columns put back to linear values through the transform each channel records,
 * and the arcsinh cofactor they were shown at; null for any other file. Only mass cytometry is read
 * back (one cofactor on the arcsinh channels, the others linear), which the Sample's own display then
 * gives again exactly: an arcsinh channel is held in double precision as cofactor × sinh(value), and
 * asinh of that rounds back to the stored float32 value. Refused, naming the evidence, where a
 * channel records no transform or one GateLab cannot show this way.
 */
function displayExportValues(fcs: FcsFile): { fcs: FcsFile; cofactor: number; specs: TransformSpec[] } | null {
  if ((fcs.keywords["GATELAB_ASSAY"] ?? "").trim().toLowerCase() !== "display") return null;
  const tokens = fcs.channels.map((_, j) => fcs.keywords[`P${j + 1}${DISPLAY_TRANSFORM_KEYWORD}`]?.trim());
  if (tokens.some((token) => !token)) throw new DisplayValuesFcsError();
  const refuse = (why: string) => new DisplayValuesFcsError(
    `This file holds GateLab's transformed display values (GATELAB_ASSAY=display), and ${why}, ` +
      "so it is not opened. Export the population again with Original or Compensated values to gate it in GateLab.",
  );
  if (fcs.instrument !== "cytof") {
    throw refuse(`it is a flow cytometry file (${fcs.channels[0]?.name ?? "its first channel"}: ${tokens[0]}); GateLab reads display values back on mass cytometry files only`);
  }
  const specs: TransformSpec[] = [];
  let cofactor: number | null = null;
  tokens.forEach((token, j) => {
    const name = fcs.channels[j].name;
    const asinh = /^asinh\(\s*([0-9.eE+-]+)\s*\)$/.exec(token!);
    if (token === "linear") specs.push({ kind: "identity" });
    else if (asinh && Number.isFinite(Number(asinh[1])) && Number(asinh[1]) > 0) {
      const c = Number(asinh[1]);
      if (cofactor !== null && c !== cofactor) throw refuse(`${name} records ${token} where another channel records asinh(${cofactor}); a mass cytometry file is shown at one cofactor`);
      cofactor = c;
      specs.push({ kind: "asinh", cofactor: c });
    } else throw refuse(`${name} records the transform ${token}, which GateLab does not read back`);
  });
  const c = cofactor ?? 5;
  const columns = fcs.columns.map((column, j) => {
    if (specs[j].kind !== "asinh") return column;
    const linear = new Float64Array(column.length);
    for (let i = 0; i < column.length; i++) linear[i] = c * Math.sinh(column[i]);
    return linear;
  });
  return { fcs: { ...fcs, columns }, cofactor: c, specs };
}

/**
 * A sample whose memory was released (Sample.release) after it left the workspace, used again.
 * Its values are gone, so any answer it gave would be wrong; it refuses instead.
 */
export class ReleasedSampleError extends Error {
  constructor(readonly sampleName: string) {
    super(
      `GateLab tried to use ${sampleName} after its data were released, when it left the workspace or its data were replaced. ` +
        "Nothing was computed from it. Reload the workspace if the view looks wrong.",
    );
    this.name = "ReleasedSampleError";
  }
}

/**
 * The bytes of display-space columns kept cached across every open sample, with the least
 * recently used let go first (David, 2026-12-14, option 1c). Every channel ever viewed was kept,
 * which at 3.19 million events by 77 channels came to 0.98 GB beside the parsed values. The
 * channels pinned by the app (Sample.pinDisplayChannels: the current tree's gate channels and the
 * plotted pair) are never let go. A column let go is computed again from the same values by the
 * same transform when it is next read, so nothing drawn, gated or counted changes.
 *
 * 512 MiB holds 40 columns of 3.3 million events, about half a whole 77-channel panel; the
 * measurements are in the pull request that added the cache.
 */
export const DISPLAY_COLUMN_CACHE_BYTES = 512 * 1024 * 1024;

interface CachedDisplayColumn {
  readonly sample: WeakRef<Sample>;
  readonly idx: number;
  readonly bytes: number;
}
/** Every sample's cached display columns, least recently used first, by "<sample>:<channel>". */
const displayColumnLru = new Map<string, CachedDisplayColumn>();
let displayColumnLruBytes = 0;
let displayColumnBudget = DISPLAY_COLUMN_CACHE_BYTES;
/** Channel keys whose display columns are kept whatever the budget, by who pinned them. */
const pinnedDisplayChannels = new Map<string, ReadonlySet<string>>();
let nextSampleSerial = 0;

export class Sample {
  /**
   * Pins the display columns of the channels `keys` for `owner` ("gating": the current tree's
   * gate channels and the plotted pair), replacing what that owner pinned before; no keys unpins.
   * A pinned channel's column is never let go to keep the cache within its budget.
   */
  static pinDisplayChannels(owner: string, keys: Iterable<string>): void {
    const set = new Set(keys);
    if (set.size === 0) pinnedDisplayChannels.delete(owner);
    else pinnedDisplayChannels.set(owner, set);
    Sample.evictDisplayColumns();
  }

  /** The bytes of display columns cached across every sample now. */
  static cachedDisplayColumnBytes(): number {
    return displayColumnLruBytes;
  }

  /**
   * Sets the display-column cache budget (DISPLAY_COLUMN_CACHE_BYTES unless set) and lets go of
   * what is over it; returns the budget it replaced. For tests and measurement.
   */
  static setDisplayColumnCacheBudget(bytes: number): number {
    const previous = displayColumnBudget;
    displayColumnBudget = bytes;
    Sample.evictDisplayColumns();
    return previous;
  }

  /** Lets go of the least recently used unpinned display columns until the cache is within budget. */
  private static evictDisplayColumns(): void {
    if (displayColumnLruBytes <= displayColumnBudget) return;
    const pinned = new Set<string>();
    for (const keys of pinnedDisplayChannels.values()) for (const key of keys) pinned.add(key);
    for (const [key, entry] of displayColumnLru) {
      if (displayColumnLruBytes <= displayColumnBudget) break;
      const sample = entry.sample.deref();
      if (!sample) {
        displayColumnLru.delete(key);
        displayColumnLruBytes -= entry.bytes;
        continue;
      }
      if (pinned.has(sample.channels[entry.idx]?.key)) continue;
      const column = sample.displayCache.get(entry.idx);
      sample.forgetDisplayColumn(entry.idx);
      // A mass cytometry gating column is the same array; one that is not is left as it was.
      if (column && sample.gatingCache.get(entry.idx) === column) sample.gatingCache.delete(entry.idx);
    }
  }

  /** This sample's place in the display-column cache's keys. */
  private readonly serial = ++nextSampleSerial;
  private displayCacheKey(idx: number): string {
    return `${this.serial}:${idx}`;
  }
  private cacheDisplayColumn(idx: number, column: Float32Array): void {
    this.forgetDisplayColumn(idx);
    this.displayCache.set(idx, column);
    displayColumnLru.set(this.displayCacheKey(idx), { sample: new WeakRef(this), idx, bytes: column.byteLength });
    displayColumnLruBytes += column.byteLength;
    Sample.evictDisplayColumns();
  }
  /** Marks a cached display column as just used. */
  private touchDisplayColumn(idx: number): void {
    const key = this.displayCacheKey(idx);
    const entry = displayColumnLru.get(key);
    if (!entry) return;
    displayColumnLru.delete(key);
    displayColumnLru.set(key, entry);
  }
  private forgetDisplayColumn(idx: number): void {
    if (!this.displayCache.delete(idx)) return;
    const key = this.displayCacheKey(idx);
    const entry = displayColumnLru.get(key);
    if (!entry) return;
    displayColumnLru.delete(key);
    displayColumnLruBytes -= entry.bytes;
  }
  private forgetDisplayColumns(): void {
    for (const idx of [...this.displayCache.keys()]) this.forgetDisplayColumn(idx);
  }

  /** The parsed file; null once released. */
  private _fcs: FcsFile | null;
  /** The file's name, kept for the refusal once the sample is released. */
  private releasedName: string | null = null;
  /** The parsed file. A released sample refuses (ReleasedSampleError). */
  get fcs(): FcsFile {
    if (this._fcs === null) throw new ReleasedSampleError(this.releasedName ?? "a sample");
    return this._fcs;
  }
  /** Whether release() has freed this sample's data. */
  get released(): boolean {
    return this._fcs === null;
  }
  /** Auto-detected instrument (from channel names). The effective value can be overridden. */
  readonly detectedInstrument: "flow" | "cytof";
  private _instrumentMode: "auto" | "flow" | "cytof" = "auto";
  /** Effective instrument: the manual override if set, else the auto-detected value. */
  get instrument(): "flow" | "cytof" {
    return this._instrumentMode === "auto" ? this.detectedInstrument : this._instrumentMode;
  }
  get instrumentMode(): "auto" | "flow" | "cytof" {
    return this._instrumentMode;
  }
  /** "raw" for flow (gates stored/masked in raw space), "display" for CyTOF. */
  get gatingSpace(): "raw" | "display" {
    return this.instrument === "flow" ? "raw" : "display";
  }

  /** The SCE assay this sample draws, for a hosted sample; null for a file. */
  get hostedAssayId(): string | null {
    return this.hostedAssay?.id ?? null;
  }

  /** The drawn assay's space: "display" for one drawn as stored; null for a file. */
  get hostedAssaySpace(): "linear" | "display" | null {
    return this.hostedAssay?.space ?? null;
  }

  // Transforms are built lazily per channel: a logicle transform sorts the full
  // column, so eagerly building all of them is O(nChannels · n·log n) — pathological
  // for wide spectral panels (100s of channels). Only displayed channels get built.
  private cytofCofactor: number;
  private readonly hostedAssay: { id: string; space: "linear" | "display" } | null;
  /** User-set flow-scatter cofactors, keyed by resolved channel index. */
  private readonly scatterCofactorOverride = new Map<number, number>();
  private readonly transformCache = new Map<number, ChannelTransform>();
  private readonly pinnedCache = new Map<string, NumericColumn>();
  private readonly byName = new Map<string, number>();
  private readonly displayCache = new Map<number, Float32Array>();
  private readonly gatingCache = new Map<number, Float32Array>();
  /** Kept/renamed channels (spectral raw detectors filtered out for flow). */
  readonly channels: ResolvedChannel[];
  private _spillover: DisplaySpillover | null;
  /** The matrix the file itself carries, as it applies to this file; null when it carries none. */
  private readonly ownSpillover: DisplaySpillover | null;
  private _spilloverOrigin: SpilloverOrigin = { kind: "fcs" };
  private _externalSource: ExternalSpillover | null = null;
  /**
   * What states that the stored values are already compensated, read from the file on open; null
   * when nothing does. The values are then shown and gated on as stored, and turning compensation
   * on, installing a matrix or applying a profile is refused (storedCompensationRefusal).
   */
  readonly storedCompensation: StoredCompensationEvidence | null;

  /** Refuse to compensate values the file states are already compensated. */
  private refuseStoredCompensated(): void {
    if (this.storedCompensation) throw new Error(storedCompensationRefusal(this.storedCompensation));
  }

  /** Spillover mapped to display-named fluorochrome channels (null when none is available). */
  get spillover(): DisplaySpillover | null {
    return this._spillover;
  }

  /** Where the active matrix came from. Exports and the UI must be able to tell them apart. */
  get spilloverOrigin(): SpilloverOrigin {
    return this._spilloverOrigin;
  }

  /**
   * The spillover state as it stands -- matrix, origin, whether compensation is on -- so a step
   * that changes it and then fails can put it back. A gating import installs a workspace's
   * matrix before it knows the strategy will go in; without this, a failed import left the
   * matrix in place with no gates to go with it.
   */
  spilloverSnapshot(): SpilloverSnapshot {
    const active = this.activeCompensatedLayerMetadata;
    return {
      spillover: this._spillover,
      origin: this._spilloverOrigin,
      compensationEnabled: this.compensationEnabled,
      externalSource: this._externalSource,
      activeProfileHash: active?.runtimeIdentity === "profile" ? active.profileHash : null,
    };
  }

  /**
   * The external matrix as it was supplied, or null when the active matrix is the file's own. A
   * saved workspace records it, so a reopened sample is compensated with the matrix its gates were
   * drawn under rather than the one the file carries.
   */
  get externalSpillover(): ExternalSpillover | null {
    return this._spilloverOrigin.kind === "external" ? this._externalSource : null;
  }

  /** Put the spillover state back exactly as a snapshot recorded it. */
  /**
   * The display transforms of this file's channels as they are now: the CyTOF cofactor, the
   * per-channel logicle W, cofactors, arcsinh and biexponential choices, the recorded biexponential
   * axes, and, while the file draws through shared scales, those scales' settings for its channels
   * in its context. `restoreDisplayTransforms` puts them back, so a change that fails part way (an
   * import that sets several channels and then throws) leaves the file's display as it found it.
   */
  displayTransformSnapshot(): DisplayTransformSnapshot {
    const copyBiex = (source: ReadonlyMap<number, BiexParams>) => new Map([...source].map(([k, v]) => [k, { ...v }] as const));
    const scales = this.channelScales;
    const contextKey = this.workspaceScaleContextKey;
    return {
      cytofCofactor: this.cytofCofactor,
      activeLayer: this._activeLayer,
      wOverride: new Map(this.wOverride),
      scatterCofactorOverride: new Map(this.scatterCofactorOverride),
      scatterArcsinh: new Set(this.scatterArcsinh),
      fluorArcsinh: new Set(this.fluorArcsinh),
      fluorBiexOverride: copyBiex(this.fluorBiexOverride),
      recordedBiexByKey: new Map([...this.recordedBiexByKey].map(([k, v]) => [k, { ...v }] as const)),
      shared: scales
        ? {
          contextKey,
          channels: new Map(this.channels.map(({ key }) => {
            const biex = scales.fluorBiexParams(contextKey, key);
            return [key, {
              w: scales.logicleW(contextKey, key),
              cofactor: scales.scatterCofactor(contextKey, key),
              scatterArcsinh: !scales.isScatterLinear(contextKey, key),
              fluorArcsinh: scales.isFluorArcsinh(contextKey, key),
              biex: biex ? { ...biex } : undefined,
            }] as const;
          })),
        }
        : null,
    };
  }

  /** Put back the display transforms `displayTransformSnapshot` recorded (see there). */
  restoreDisplayTransforms(snapshot: DisplayTransformSnapshot): void {
    const replace = <K, V>(target: Map<K, V>, source: ReadonlyMap<K, V>) => {
      target.clear();
      for (const [k, v] of source) target.set(k, v);
    };
    const replaceSet = <K>(target: Set<K>, source: ReadonlySet<K>) => {
      target.clear();
      for (const k of source) target.add(k);
    };
    const previousLayerStatus = this.compensatedLayerStatusKey();
    const previousActiveLayer = this._activeLayer;
    const cofactorChanged = this.cytofCofactor !== snapshot.cytofCofactor;
    // The channels whose own settings are put back, invalidated one by one as the setters do;
    // everything only when the cofactor changes, as setCytofCofactor does.
    const touched = new Set<number>([
      ...this.wOverride.keys(), ...snapshot.wOverride.keys(),
      ...this.scatterCofactorOverride.keys(), ...snapshot.scatterCofactorOverride.keys(),
      ...this.scatterArcsinh, ...snapshot.scatterArcsinh,
      ...this.fluorArcsinh, ...snapshot.fluorArcsinh,
      ...this.fluorBiexOverride.keys(), ...snapshot.fluorBiexOverride.keys(),
    ]);
    this.cytofCofactor = snapshot.cytofCofactor;
    replace(this.wOverride, snapshot.wOverride);
    replace(this.scatterCofactorOverride, snapshot.scatterCofactorOverride);
    replaceSet(this.scatterArcsinh, snapshot.scatterArcsinh);
    replaceSet(this.fluorArcsinh, snapshot.fluorArcsinh);
    replace(this.fluorBiexOverride, new Map([...snapshot.fluorBiexOverride].map(([k, v]) => [k, { ...v }] as const)));
    replace(this.recordedBiexByKey, new Map([...snapshot.recordedBiexByKey].map(([k, v]) => [k, { ...v }] as const)));
    // The cofactor's change may have taken the file off a compensated layer that was not ready at
    // the other cofactor; at its own cofactor the layer is back.
    if (
      snapshot.activeLayer === "compensated" &&
      this._activeLayer !== "compensated" &&
      this.compensatedLayerStatus().state === "ready"
    ) {
      this._activeLayer = "compensated";
    }
    const scales = this.channelScales;
    if (scales && snapshot.shared) {
      const { contextKey } = snapshot.shared;
      for (const [key, was] of snapshot.shared.channels) {
        if (was.w === undefined) scales.resetLogicleW(contextKey, key);
        else scales.setLogicleW(contextKey, key, was.w);
        if (was.cofactor === undefined) scales.resetScatterCofactor(contextKey, key);
        else scales.setScatterCofactor(contextKey, key, was.cofactor);
        scales.setScatterLinear(contextKey, key, !was.scatterArcsinh);
        scales.setFluorArcsinh(contextKey, key, was.fluorArcsinh);
        scales.setFluorBiex(contextKey, key, was.biex ?? null);
      }
    }
    if (cofactorChanged || previousActiveLayer !== this._activeLayer) this.invalidateAll();
    else for (const idx of touched) this.invalidateChannel(idx);
    const activeDataChanged = (cofactorChanged && this.instrument === "cytof") || previousActiveLayer !== this._activeLayer;
    const layerStateChanged = previousActiveLayer !== this._activeLayer ||
      this.compensatedLayerStatusKey() !== previousLayerStatus;
    this.publishRevisions(activeDataChanged, layerStateChanged);
  }

  restoreSpillover(snapshot: SpilloverSnapshot): void {
    // Compensation off before the matrix beneath it changes, as installExternalSpillover does,
    // so no compensated layer computed from the matrix being discarded survives.
    this.discardMatrixLayer();
    const matrixChanged = this._spillover !== snapshot.spillover ||
      this._spilloverOrigin !== snapshot.origin ||
      this._externalSource !== (snapshot.externalSource ?? null);
    this._spillover = snapshot.spillover;
    this._spilloverOrigin = snapshot.origin;
    this._externalSource = snapshot.externalSource ?? null;
    if (matrixChanged) this._compensationRevision++;
    if (!snapshot.compensationEnabled) return;
    // A file on a Compensation-tab profile goes back on that layer, which turning compensation
    // off left installed. setCompensation(true) refuses beside a profile layer, so a rollback
    // through it left the file on Original and threw out of the rollback itself.
    if (snapshot.activeProfileHash) {
      const status = this.compensatedLayerStatus();
      if (
        status.state === "missing" ||
        status.metadata.runtimeIdentity !== "profile" ||
        status.metadata.profileHash !== snapshot.activeProfileHash
      ) {
        throw new Error(
          "The compensation profile this file was compensated with is no longer installed on it, so it was left on its original values.",
        );
      }
      this.setActiveLayer("compensated");
      return;
    }
    this.setCompensation(true);
  }

  constructor(given: FcsFile, opts: SampleOpts = {}) {
    // GateLab's own display export: put back to linear through the transforms it records, and
    // drawn as stored, or refused (T-D1; decision 6).
    const display = displayExportValues(given);
    const fcs = display?.fcs ?? given;
    this._fcs = fcs;
    this.detectedInstrument = fcs.instrument;
    this.cytofCofactor = display?.cofactor ?? opts.cytofCofactor ?? 5;
    this.storedDisplayCofactor = display ? display.cofactor : null;
    this.hostedAssay = opts.hostedAssay ?? null;
    this.channels = resolveChannels(fcs);
    this.channels.forEach((c, i) => this.byName.set(c.key, i));
    for (const [key, spec] of Object.entries(opts.channelTransforms ?? {})) {
      if (spec.kind !== "biex") continue;
      const { kind: _kind, ...params } = spec;
      void _kind;
      this.recordedBiexByKey.set(key, params);
    }
    const pnnToKey = new Map<string, string>();
    for (const c of this.channels) pnnToKey.set(c.pnn, c.key);
    this._spillover = extractDisplaySpillover(
      fcs.spillover,
      (pnn) => pnnToKey.get(pnn) ?? null,
      isScatterChannel,
      isQcChannel,
    );
    this.ownSpillover = this._spillover;
    this.storedCompensation = opts.hostedAssay?.role === "compensated"
      ? Object.freeze({ kind: "hosted-assay" as const, assayId: opts.hostedAssay.id, role: "compensated" as const })
      : storedCompensationEvidence(fcs.keywords);
    // A matrix naming a parameter the file lacks (or one the channel filter left out) is cut
    // down to the rest by extractDisplaySpillover. Dropping a channel that spills into the
    // others changes the result, so it is recorded as the external path records it, instead of
    // being absorbed silently. Scatter and QC channels are left out by design and not reported.
    if (this._spillover && fcs.spillover) {
      const kept = new Set(this._spillover.channels);
      const dropped = fcs.spillover.channels.filter((pnn) => {
        const key = pnnToKey.get(pnn);
        if (key === undefined) return true;
        return !kept.has(key) && !isScatterChannel(key) && !isQcChannel(key);
      });
      if (dropped.length) {
        this._spilloverOrigin = Object.freeze({ kind: "fcs" as const, droppedChannels: Object.freeze(dropped) });
      }
    }
    // Each channel is then shown in the transform the export records, or the file is refused:
    // display, gating and export agree.
    if (display) {
      this.channels.forEach((c, i) => {
        const shown = this.transformSpec(c.key);
        if (JSON.stringify(shown) !== JSON.stringify(display.specs[c.columnIndex] ?? display.specs[i])) {
          throw new DisplayValuesFcsError(
            `This file holds GateLab's transformed display values (GATELAB_ASSAY=display), and ${c.pnn || c.key} records ` +
              `${displayTransformToken(display.specs[c.columnIndex] ?? display.specs[i])}, where GateLab shows it as ${displayTransformToken(shown)}, ` +
              "so it is not opened. Export the population again with Original or Compensated values to gate it in GateLab.",
          );
        }
      });
    }
  }

  /**
   * The arcsinh cofactor of GateLab's own display export opened again (its values put back to
   * linear and drawn as stored, at this cofactor, which stays); null for any other file.
   */
  readonly storedDisplayCofactor: number | null;

  // ── Compensation ────────────────────────────────────────────────────────────
  private _activeLayer: AssayLayer = "original";
  private _dataRevision = 0;
  private _layerRevision = 0;
  private _compensationRevision = 0;
  private compensatedLayer: RuntimeCompensatedLayer | null = null;
  /**
   * The layer that was active when an instrument-mode change made it stale (a flow matrix on a
   * file now read as CyTOF). A later mode change under which that same layer is ready makes it
   * active again; any other change of the layer or of the active layer forgets it (CI-1).
   */
  private layerSuspendedByInstrument: RuntimeCompensatedLayer | null = null;
  private readonly dataRevisionListeners = new Set<() => void>();
  private readonly layerRevisionListeners = new Set<() => void>();

  /** The active linear-count layer used by display, gating, statistics, and plots. */
  get activeLayer(): AssayLayer {
    return this._activeLayer;
  }

  /** Stable identity for display-space annotations derived from the active assay. */
  get activeAssayBindingKey(): string {
    if (this._activeLayer === "original") return "original";
    const metadata = this.compensatedLayer?.metadata;
    if (!metadata) return "compensated:unavailable";
    return metadata.runtimeIdentity === "profile"
      ? `compensated:profile:${metadata.profileHash}`
      : this.legacyCompensatedBindingKey;
  }

  /**
   * The assay identity of a Compensated layer computed from the file's own or an external matrix,
   * under the matrix in place now. The file's own matrix keeps the key every such layer had until
   * 2026-12, so what was saved under it still matches; any other matrix is named by its channels
   * and coefficients. One key for every matrix let a Division fit or a pending gate edit made on
   * one matrix's values stand on another's after a workspace's matrix replaced the file's.
   */
  get legacyCompensatedBindingKey(): string {
    const current = this._spillover;
    if (current === null) return "compensated:legacy-embedded-fcs";
    const identity = spilloverIdentity(current);
    return this.ownSpillover !== null && identity === spilloverIdentity(this.ownSpillover)
      ? "compensated:legacy-embedded-fcs"
      : `compensated:legacy-matrix:${identity}`;
  }

  /**
   * Exact display-coordinate context shared by per-channel plot ranges.
   *
   * Unlike `displayCoordinateBindingKey`, this deliberately avoids constructing
   * every channel transform (which can sort an entire signal column). For this Sample,
   * it contains every setting that can change those transforms, plus the active assay
   * identity, so UI state fitted in one context is never silently reused in another.
   */
  get displayTransformContextKey(): string {
    const orderedOverrides = (source: ReadonlyMap<number, number>) =>
      [...source.entries()]
        .map(([index, value]) => [this.channels[index]?.key ?? `#${index}`, value] as const)
        .sort(([left], [right]) => left.localeCompare(right));
    return JSON.stringify([
      this.activeAssayBindingKey,
      this.hostedAssay?.id ?? null,
      this.instrument,
      this.instrument === "cytof" ? this.cytofCofactor : null,
      this.instrument === "flow" ? orderedOverrides(this.wOverride) : [],
      this.instrument === "flow" ? orderedOverrides(this.scatterCofactorOverride) : [],
      // Shared settings, and the generation of the participant roster. An explicit change
      // re-keys only the channels it touched; the roster moves only when a file is added or
      // removed, which is the only time the shared auto estimate can change. Keeping this
      // precise matters because compensation staging keys off this same identity.
      this.channelScales
        ? [
            this.channelScales.identityFor(
              this.workspaceScaleContextKey,
              this.channels.map((channel) => channel.key),
            ),
            this.channelScales.rosterVersion,
          ]
        : [],
      // Linear scatter changes a channel's transform to identity, so it belongs here for
      // the same reason the cofactor does. Omitting it let the plot reuse display
      // coordinates computed under arcsinh while the gate outline, which is transformed
      // live from raw space, moved to the new scale — the gate appeared to jump off its
      // own events while the event count stayed correct.
      this.instrument === "flow" ? [...this.scatterArcsinh].map((i) => this.channels[i]?.key ?? `#${i}`).sort() : [],
      // Same reasoning for the fluorescence arcsinh choice: it swaps logicle for asinh, so
      // display coordinates computed under the old transform must not be reused.
      this.instrument === "flow" ? [...this.fluorArcsinh].map((i) => this.channels[i]?.key ?? `#${i}`).sort() : [],
    ]);
  }

  /**
   * Workspace-wide axis ranges are shared across files in the same assay family.
   *
   * Individual FCS files can have different automatically estimated transform
   * parameters, but selecting a different file must not swap the user's axis frame.
   * Original and compensated measurements remain separate because their coordinates
   * are not interchangeable.
   */
  get workspaceScaleContextKey(): string {
    // A hosted sample's key carries the assay it draws: one assay's frame is not another's. A
    // file's key is as it always was, which hand-built keys elsewhere rely on.
    return JSON.stringify(this.hostedAssay
      ? [this.activeLayer, this.instrument, this.hostedAssay.id]
      : [this.activeLayer, this.instrument]);
  }

  /**
   * The context a locked comparison shares: the assay family alone. Locking the scales means
   * one frame for every file, and for the original and compensated views of each, so the
   * active layer is left out on purpose.
   */
  get lockedScaleContextKey(): string {
    return JSON.stringify(this.hostedAssay ? [this.instrument, this.hostedAssay.id] : [this.instrument]);
  }

  /** Exact active assay + display-transform identity for one channel's annotations. */
  displayCoordinateBindingKey(channelKey: string): string {
    const idx = this.byName.get(channelKey);
    if (idx === undefined) throw new Error(`Unknown channel '${channelKey}'.`);
    const channel = this.channels[idx];
    const transform = this.transform(idx);
    let transformBinding: readonly unknown[];
    if (transform.kind === "identity") {
      transformBinding = ["identity"];
    } else if (this.instrument === "cytof") {
      transformBinding = ["asinh", this.cytofCofactor];
    } else if (isScatterChannel(channel.pnn) || isScatterChannel(channel.key) || this.isImagingFeatureAxis(idx)) {
      transformBinding = ["asinh", this.currentScatterCofactor(idx)];
    } else if (transform.kind === "logicle") {
      transformBinding = ["logicle", this.logicleT(idx), this.currentLogicleW(idx)];
    } else {
      transformBinding = ["asinh-fallback", this.currentFluorCofactor(idx)];
    }
    return JSON.stringify([
      this.activeAssayBindingKey,
      // One assay's coordinates are not another's: a division fitted on counts is not valid on
      // a corrected exprs, though both are drawn through arcsinh 5.
      ...(this.hostedAssay ? [this.hostedAssay.id] : []),
      this.instrument,
      channel.pnn,
      channel.columnIndex,
      transformBinding,
    ]);
  }

  /** Monotonic identity for changes to values/coordinates read from the active assay. */
  get dataRevision(): number {
    return this._dataRevision;
  }

  /** Observe active-data revisions without exposing mutable Sample internals. */
  subscribeDataRevision(listener: () => void): () => void {
    this.dataRevisionListeners.add(listener);
    return () => this.dataRevisionListeners.delete(listener);
  }

  /** Monotonic identity for installed-layer, readiness, or active-layer state changes. */
  get layerRevision(): number {
    return this._layerRevision;
  }

  /** Observe compensation-layer/status revisions without invalidating analytical consumers. */
  subscribeLayerRevision(listener: () => void): () => void {
    this.layerRevisionListeners.add(listener);
    return () => this.layerRevisionListeners.delete(listener);
  }

  /**
   * A number that increases whenever the compensation in use changes: the matrix (the file's own,
   * an external one, one put back by a rollback) or the layer (installed, activated, dropped, or
   * its readiness). It does not change with a display transform, a scale or a derived channel.
   * For in-memory caches and effects only: it is never saved, and what is saved keys on content
   * (activeAssayBindingKey, displayCoordinateBindingKey).
   */
  get compensationRevision(): number {
    return this._compensationRevision;
  }

  /** True when a (non-identity) spillover is available to apply, from the file or otherwise. */
  get hasCompensation(): boolean {
    return this.spillover !== null;
  }

  /** Backward-compatible UI bridge; explicit consumers should use activeLayer/status. */
  get compensationEnabled(): boolean {
    return this._activeLayer === "compensated";
  }

  /** Metadata for the active Compensated layer, or null while Original is active. */
  get activeCompensatedLayerMetadata(): CompensatedLayerMetadata | null {
    return this._activeLayer === "compensated"
      ? this.compensatedLayer?.metadata ?? null
      : null;
  }

  /** True only for the legacy embedded-FCS layer understood by current Gating-ML I/O. */
  get embeddedCompensationEnabled(): boolean {
    return this.activeCompensatedLayerMetadata?.runtimeIdentity === "legacy-embedded-fcs";
  }

  /**
   * Describe the installed layer and, when supplied, verify it is the exact
   * persisted profile binding the caller expects. A legacy embedded layer is
   * usable by the existing toggle but cannot impersonate a hashed profile.
   */
  compensatedLayerStatus(
    expected?: PersistedCompensatedLayerBinding,
  ): CompensatedLayerStatus {
    const layer = this.compensatedLayer;
    if (!layer) return MISSING_COMPENSATED_LAYER;

    const reasons: CompensatedLayerStaleReason[] = [];
    const metadata = layer.metadata;
    const expectedInstrument = metadata.kind === "flow-spillover" ? "flow" : "cytof";
    if (this.instrument !== expectedInstrument) reasons.push("sample-kind-mismatch");
    if (
      metadata.transformBinding.kind === "cytof-asinh" &&
      metadata.transformBinding.cofactor !== this.cytofCofactor
    ) {
      reasons.push("transform-binding-mismatch");
    }

    if (expected) {
      if (metadata.runtimeIdentity === "legacy-embedded-fcs") {
        reasons.push("legacy-layer-unverifiable");
      } else {
        if (metadata.profileId !== expected.profileId) reasons.push("profile-id-mismatch");
        if (metadata.profileHash !== expected.profileHash) reasons.push("profile-hash-mismatch");
        if (metadata.matrixHash !== expected.matrixHash) reasons.push("matrix-hash-mismatch");
        if (metadata.kind !== expected.kind) reasons.push("kind-mismatch");
        if (metadata.method !== expected.method) reasons.push("method-mismatch");
        if (!sameStrings(metadata.includedPnns, expected.includedPnns)) {
          reasons.push("included-pnns-mismatch");
        }
        if (!sameChannelBindings(metadata.channelBindings, expected.channelBindings)) {
          reasons.push("channel-bindings-mismatch");
        }
        if (!sameTransformBinding(metadata.transformBinding, expected.transformBinding)) {
          reasons.push("transform-binding-mismatch");
        }
      }
    }

    return reasons.length > 0
      ? Object.freeze({
          state: "stale",
          metadata,
          reasons: Object.freeze(reasons),
        })
      : Object.freeze({ state: "ready", metadata });
  }

  /**
   * Fully validate one caller-owned layer without changing the installed or active assay. The
   * validated values are defensively copied before an opaque prepared token is returned, so the
   * caller cannot mutate scientific state between preparation and an atomic batch commit.
   */
  prepareCompensatedLayer(
    input: CompensatedLayerInput,
    options: PrepareCompensatedLayerOptions = {},
  ): PreparedCompensatedLayer {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid compensated layer: input is required.");
    }
    this.refuseStoredCompensated();
    const metadata = this.freezeProfileMetadata(input.metadata);
    const nextActive = options.activeLayer ?? this._activeLayer;
    if (nextActive !== "original" && nextActive !== "compensated") {
      throw new Error(`Invalid active assay layer '${String(nextActive)}'.`);
    }

    if (Array.isArray(input.columns)) {
      for (const output of input.columns) {
        if (
          output &&
          typeof SharedArrayBuffer !== "undefined" &&
          output.values?.buffer instanceof SharedArrayBuffer
        ) {
          throw new Error(
            "Invalid compensated layer: SharedArrayBuffer inputs are not accepted.",
          );
        }
      }
    }
    this.validateRuntimeLayer(metadata, input.columns);
    const ownedColumns = input.columns.map((output) => Object.freeze({
      pnn: output.pnn,
      fcsColumnIndex: output.fcsColumnIndex,
      values: Float32Array.from(output.values),
    }));
    // Revalidate the owned snapshot as well as the caller's source so only finite copied
    // values can cross the prepared-layer boundary.
    const candidate = this.validateRuntimeLayer(metadata, ownedColumns);
    return this.registerPreparedCompensatedLayer(candidate, nextActive);
  }

  /**
   * Allocate a private, non-installed output transaction for one worker Apply job. The returned
   * token exposes none of its destination arrays; every appended value is checked and copied.
   */
  beginCompensatedLayerStaging(
    metadataInput: PersistedCompensatedLayerBinding,
    outputBindingsInput: readonly CompensatedLayerOutputBinding[],
    identity: CompensatedLayerStagingIdentity,
    options: BeginCompensatedLayerStagingOptions = {},
  ): CompensatedLayerStaging {
    const metadata = this.freezeProfileMetadata(metadataInput);
    const nextActive = options.activeLayer ?? this._activeLayer;
    if (nextActive !== "original" && nextActive !== "compensated") {
      throw new Error(`Invalid active assay layer '${String(nextActive)}'.`);
    }
    if (
      !identity ||
      typeof identity.jobId !== "string" ||
      identity.jobId.trim().length === 0 ||
      typeof identity.jobToken !== "string" ||
      identity.jobToken.trim().length === 0 ||
      typeof identity.bindingKey !== "string" ||
      identity.bindingKey.trim().length === 0
    ) {
      throw new Error("Invalid compensated staging identity.");
    }
    if (!Array.isArray(outputBindingsInput)) {
      throw new Error("Invalid compensated staging: output bindings must be an array.");
    }
    const expected = metadata.channelBindings
      .filter(({ included }) => included)
      .map((binding, solveIndex) => {
        if (metadata.kind === "flow-spillover" && binding.matrixSourceIndex === null) {
          throw new Error("Invalid compensated staging: every flow output needs a matrix source.");
        }
        return Object.freeze({
          pnn: binding.pnn,
          fcsColumnIndex: binding.fcsColumnIndex,
          matrixSourceIndex: metadata.kind === "cytof-spillover"
            ? solveIndex
            : binding.matrixSourceIndex!,
        });
      })
      .sort((left, right) => left.matrixSourceIndex - right.matrixSourceIndex);
    if (outputBindingsInput.length !== expected.length) {
      throw new Error("Invalid compensated staging: output bindings do not match the profile.");
    }
    const outputBindings = expected.map((binding, index) => {
      if (!Object.prototype.hasOwnProperty.call(outputBindingsInput, index)) {
        throw new Error("Invalid compensated staging: output bindings must not be sparse.");
      }
      const supplied = outputBindingsInput[index];
      if (
        !supplied ||
        supplied.pnn !== binding.pnn ||
        supplied.fcsColumnIndex !== binding.fcsColumnIndex ||
        supplied.matrixSourceIndex !== binding.matrixSourceIndex
      ) {
        throw new Error("Invalid compensated staging: source-order output identity mismatch.");
      }
      return binding;
    });
    const columns = outputBindings.map(({ pnn, fcsColumnIndex }) => Object.freeze({
      pnn,
      fcsColumnIndex,
      values: new Float32Array(this.fcs.nEvents),
    }));
    const candidate = this.validateRuntimeLayer(metadata, columns, {
      skipFiniteValidation: true,
    });
    const staging = Object.freeze({
      [COMPENSATED_LAYER_STAGING]: true as const,
    });
    compensatedLayerStagings.set(staging, {
      sample: this,
      context: this.captureAssayPreparationContext(),
      jobId: identity.jobId,
      jobToken: identity.jobToken,
      bindingKey: identity.bindingKey,
      outputBindings: Object.freeze(outputBindings),
      eventCount: this.fcs.nEvents,
      compensatedLayer: candidate,
      activeLayer: nextActive,
      allowOutOfOrderChunks: options.allowOutOfOrderChunks === true,
      writtenRanges: [],
      processedEvents: 0,
    });
    return staging;
  }

  /** Verify and copy one contiguous source-order worker segment into private staging arrays. */
  appendCompensatedLayerStagingChunk(
    staging: CompensatedLayerStaging,
    chunk: CompensatedLayerStagingChunk,
  ): void {
    const record = compensatedLayerStagings.get(staging);
    if (!record || record.sample !== this) {
      throw new Error("Invalid compensated staging: forged, aborted, or already finished token.");
    }
    if (
      !chunk ||
      chunk.jobId !== record.jobId ||
      chunk.jobToken !== record.jobToken ||
      chunk.bindingKey !== record.bindingKey
    ) {
      throw new Error("Invalid compensated staging: worker job identity mismatch.");
    }
    if (!this.assayPreparationContextMatches(record.context)) {
      compensatedLayerStagings.delete(staging);
      throw new Error("Invalid compensated staging: Sample context changed during Apply.");
    }
    if (!Number.isSafeInteger(chunk.startEvent) || chunk.startEvent < 0) {
      throw new Error("Invalid compensated staging: chunk start must be a non-negative safe integer.");
    }
    if (
      !Array.isArray(chunk.outputBindings) ||
      !Array.isArray(chunk.columns) ||
      chunk.outputBindings.length !== record.outputBindings.length ||
      chunk.columns.length !== record.outputBindings.length
    ) {
      throw new Error("Invalid compensated staging: malformed worker output columns.");
    }
    const eventCount = chunk.columns[0]?.length ?? 0;
    if (
      eventCount <= 0 ||
      chunk.startEvent + eventCount > record.eventCount
    ) {
      throw new Error("Invalid compensated staging: worker chunk is empty or outside the sample.");
    }
    for (let source = 0; source < record.outputBindings.length; source++) {
      if (
        !Object.prototype.hasOwnProperty.call(chunk.outputBindings, source) ||
        !Object.prototype.hasOwnProperty.call(chunk.columns, source)
      ) {
        throw new Error("Invalid compensated staging: worker output must not be sparse.");
      }
      const expected = record.outputBindings[source];
      const supplied = chunk.outputBindings[source];
      const column = chunk.columns[source];
      if (
        !supplied ||
        supplied.pnn !== expected.pnn ||
        supplied.fcsColumnIndex !== expected.fcsColumnIndex ||
        supplied.matrixSourceIndex !== expected.matrixSourceIndex ||
        !(column instanceof Float32Array) ||
        column.length !== eventCount
      ) {
        throw new Error("Invalid compensated staging: source-order worker output mismatch.");
      }
      if (
        typeof SharedArrayBuffer !== "undefined" &&
        column.buffer instanceof SharedArrayBuffer
      ) {
        throw new Error(
          "Invalid compensated staging: SharedArrayBuffer worker outputs are not accepted.",
        );
      }
      for (let event = 0; event < eventCount; event++) {
        if (!Number.isFinite(column[event])) {
          compensatedLayerStagings.delete(staging);
          throw new Error(
            `Invalid compensated staging: output '${expected.pnn}' contains a non-finite value at event ${chunk.startEvent + event + 1}.`,
          );
        }
      }
    }
    const chunkEnd = chunk.startEvent + eventCount;
    if (record.allowOutOfOrderChunks) {
      if (record.writtenRanges.some(([start, end]) => chunk.startEvent < end && chunkEnd > start)) {
        throw new Error("Invalid compensated staging: parallel chunks must not overlap.");
      }
    } else if (chunk.startEvent !== record.processedEvents) {
      throw new Error("Invalid compensated staging: chunks must be contiguous and ordered.");
    }
    for (let source = 0; source < record.outputBindings.length; source++) {
      const binding = record.outputBindings[source];
      record.compensatedLayer.columnsByFcsIndex
        .get(binding.fcsColumnIndex)!
        .set(chunk.columns[source], chunk.startEvent);
    }
    record.writtenRanges.push(Object.freeze([chunk.startEvent, chunkEnd]));
    record.processedEvents += eventCount;
  }

  /** Seal a complete private staging transaction into a batch-commit token. */
  finishCompensatedLayerStaging(
    staging: CompensatedLayerStaging,
    identity: CompensatedLayerStagingIdentity,
  ): PreparedCompensatedLayer {
    const record = compensatedLayerStagings.get(staging);
    if (!record || record.sample !== this) {
      throw new Error("Invalid compensated staging: forged, aborted, or already finished token.");
    }
    if (
      identity.jobId !== record.jobId ||
      identity.jobToken !== record.jobToken ||
      identity.bindingKey !== record.bindingKey
    ) {
      throw new Error("Invalid compensated staging: worker job identity mismatch.");
    }
    if (
      record.processedEvents !== record.eventCount ||
      !this.assayPreparationContextMatches(record.context)
    ) {
      throw new Error("Invalid compensated staging: result is incomplete or Sample context changed.");
    }
    compensatedLayerStagings.delete(staging);
    return this.registerPreparedCompensatedLayer(
      record.compensatedLayer,
      record.activeLayer,
      record.context,
    );
  }

  abortCompensatedLayerStaging(staging: CompensatedLayerStaging): void {
    const record = compensatedLayerStagings.get(staging);
    if (record?.sample === this) compensatedLayerStagings.delete(staging);
  }

  /**
   * Commit one or more prepared Samples as a batch. Every token and captured context is checked
   * before the first mutation; all states and revisions advance before any observer is notified.
   */
  static commitPreparedCompensatedLayers(
    preparedLayers: readonly PreparedCompensatedLayer[],
  ): void {
    if (!Array.isArray(preparedLayers)) {
      throw new Error("Invalid prepared compensation batch: an array is required.");
    }

    const records: PreparedCompensatedLayerRecord[] = [];
    const seenSamples = new Set<Sample>();
    for (let index = 0; index < preparedLayers.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(preparedLayers, index)) {
        throw new Error("Invalid prepared compensation batch: entries must not be sparse.");
      }
      const prepared = preparedLayers[index];
      const record = preparedCompensatedLayers.get(prepared);
      if (!record) {
        throw new Error("Invalid prepared compensation batch: forged or already committed token.");
      }
      if (seenSamples.has(record.sample)) {
        throw new Error("Invalid prepared compensation batch: each Sample may appear only once.");
      }
      seenSamples.add(record.sample);
      records.push(record);
    }

    const changes: AssayLayerChange[] = [];
    for (const record of records) {
      if (!record.sample.assayPreparationContextMatches(record.context)) {
        throw new Error("Cannot commit compensated layer: Sample context changed after preparation.");
      }
      changes.push(record.sample.describeAssayLayerChange(
        record.compensatedLayer,
        record.activeLayer,
      ));
    }

    // Prepared tokens become single-use only once the entire batch has passed prevalidation.
    for (const prepared of preparedLayers) preparedCompensatedLayers.delete(prepared);
    for (const change of changes) change.sample.applyAssayLayerChange(change);
    for (const change of changes) {
      change.sample.notifyRevisions(change.activeDataChanged, change.layerChanged);
    }
  }

  /**
   * Install a complete, already-solved profile result. Validation is
   * transactional: no Sample state or cache changes until every binding and
   * every value has passed the scientific identity boundary.
   */
  installCompensatedLayer(
    input: CompensatedLayerInput,
    options: PrepareCompensatedLayerOptions = {},
  ): void {
    const prepared = this.prepareCompensatedLayer(input, options);
    Sample.commitPreparedCompensatedLayers([prepared]);
  }

  /** Remove the derived layer; an active Compensated view returns to Original atomically. */
  removeCompensatedLayer(): void {
    if (!this.compensatedLayer) return;
    this.commitAssayLayerChange(null, "original");
  }

  /** Switch which complete linear-count layer all Sample consumers read. */
  setActiveLayer(
    layer: AssayLayer,
    expected?: PersistedCompensatedLayerBinding,
  ): void {
    if (layer !== "original" && layer !== "compensated") {
      throw new Error(`Invalid active assay layer '${String(layer)}'.`);
    }
    if (layer === "compensated") {
      const status = this.compensatedLayerStatus(expected);
      if (status.state !== "ready") throw this.unavailableCompensatedLayerError(status);
    }
    if (layer === this._activeLayer) return;
    this.commitAssayLayerChange(this.compensatedLayer, layer);
  }

  /**
   * What an external matrix would compensate here, without installing anything.
   *
   * Lets a caller show the consequences — including which parameters this file does not have —
   * and get confirmation before the sample is changed.
   */
  externalSpilloverPreview(matrix: { channels: string[]; matrix: number[][] }): {
    display: DisplaySpillover | null;
    dropped: string[];
  } {
    const pnnToKey = new Map<string, string>();
    for (const c of this.channels) pnnToKey.set(c.pnn, c.key);
    // FlowJo rewrites a parameter name containing "/" with "_" inside its workspace, in the
    // keyword table, the spillover matrix and the gate dimensions alike: "LIVE/DEAD Aqua-A" in
    // the file is "LIVE_DEAD Aqua-A" in the matrix (Michaelis et al. 2025, LSRFortessa X-20).
    // Looked up by exact name that channel was dropped, and the other seven were compensated
    // without the row that spills into them. A matrix channel with no exact match is therefore
    // tried with that one substitution, and accepted only when it names exactly one parameter
    // that way. Nothing else is fuzzed.
    const lookup = (pnn: string): string | null => {
      const exact = pnnToKey.get(pnn);
      if (exact !== undefined) return exact;
      const hits = this.channels.filter((c) => c.pnn.replace(/\//g, "_") === pnn);
      return hits.length === 1 ? hits[0].key : null;
    };
    const display = extractDisplaySpillover(matrix, lookup, isScatterChannel, isQcChannel);
    // extractDisplaySpillover keeps only the channels this file has and takes that sub-matrix.
    // Dropping a channel that spills into the others changes the result, so it is reported
    // rather than absorbed silently.
    const kept = new Set(display?.channels ?? []);
    const dropped = matrix.channels.filter((pnn) => {
      const key = lookup(pnn);
      return key === null || !kept.has(key);
    });
    return { display, dropped };
  }

  /**
   * Supply a spillover matrix the FCS itself does not carry.
   *
   * BD FACSDiva exports routinely have no `$SPILLOVER`: the matrix lives in the FlowJo workspace
   * instead, and gates drawn on `Comp-`-prefixed parameters cannot be evaluated without it. Once
   * installed, the matrix behaves exactly like an embedded one — `setCompensation()`, gating,
   * statistics and export all read it through `spillover` — so nothing downstream needs to know.
   *
   * Replacing a matrix the file already carries requires `replaceEmbedded`, because doing it
   * silently would change every gated population with nothing on screen to explain why. It is a
   * real case rather than a hypothetical: a BD FACSDiva export writes the ACQUISITION matrix into
   * the file (under `SPILL`), while the operator's later adjustment lives only in the FlowJo
   * workspace -- and it is the adjusted one the gates were drawn under. Preferring the file's
   * would place every fluorescence gate slightly wrong and look entirely healthy.
   */
  installExternalSpillover(
    matrix: { channels: string[]; matrix: number[][] },
    label: string,
    opts: {
      replaceEmbedded?: boolean;
      /**
       * The parameters the matrix must leave out on this file, no more and no fewer: what a saved
       * workspace recorded it leaving out (ExternalSpillover.leftOut, absent meaning none).
       */
      leftOut?: readonly string[];
    } = {},
  ): void {
    this.refuseStoredCompensated();
    if (this.instrument !== "flow") {
      throw new Error("An external spillover matrix applies to flow data only.");
    }
    const embedded = this._spillover;
    if (embedded !== null && !opts.replaceEmbedded) {
      throw new Error(
        "This file already carries a spillover matrix, so an external one was not applied.",
      );
    }
    const { display, dropped } = this.externalSpilloverPreview(matrix);
    if (!display) {
      throw new Error(
        `"${label}" has no usable compensation for this file: fewer than two of its ` +
          `${matrix.channels.length} parameters are fluorescence channels present here, or the ` +
          "matrix is an identity.",
      );
    }
    if (opts.leftOut) {
      const then = new Set(opts.leftOut);
      const now = new Set(dropped);
      const lost = dropped.filter((pnn) => !then.has(pnn));
      const gained = opts.leftOut.filter((pnn) => !now.has(pnn));
      if (lost.length || gained.length) {
        const parts = [
          ...(lost.length ? [`${lost.join(", ")} ${lost.length === 1 ? "is not a fluorescence parameter" : "are not fluorescence parameters"} of this file.`] : []),
          ...(gained.length ? [`${gained.join(", ")} ${gained.length === 1 ? "was" : "were"} left out then and would be compensated now.`] : []),
        ];
        throw new Error(`"${label}" no longer applies to this file as it did when the workspace was saved: ${parts.join(" ")}`);
      }
    }
    // Compensation must be off before the layer beneath it changes, or the installed compensated
    // layer would keep values derived from the matrix being replaced.
    this.discardMatrixLayer();
    this._spillover = display;
    this._externalSource = {
      label, channels: [...matrix.channels], matrix: matrix.matrix.map((row) => [...row]),
      ...(dropped.length ? { leftOut: [...dropped] } : {}),
    };
    this._spilloverOrigin = Object.freeze({
      kind: "external" as const,
      label,
      droppedChannels: Object.freeze(dropped),
      // Against the file's own matrix, not the one active until now, which may be an earlier
      // external one: a second external matrix on a file with none of its own was recorded as
      // replacing the file's.
      replacedEmbedded: this.ownSpillover !== null,
      maxDeviationFromEmbedded: this.ownSpillover === null ? null : maxCoefficientDelta(this.ownSpillover, display),
    });
    this._compensationRevision++;
  }

  /**
   * Take away the layer computed from the file's or an external matrix, before that matrix is
   * replaced. The layer can be installed without being active: an instrument-mode change away
   * from flow and back leaves it so. Left in place then, turning compensation on afterwards
   * re-activated it, and the file was compensated with the matrix that had been replaced.
   */
  private discardMatrixLayer(): void {
    if (this.compensationEnabled) this.setCompensation(false);
    if (this.compensatedLayer?.metadata.runtimeIdentity === "legacy-embedded-fcs") this.removeCompensatedLayer();
  }

  /** Toggle spillover compensation (applied to raw fluor values before transforms). */
  setCompensation(on: boolean): void {
    if (!on) this.layerSuspendedByInstrument = null;
    if (on) this.refuseStoredCompensated();
    if (
      on &&
      this.compensatedLayer?.metadata.runtimeIdentity === "profile"
    ) {
      throw new Error(
        "Embedded FCS compensation cannot be enabled while a profile-derived layer is installed.",
      );
    }
    if (on === this.compensationEnabled) return;
    if (!on) {
      if (this.compensatedLayer?.metadata.runtimeIdentity === "legacy-embedded-fcs") {
        this.removeCompensatedLayer();
      } else {
        this.setActiveLayer("original");
      }
      return;
    }

    const installed = this.compensatedLayerStatus();
    if (
      installed.state === "ready" &&
      installed.metadata.runtimeIdentity === "legacy-embedded-fcs"
    ) {
      this.setActiveLayer("compensated");
      return;
    }
    // No matrix: nothing to compensate with, and the caller sees compensationEnabled stay false.
    if (!this.spillover) return;
    // A matrix that cannot be applied is said, never passed over: a caller that did not check
    // compensationEnabled afterwards (a version 2 workspace opened compensated) went on with every
    // fluorescence gate on the stored values (C-D3).
    if (this.instrument !== "flow") {
      throw new Error(
        `The spillover matrix applies to flow data, and this file is read as CyTOF (${this._instrumentMode === "auto" ? "detected" : "chosen by hand"}), so it was not compensated.`,
      );
    }

    const resolvedIndices = this.spillover.channels.map((key) => this.byName.get(key));
    if (resolvedIndices.some((index) => index === undefined)) {
      const missing = this.spillover.channels.filter((_, i) => resolvedIndices[i] === undefined);
      throw new Error(`The spillover matrix names channels this file does not have (${missing.join(", ")}), so it was not compensated.`);
    }
    const fluor = resolvedIndices.map((index) => this.originalColumnData(index!));
    let compensated: readonly Float32Array[];
    try {
      const result = solveFlowCompensation(
        fluor,
        this.spillover.matrix,
        DEFAULT_FLOW_SOLVER_SETTINGS,
        {
          output: "float32",
          computeReconstructionResidual: false,
          // The FCS parser has already materialised numeric columns, and validateRuntimeLayer()
          // transactionally checks every final Float32 value before the layer can be installed.
          validateMeasuredValues: false,
        },
      );
      if (!result.columns.every((column) => column instanceof Float32Array)) {
        throw new Error("Flow Apply did not return Float32 assay columns.");
      }
      compensated = result.columns as readonly Float32Array[];
    } catch (error) {
      // Reported, never swallowed: this returned without a word until 2026-09, so a caller that
      // did not check compensationEnabled afterwards (a FACSChorus import, a workspace opened with
      // compensation on) went on with every fluorescence gate on uncompensated values.
      if (error instanceof FlowCompensationError) {
        throw new Error(`The spillover matrix could not be applied: ${error.message}`);
      }
      throw error;
    }
    const bindings = resolvedIndices.map((index, matrixIndex) => {
      const channel = this.channels[index!];
      return Object.freeze({
        pnn: normalizePnn(channel.pnn),
        fcsColumnIndex: channel.columnIndex,
        matrixSourceIndex: matrixIndex,
        matrixReceiverIndex: matrixIndex,
        included: true,
      });
    });
    const metadata: LegacyEmbeddedCompensatedLayerMetadata = Object.freeze({
      runtimeIdentity: "legacy-embedded-fcs",
      kind: "flow-spillover",
      method: "matrix-inverse",
      includedPnns: Object.freeze(bindings.map(({ pnn }) => pnn)),
      channelBindings: Object.freeze(bindings),
      transformBinding: Object.freeze({ kind: "flow-linear" }),
    });
    const columns = resolvedIndices.map((index, matrixIndex) => ({
      pnn: normalizePnn(this.channels[index!].pnn),
      fcsColumnIndex: this.channels[index!].columnIndex,
      values: compensated[matrixIndex],
    }));
    const candidate = this.validateRuntimeLayer(metadata, columns);
    this.commitAssayLayerChange(candidate, "compensated");
  }
  /** Force the instrument mode ('auto' = the detected value). Rebuilds all derived caches
   *  because the display transform + gating space depend on the instrument. Intended as a
   *  recovery for an auto-detect miss — switch it before gating for best results, since the
   *  gating space (raw vs display) also flips with it. */
  setInstrumentMode(mode: "auto" | "flow" | "cytof"): void {
    if (mode === this._instrumentMode) return;
    const previousInstrument = this.instrument;
    const previousActiveLayer = this._activeLayer;
    const previousLayerStatus = this.compensatedLayerStatusKey();
    this._instrumentMode = mode;
    if (
      this._activeLayer === "compensated" &&
      this.compensatedLayerStatus().state !== "ready"
    ) {
      this._activeLayer = "original";
      this.layerSuspendedByInstrument = this.compensatedLayer;
    } else if (
      this._activeLayer === "original" &&
      this.layerSuspendedByInstrument !== null &&
      this.layerSuspendedByInstrument === this.compensatedLayer &&
      this.compensatedLayerStatus().state === "ready"
    ) {
      // Back under an instrument the layer fits: the file is compensated again, as it was (CI-1).
      this._activeLayer = "compensated";
      this.layerSuspendedByInstrument = null;
    }
    const activeDataChanged = previousInstrument !== this.instrument ||
      previousActiveLayer !== this._activeLayer;
    const layerStateChanged = previousActiveLayer !== this._activeLayer ||
      this.compensatedLayerStatusKey() !== previousLayerStatus;
    if (activeDataChanged) this.invalidateAll();
    this.publishRevisions(activeDataChanged, layerStateChanged);
  }
  /**
   * Frees the memory of a sample that has left the workspace or whose data were replaced (an R
   * host's drawn assay switched): its parsed columns, every derived column and cache, and the
   * compensated layer it holds. Something that still holds the object keeps only this shell, and
   * any later use of its values throws ReleasedSampleError instead of answering from nothing.
   * Call it only once nothing current refers to the sample. Releasing twice does nothing.
   */
  release(): void {
    if (this._fcs === null) return;
    this.releasedName = this._fcs.keywords?.["$FIL"]?.trim() || "a sample";
    this._fcs = null;
    this.compensatedLayer = null;
    this._compensationRevision++;
    this.layerSuspendedByInstrument = null;
    this.transformCache.clear();
    this.forgetDisplayColumns();
    this.gatingCache.clear();
    this.pinnedCache.clear();
    this.rangeCache.clear();
    this.logicleParamsCache.clear();
    this.biexWidthCache.clear();
    this.dataRevisionListeners.clear();
    this.layerRevisionListeners.clear();
    this.channelScales = undefined;
  }

  /**
   * Drops the display-space columns (and, for mass cytometry, the gating columns that are the
   * same arrays) of every channel whose key is not in `keep`, to free memory. They are rebuilt
   * on the next read, from the same values by the same transform, so nothing drawn, gated or
   * counted changes. Returns the bytes let go.
   */
  dropDisplayColumns(keep: ReadonlySet<string> = new Set()): number {
    this.assertLive();
    const dropped = new Set<Float32Array>();
    for (const [idx, column] of [...this.displayCache]) {
      if (keep.has(this.channels[idx]?.key)) continue;
      this.forgetDisplayColumn(idx);
      dropped.add(column);
    }
    for (const [idx, column] of [...this.gatingCache]) {
      if (keep.has(this.channels[idx]?.key)) continue;
      this.gatingCache.delete(idx);
      dropped.add(column);
    }
    let bytes = 0;
    for (const column of dropped) bytes += column.byteLength;
    return bytes;
  }

  /** Refuses use of a released sample's values (ReleasedSampleError). */
  private assertLive(): void {
    if (this._fcs === null) throw new ReleasedSampleError(this.releasedName ?? "a sample");
  }

  /** Drop every derived cache — raw data changed underneath (compensation / instrument change). */
  private invalidateAll(): void {
    this.transformCache.clear();
    this.forgetDisplayColumns();
    this.gatingCache.clear();
    // A gate's pinned column is keyed by the assay binding, and every embedded or external
    // matrix shares one binding key, so a matrix replaced by another (or a derived channel
    // given new values) left the old column in place and the gate kept its old members.
    this.pinnedCache.clear();
    this.rangeCache.clear();
    this.logicleParamsCache.clear();
    this.biexWidthCache.clear();
    // The scales shared across files are estimated from every file's values in a context, and
    // this file's values, or the context it is in, have just changed.
    this.channelScales?.participantChanged(this);
  }

  private freezeProfileMetadata(
    metadata: PersistedCompensatedLayerBinding,
  ): ProfileCompensatedLayerMetadata {
    if (!metadata || typeof metadata !== "object") {
      throw new Error("Invalid compensated layer: profile metadata is required.");
    }
    if (typeof metadata.profileId !== "string" || metadata.profileId.trim().length === 0) {
      throw new Error("Invalid compensated layer: profileId must be a non-blank string.");
    }
    const digest = /^sha256:[0-9a-f]{64}$/;
    if (!digest.test(metadata.profileHash) || !digest.test(metadata.matrixHash)) {
      throw new Error("Invalid compensated layer: profile and matrix SHA-256 hashes are required.");
    }
    if (
      !Array.isArray(metadata.includedPnns) ||
      !Array.isArray(metadata.channelBindings) ||
      !metadata.transformBinding ||
      typeof metadata.transformBinding !== "object"
    ) {
      throw new Error("Invalid compensated layer: profile bindings are incomplete.");
    }
    if (
      metadata.transformBinding.kind !== "flow-linear" &&
      metadata.transformBinding.kind !== "cytof-asinh"
    ) {
      throw new Error("Invalid compensated layer: unsupported transform binding.");
    }
    return Object.freeze({
      runtimeIdentity: "profile",
      profileId: metadata.profileId,
      profileHash: metadata.profileHash,
      matrixHash: metadata.matrixHash,
      kind: metadata.kind,
      method: metadata.method,
      includedPnns: Object.freeze(Array.from(metadata.includedPnns)),
      channelBindings: freezeChannelBindings(metadata.channelBindings),
      transformBinding: freezeTransformBinding(metadata.transformBinding),
    });
  }

  private validateRuntimeLayer(
    metadata: CompensatedLayerMetadata,
    columns: readonly CompensatedLayerColumn[],
    options: Readonly<{ skipFiniteValidation?: boolean }> = {},
  ): RuntimeCompensatedLayer {
    if (metadata.kind !== "flow-spillover" && metadata.kind !== "cytof-spillover") {
      throw new Error(`Invalid compensated layer: unsupported kind '${String(metadata.kind)}'.`);
    }
    if (metadata.method !== "matrix-inverse" && metadata.method !== "nnls") {
      throw new Error(`Invalid compensated layer: unsupported method '${String(metadata.method)}'.`);
    }
    const expectedInstrument = metadata.kind === "flow-spillover" ? "flow" : "cytof";
    const expectedMethod = metadata.kind === "flow-spillover" ? "matrix-inverse" : "nnls";
    if (metadata.method !== expectedMethod) {
      throw new Error(
        `Invalid compensated layer: ${metadata.kind} requires method ${expectedMethod}.`,
      );
    }
    if (this.instrument !== expectedInstrument) {
      throw new Error(
        `Invalid compensated layer: ${metadata.kind} cannot be installed on a ${this.instrument} sample.`,
      );
    }
    if (
      (metadata.kind === "flow-spillover" && metadata.transformBinding.kind !== "flow-linear") ||
      (metadata.kind === "cytof-spillover" && metadata.transformBinding.kind !== "cytof-asinh")
    ) {
      throw new Error("Invalid compensated layer: transform binding does not match its modality.");
    }
    if (
      metadata.transformBinding.kind === "cytof-asinh" &&
      (!Number.isFinite(metadata.transformBinding.cofactor) ||
        metadata.transformBinding.cofactor <= 0 ||
        metadata.transformBinding.cofactor !== this.cytofCofactor)
    ) {
      throw new Error(
        "Invalid compensated layer: CyTOF transform binding does not match the sample cofactor.",
      );
    }
    if (!Array.isArray(metadata.includedPnns) || metadata.includedPnns.length === 0) {
      throw new Error("Invalid compensated layer: at least one included $PnN is required.");
    }
    if (!Array.isArray(metadata.channelBindings) || !Array.isArray(columns)) {
      throw new Error("Invalid compensated layer: bindings and output columns must be arrays.");
    }
    for (let index = 0; index < metadata.includedPnns.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(metadata.includedPnns, index)) {
        throw new Error("Invalid compensated layer: included $PnNs must not contain sparse entries.");
      }
    }
    for (let index = 0; index < metadata.channelBindings.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(metadata.channelBindings, index)) {
        throw new Error("Invalid compensated layer: channel bindings must not contain sparse entries.");
      }
    }
    for (let index = 0; index < columns.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(columns, index)) {
        throw new Error("Invalid compensated layer: output columns must not contain sparse entries.");
      }
    }

    const includedPnns = metadata.includedPnns.map((pnn) =>
      typeof pnn === "string" ? normalizePnn(pnn) : ""
    );
    if (
      includedPnns.some((pnn, index) => pnn.length === 0 || pnn !== metadata.includedPnns[index]) ||
      new Set(includedPnns).size !== includedPnns.length
    ) {
      throw new Error("Invalid compensated layer: included $PnN identities must be canonical and unique.");
    }

    const includedBindings = new Map<string, MatrixChannelBinding>();
    const seenBindingIndices = new Set<number>();
    const seenBindingPnns = new Set<string>();
    const seenReceiverIndices = new Set<number>();
    const seenSourceIndices = new Set<number>();
    let previousReceiverIndex = -1;
    const sampleChannelsByPnn = new Map<string, ResolvedChannel[]>();
    for (const channel of this.channels) {
      const pnn = normalizePnn(channel.pnn);
      const matches = sampleChannelsByPnn.get(pnn) ?? [];
      matches.push(channel);
      sampleChannelsByPnn.set(pnn, matches);
    }
    for (const binding of metadata.channelBindings) {
      if (
        !binding ||
        typeof binding.pnn !== "string" ||
        !Number.isSafeInteger(binding.fcsColumnIndex) ||
        binding.fcsColumnIndex < 0 ||
        !Number.isSafeInteger(binding.matrixReceiverIndex) ||
        binding.matrixReceiverIndex < 0 ||
        (binding.matrixSourceIndex !== null &&
          (!Number.isSafeInteger(binding.matrixSourceIndex) || binding.matrixSourceIndex < 0)) ||
        typeof binding.included !== "boolean"
      ) {
        throw new Error("Invalid compensated layer: malformed channel binding.");
      }
      const pnn = normalizePnn(binding.pnn);
      if (pnn.length === 0 || pnn !== binding.pnn) {
        throw new Error("Invalid compensated layer: binding $PnN identities must be canonical.");
      }
      if (seenBindingIndices.has(binding.fcsColumnIndex)) {
        throw new Error("Invalid compensated layer: duplicate FCS column binding.");
      }
      if (seenBindingPnns.has(pnn)) {
        throw new Error("Invalid compensated layer: duplicate $PnN binding.");
      }
      if (
        seenReceiverIndices.has(binding.matrixReceiverIndex) ||
        binding.matrixReceiverIndex <= previousReceiverIndex
      ) {
        throw new Error(
          "Invalid compensated layer: matrix receiver bindings must be unique and ordered.",
        );
      }
      if (
        binding.matrixSourceIndex !== null &&
        seenSourceIndices.has(binding.matrixSourceIndex)
      ) {
        throw new Error("Invalid compensated layer: duplicate matrix source binding.");
      }
      if (
        metadata.kind === "flow-spillover" &&
        (binding.matrixSourceIndex === null || !binding.included)
      ) {
        throw new Error(
          "Invalid compensated layer: conventional-flow bindings must all be included source/receiver channels.",
        );
      }
      seenBindingIndices.add(binding.fcsColumnIndex);
      seenBindingPnns.add(pnn);
      seenReceiverIndices.add(binding.matrixReceiverIndex);
      previousReceiverIndex = binding.matrixReceiverIndex;
      if (binding.matrixSourceIndex !== null) {
        seenSourceIndices.add(binding.matrixSourceIndex);
      }
      const matchingSampleChannels = sampleChannelsByPnn.get(pnn) ?? [];
      const channel = matchingSampleChannels[0];
      if (matchingSampleChannels.length !== 1 || channel.columnIndex !== binding.fcsColumnIndex) {
        throw new Error(
          `Invalid compensated layer: exact $PnN/FCS binding '${pnn}' → ${binding.fcsColumnIndex} does not match this sample.`,
        );
      }
      if (binding.included) {
        if (includedBindings.has(pnn)) {
          throw new Error("Invalid compensated layer: duplicate included $PnN binding.");
        }
        includedBindings.set(pnn, binding);
      }
    }
    const includedBindingPnns = metadata.channelBindings
      .filter(({ included }) => included)
      .map(({ pnn }) => pnn);
    if (
      includedBindings.size !== includedPnns.length ||
      !sameStrings(includedPnns, includedBindingPnns) ||
      includedPnns.some((pnn) => !includedBindings.has(pnn))
    ) {
      throw new Error("Invalid compensated layer: included $PnNs and bindings do not match exactly.");
    }
    if (metadata.kind === "flow-spillover") {
      const count = metadata.channelBindings.length;
      const expectedIndices = Array.from({ length: count }, (_, index) => index);
      const receiverIndices = metadata.channelBindings.map(({ matrixReceiverIndex }) =>
        matrixReceiverIndex
      );
      const sourceIndices = metadata.channelBindings
        .map(({ matrixSourceIndex }) => matrixSourceIndex!)
        .sort((left, right) => left - right);
      if (
        !sameStrings(receiverIndices.map(String), expectedIndices.map(String)) ||
        !sameStrings(sourceIndices.map(String), expectedIndices.map(String))
      ) {
        throw new Error(
          "Invalid compensated layer: conventional-flow bindings must cover every matrix source and receiver exactly once.",
        );
      }
    }

    const columnsByFcsIndex = new Map<number, Float32Array>();
    const outputPnns = new Set<string>();
    for (const output of columns) {
      if (
        !output ||
        typeof output.pnn !== "string" ||
        !Number.isSafeInteger(output.fcsColumnIndex) ||
        !(output.values instanceof Float32Array)
      ) {
        throw new Error("Invalid compensated layer: malformed output column.");
      }
      const pnn = normalizePnn(output.pnn);
      const binding = includedBindings.get(pnn);
      if (!binding || binding.fcsColumnIndex !== output.fcsColumnIndex) {
        throw new Error(
          `Invalid compensated layer: output '${pnn}' → ${output.fcsColumnIndex} is not an exact included binding.`,
        );
      }
      if (columnsByFcsIndex.has(output.fcsColumnIndex) || outputPnns.has(pnn)) {
        throw new Error("Invalid compensated layer: duplicate output column.");
      }
      if (output.values.length !== this.fcs.nEvents) {
        throw new Error(
          `Invalid compensated layer: output '${pnn}' has ${output.values.length} events; expected ${this.fcs.nEvents}.`,
        );
      }
      if (!options.skipFiniteValidation) {
        for (let event = 0; event < output.values.length; event++) {
          if (!Number.isFinite(output.values[event])) {
            throw new Error(
              `Invalid compensated layer: output '${pnn}' contains a non-finite value at event ${event + 1}.`,
            );
          }
        }
      }
      columnsByFcsIndex.set(output.fcsColumnIndex, output.values);
      outputPnns.add(pnn);
    }
    if (
      columnsByFcsIndex.size !== includedBindings.size ||
      includedPnns.some((pnn) => !outputPnns.has(pnn))
    ) {
      throw new Error("Invalid compensated layer: every included binding needs one complete output column.");
    }
    return Object.freeze({ metadata, columnsByFcsIndex });
  }

  private captureAssayPreparationContext(): AssayPreparationContext {
    return Object.freeze({
      sample: this,
      fcs: this.fcs,
      eventCount: this.fcs.nEvents,
      dataRevision: this._dataRevision,
      layerRevision: this._layerRevision,
      activeLayer: this._activeLayer,
      compensatedLayer: this.compensatedLayer,
      instrumentMode: this._instrumentMode,
      instrument: this.instrument,
      cytofCofactor: this.cytofCofactor,
      displayTransformContextKey: this.displayTransformContextKey,
    });
  }

  private assayPreparationContextMatches(context: AssayPreparationContext): boolean {
    return context.sample === this &&
      context.fcs === this.fcs &&
      context.eventCount === this.fcs.nEvents &&
      context.dataRevision === this._dataRevision &&
      context.layerRevision === this._layerRevision &&
      context.activeLayer === this._activeLayer &&
      context.compensatedLayer === this.compensatedLayer &&
      context.instrumentMode === this._instrumentMode &&
      context.instrument === this.instrument &&
      context.cytofCofactor === this.cytofCofactor &&
      context.displayTransformContextKey === this.displayTransformContextKey;
  }

  private registerPreparedCompensatedLayer(
    compensatedLayer: RuntimeCompensatedLayer,
    activeLayer: AssayLayer,
    context: AssayPreparationContext = this.captureAssayPreparationContext(),
  ): PreparedCompensatedLayer {
    const prepared = Object.freeze({
      [PREPARED_COMPENSATED_LAYER]: true as const,
    });
    preparedCompensatedLayers.set(prepared, Object.freeze({
      sample: this,
      context,
      compensatedLayer,
      activeLayer,
    }));
    return prepared;
  }

  private commitAssayLayerChange(
    compensatedLayer: RuntimeCompensatedLayer | null,
    activeLayer: AssayLayer,
  ): void {
    const change = this.describeAssayLayerChange(compensatedLayer, activeLayer);
    this.applyAssayLayerChange(change);
    this.notifyRevisions(change.activeDataChanged, change.layerChanged);
  }

  private describeAssayLayerChange(
    compensatedLayer: RuntimeCompensatedLayer | null,
    activeLayer: AssayLayer,
  ): AssayLayerChange {
    if (activeLayer === "compensated" && !compensatedLayer) {
      throw new Error("Cannot activate Compensated: no complete layer is installed.");
    }
    const installedLayerChanged = compensatedLayer !== this.compensatedLayer;
    const activeLayerChanged = activeLayer !== this._activeLayer;
    const activeDataChanged = activeLayerChanged ||
      (activeLayer === "compensated" && installedLayerChanged);
    return Object.freeze({
      sample: this,
      compensatedLayer,
      activeLayer,
      activeDataChanged,
      layerChanged: installedLayerChanged || activeLayerChanged,
    });
  }

  private applyAssayLayerChange(change: AssayLayerChange): void {
    if (!change.layerChanged) return;
    this.layerSuspendedByInstrument = null;
    this.compensatedLayer = change.compensatedLayer;
    this._activeLayer = change.activeLayer;
    if (change.activeDataChanged) this.invalidateAll();
    if (change.activeDataChanged) this._dataRevision++;
    this._layerRevision++;
    this._compensationRevision++;
  }

  private publishRevisions(dataChanged: boolean, layerChanged: boolean): void {
    if (!dataChanged && !layerChanged) return;
    // Increment both identities before notifying either observer set so every callback sees
    // one fully committed, internally consistent Sample state.
    if (dataChanged) this._dataRevision++;
    if (layerChanged) {
      this._layerRevision++;
      this._compensationRevision++;
    }

    this.notifyRevisions(dataChanged, layerChanged);
  }

  private notifyRevisions(dataChanged: boolean, layerChanged: boolean): void {
    const notify = (listeners: ReadonlySet<() => void>) => {
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // A UI observer cannot roll back an already committed scientific state change.
        }
      }
    };
    if (dataChanged) notify(this.dataRevisionListeners);
    if (layerChanged) notify(this.layerRevisionListeners);
  }

  private unavailableCompensatedLayerError(status: CompensatedLayerStatus): Error {
    if (status.state === "missing") {
      return new Error("Compensated assay layer is unavailable: no complete result is installed.");
    }
    if (status.state === "stale") {
      return new Error(
        `Compensated assay layer is stale: ${status.reasons.join(", ")}.`,
      );
    }
    return new Error("Compensated assay layer is unavailable.");
  }

  private compensatedLayerStatusKey(): string {
    const status = this.compensatedLayerStatus();
    return status.state === "stale"
      ? `stale:${status.reasons.join("|")}`
      : status.state;
  }

  private resolvedChannel(idx: number): ResolvedChannel {
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= this.channels.length) {
      throw new RangeError(`Resolved channel index ${idx} is out of range.`);
    }
    return this.channels[idx];
  }

  /** Active linear column for a resolved-channel index. */
  private activeLinearColumn(idx: number): NumericColumn {
    this.assertLive();
    if (this._activeLayer === "compensated") return this.compensatedColumnData(idx);
    return this.originalColumnData(idx);
  }

  /** Borrowed read-only view of the current linear column. Internal callers must not mutate it. */
  rawColumnData(idx: number): NumericColumn {
    return this.activeLinearColumn(idx);
  }
  /** Borrowed read-only view of stored FCS measurements. Internal callers must not mutate it. */
  originalColumnData(idx: number): NumericColumn {
    const channel = this.resolvedChannel(idx);
    return this.fcs.columns[channel.columnIndex];
  }
  /**
   * Borrowed read-only view of the installed compensated-count assay. Unmatched/excluded
   * channels pass through Original only after a complete matching layer is ready.
   */
  compensatedColumnData(
    idx: number,
    expected?: PersistedCompensatedLayerBinding,
  ): NumericColumn {
    this.assertLive();
    const channel = this.resolvedChannel(idx);
    const status = this.compensatedLayerStatus(expected);
    if (status.state !== "ready") throw this.unavailableCompensatedLayerError(status);
    return this.compensatedLayer!.columnsByFcsIndex.get(channel.columnIndex) ??
      this.fcs.columns[channel.columnIndex];
  }

  // ── Derived channels ─────────────────────────────────────────────────────────
  /**
   * Add a per-event column GateLab computed (the objects counted in each cell image, the
   * single-cell class, the mask area) as a channel like any other: plotted, gated, counted and
   * exported, and saved with the workspace by value (engine/derivedChannels.ts). The file's own
   * channels keep their indices and keys; the new one goes on the end. Adding a name that is
   * already a derived channel replaces its values; a name the file itself has is refused.
   * Returns the channel's index.
   */
  addDerivedChannel(spec: DerivedChannelSpec): number {
    if (spec.values.length !== this.fcs.nEvents) {
      throw new Error(`derived channel "${spec.name}" holds ${spec.values.length} values for a file of ${this.fcs.nEvents} events.`);
    }
    const existing = this.byName.get(spec.name);
    if (existing !== undefined) {
      const channel = this.channels[existing];
      const own = this.fcs.channels[channel.columnIndex];
      if (!own?.derived) throw new Error(`"${spec.name}" is a channel of the file, not one GateLab computed.`);
      this.fcs.columns[channel.columnIndex] = spec.values;
      own.range = spec.range;
      own.feature = spec.feature;
      channel.range = spec.range;
      this.invalidateAll();
      this.publishRevisions(true, false);
      return existing;
    }
    const index = this.fcs.channels.length;
    this.fcs.channels.push({ index, name: spec.name, marker: null, bits: 32, range: spec.range, feature: spec.feature, derived: true });
    this.fcs.columns.push(spec.values);
    // Resolution is deterministic in the channel list, so the file's keys and indices stay put.
    const resolved = resolveChannels(this.fcs);
    // The labels given on the Panel tab are not the file's and are carried across: resolved
    // anew, every one was lost, and a workspace reopened with a derived channel lost them all.
    const labels = new Map(this.channels.filter((c) => c.label !== undefined).map((c) => [c.key, c.label]));
    for (const c of resolved) if (labels.has(c.key)) c.label = labels.get(c.key);
    this.channels.length = 0;
    this.channels.push(...resolved);
    this.byName.clear();
    this.channels.forEach((c, i) => this.byName.set(c.key, i));
    const at = this.channels.findIndex((c) => c.columnIndex === index);
    if (at < 0) throw new Error(`derived channel "${spec.name}" was left out by the channel filter.`);
    this.invalidateAll();
    this.publishRevisions(true, false);
    return at;
  }

  /**
   * Remove the derived channels of these names; a name the file itself has, or one that is not
   * a channel, is left alone. Used when a file's cell images are replaced by another recording:
   * the counts made from the old one no longer describe the file. The file's own channels keep
   * their indices and keys; a derived channel after a removed one moves up, and the scale
   * settings kept for it move with it. A gate on a removed channel no longer holds this file's
   * events, as for any file without the channel. Returns how many channels were removed.
   */
  removeDerivedChannels(names: readonly string[]): number {
    const drop = new Set(names);
    const removed = new Set<number>();
    this.fcs.channels.forEach((own, column) => { if (own.derived && drop.has(own.name)) removed.add(column); });
    if (removed.size === 0) return 0;
    const keyOf = this.channels.map((c) => c.key);
    const labels = new Map(this.channels.filter((c) => c.label !== undefined).map((c) => [c.key, c.label]));
    const channels = this.fcs.channels.filter((_, column) => !removed.has(column));
    const columns = this.fcs.columns.filter((_, column) => !removed.has(column));
    channels.forEach((own, column) => { own.index = column; });
    this.fcs.channels.length = 0;
    this.fcs.channels.push(...channels);
    this.fcs.columns.length = 0;
    this.fcs.columns.push(...columns);
    const resolved = resolveChannels(this.fcs);
    for (const c of resolved) if (labels.has(c.key)) c.label = labels.get(c.key);
    this.channels.length = 0;
    this.channels.push(...resolved);
    this.byName.clear();
    this.channels.forEach((c, i) => this.byName.set(c.key, i));
    // Settings kept by channel index follow their channel's key to its new index.
    const moved = (oldIdx: number): number | undefined => {
      const key = keyOf[oldIdx];
      return key === undefined ? undefined : this.byName.get(key);
    };
    const remapMap = <V>(map: Map<number, V>) => {
      const entries = [...map];
      map.clear();
      for (const [idx, value] of entries) { const at = moved(idx); if (at !== undefined) map.set(at, value); }
    };
    const remapSet = (set: Set<number>) => {
      const entries = [...set];
      set.clear();
      for (const idx of entries) { const at = moved(idx); if (at !== undefined) set.add(at); }
    };
    remapMap(this.scatterCofactorOverride);
    remapMap(this.wOverride);
    remapMap(this.fluorBiexOverride);
    remapSet(this.scatterArcsinh);
    remapSet(this.fluorArcsinh);
    this.invalidateAll();
    this.publishRevisions(true, false);
    return removed.size;
  }

  /** True for a channel GateLab computed (addDerivedChannel), which a pooled plot's panel leaves out. */
  isDerivedChannel(idx: number): boolean {
    const channel = this.channels[idx];
    return !!channel && this.fcs.channels[channel.columnIndex]?.derived === true;
  }

  /** The derived channels, in channel order, as specs a workspace can record. */
  derivedChannels(): DerivedChannelSpec[] {
    const out: DerivedChannelSpec[] = [];
    this.channels.forEach((channel) => {
      const own = this.fcs.channels[channel.columnIndex];
      if (!own?.derived) return;
      out.push({ name: own.name, feature: own.feature ?? "", range: own.range, values: this.fcs.columns[channel.columnIndex] });
    });
    return out;
  }

  /** Auto-estimated {T, W} per channel (single sort), cached. */
  private readonly logicleParamsCache = new Map<number, { t: number; w: number; m: number }>();
  /** This file's own auto biex width basis per channel (estimateBiexWidthBasis), cached. */
  private readonly biexWidthCache = new Map<number, number>();
  /** User-set logicle W per channel (overrides the auto estimate). */
  private readonly wOverride = new Map<number, number>();
  /** Workspace-wide owner of display scales; absent in single-sample and unit-test use. */
  private channelScales?: ChannelScales;
  private scaleRosterVersion = -1;

  /** Roster changes can change shared W and T even on a file whose columns are already cached. */
  private syncScaleRoster(): void {
    const version = this.channelScales?.rosterVersion ?? -1;
    if (version === this.scaleRosterVersion) return;
    this.scaleRosterVersion = version;
    this.transformCache.clear();
    this.forgetDisplayColumns();
    this.rangeCache.clear();
  }

  /**
   * Join a workspace's shared display scales. Registering also contributes this file's own auto
   * estimate to the shared one, so the roster generation moves and dependent caches re-key.
   */
  attachChannelScales(scales: ChannelScales): () => void {
    this.channelScales = scales;
    // What this sample chose for its axes before it joined the workspace -- a hosted object's
    // arcsinh at its cofactor, or its biexponential, applied at open from the object's
    // transforms -- goes into the shared scales where they hold no choice for the channel yet,
    // because once attached the shared choice is the one every read returns. A saved
    // workspace restores its own scales after this, and wins; a sample attached later does
    // not overwrite a choice the workspace already holds.
    const context = this.workspaceScaleContextKey;
    this.channels.forEach((channel, idx) => {
      const key = channel.key;
      if (!key) return;
      if (this.fluorArcsinh.has(idx) && !scales.isFluorArcsinh(context, key)) scales.setFluorArcsinh(context, key, true);
      const biex = this.fluorBiexOverride.get(idx);
      if (biex && scales.fluorBiexParams(context, key) === undefined) scales.setFluorBiex(context, key, biex);
      const cofactor = this.scatterCofactorOverride.get(idx);
      if (cofactor !== undefined && scales.scatterCofactor(context, key) === undefined) scales.setScatterCofactor(context, key, cofactor);
    });
    // A newly added sample can be rendered once before React's attachment effect runs. Any
    // transforms, display columns or ranges warmed in that render used the sample's fallback
    // scales, so discard them before the shared settings become authoritative.
    for (let idx = 0; idx < this.channels.length; idx++) this.invalidateChannel(idx);
    scales.register(this);
    return () => {
      scales.unregister(this);
      if (this.channelScales === scales) this.channelScales = undefined;
    };
  }

  private logicleParams(idx: number): { t: number; w: number; m: number } {
    let p = this.logicleParamsCache.get(idx);
    if (!p) {
      // The file's own display first: a FACSDiscover S8 records Chorus's biexponential for every
      // parameter as $PnR (T), PnM (M) and PnMS (R), the logicle with W = (M − log10(T / R)) / 2,
      // which reproduces Chorus's own population counts (chorusExperiment.ts). Shown as recorded,
      // the axis is the one the sorter showed; the estimate below is for files that record none.
      const recorded = this.recordedLogicle(idx);
      p = recorded ?? { ...estimateLogicleParams(this.activeLinearColumn(idx)), m: 4.5 };
      this.logicleParamsCache.set(idx, p);
    }
    return p;
  }

  /** The logicle an S8 file records for a channel ($PnR, PnM, PnMS), or null. */
  private recordedLogicle(idx: number): { t: number; w: number; m: number } | null {
    const ch = this.channels[idx];
    if (!ch) return null;
    // The FCS parameter number of this channel: its column, or the one whose $PnN is its name.
    const kw = this.fcs.keywords;
    let n = ch.columnIndex + 1;
    if (kw[`$P${n}N`] !== ch.pnn) {
      const count = Number(kw["$PAR"]) || 0;
      n = 0;
      for (let i = 1; i <= count; i++) if (kw[`$P${i}N`] === ch.pnn) { n = i; break; }
      if (!n) return null;
    }
    const t = Number(kw[`$P${n}R`]);
    const m = Number(kw[`P${n}M`]);
    const r = Number(kw[`P${n}MS`]);
    if (!(t > 0) || !(m > 0) || !(r > 0)) return null;
    const w = Math.max(0, Math.min((m - Math.log10(t / r)) / 2, m / 2 - 1e-6));
    return { t, w, m };
  }

  /** The logicle's M (decades) for a channel: the file's own where it records one, else 4.5. */
  logicleM(idx: number): number {
    return this.logicleParams(idx).m;
  }

  /** Lazily build + cache the raw→display transform for one channel. */
  private transform(idx: number): ChannelTransform {
    this.syncScaleRoster();
    const hit = this.transformCache.get(idx);
    if (hit) return hit;
    const { key: name, pnn } = this.channels[idx];
    let t: ChannelTransform;
    if (this.instrument === "cytof") {
      // Decided by $PnN: the key is $PnS where it differs (channels.ts), so a Time channel
      // labelled "acq_time" was given arcsinh (T-D2).
      t = isCytofRawChannel(pnn || name) ? IDENTITY : asinhTransform(this.cytofCofactor);
    } else if (isQcChannel(name) || isQcChannel(pnn)) {
      t = IDENTITY;
      // Classify on $PnN as well as the display key, as the spillover resolution above
      // already does. On instruments whose $PnS is prose ("Forward Scatter (FSC-HLin)"
      // on a Guava Muse) the key is the prose and only $PnN ("FSC-HLin") is recognisable
      // as scatter, so keying on the label alone silently gave scatter a logicle.
    } else if (isScatterChannel(name) || isScatterChannel(pnn)) {
      // Linear scatter reuses the identity transform rather than introducing a new kind:
      // raw == display for that channel, which axis ticks and gate rendering already handle.
      t = this.scatterIsLinear(idx) ? IDENTITY : asinhTransform(this.currentScatterCofactor(idx));
    } else if (this.isImagingFeatureAxis(idx)) {
      // Linear unless asked for arcsinh: a shape feature is bounded and mostly zero, and a
      // logicle collapsed it. FACSChorus shows these Linear too.
      t = this.fluorIsArcsinh(idx) ? asinhTransform(this.currentScatterCofactor(idx)) : IDENTITY;
    } else if (this.fluorBiexParams(idx)) {
      // FlowJo's biexponential at the parameters the object or file declares for the channel
      // (biex.ts): the axis FlowJo, ggcyto and a GatingSet show. Chosen per channel; moves no
      // gate, as every flow display choice.
      const b = biexTransform(this.fluorBiexParams(idx)!);
      t = { kind: "asinh", forward: (v) => b.forward(v), inverse: (v) => b.inverse(v) };
    } else if (this.fluorIsArcsinh(idx)) {
      // Arcsinh cofactor 150 for a fluorescence channel, chosen per channel. It is the same
      // transform the unhealthy-logicle path below falls back to, and the same one GateLabR uses
      // (fcs_import.R:862) -- offered here as a deliberate choice rather than only as a rescue.
      // Flow gates live in raw space, so this moves no event in or out of a gate.
      t = asinhTransform(this.currentFluorCofactor(idx));
    } else {
      const tv = this.logicleT(idx);
      const w = this.currentLogicleW(idx);
      const lg = new Logicle(tv, w, this.logicleM(idx), 0);
      // GateLabR (fcs_import.R:862) falls back to asinh(x/150) when the logicle can't be built /
      // doesn't converge (Logicle.scale returns -1). Health-check at representative values; an
      // unhealthy channel uses asinh outright, a healthy one still guards rare per-value failures
      // so no -1/NaN display coord ever reaches the plot / ticks / stats.
      //
      // The PER-VALUE rescue inside a healthy logicle is pinned at 150, because
      // transformFromSpec() rebuilds this transform from a {kind:"logicle"} spec that carries no
      // cofactor and rescues at 150. Using the adjustable fluor cofactor here made the live
      // transform and its own serialised spec disagree on exactly the values where the logicle
      // fails — the one drift the mirror rule exists to prevent. The UNHEALTHY branch tracks the
      // cofactor deliberately: that channel reports {kind:"asinh", cofactor} as its spec, so the
      // pair stays consistent there too.
      const perValueRescue = asinhTransform(150);
      const healthy = [0, tv * 0.5, tv].every((v) => {
        const s = lg.scale(v);
        return Number.isFinite(s);
      });
      t = healthy
        ? {
            kind: "logicle",
            forward: (v) => { const s = lg.scale(v); return !Number.isFinite(s) ? perValueRescue.forward(v) : s; },
            inverse: (v) => lg.inverse(v),
          }
        : asinhTransform(this.currentFluorCofactor(idx));
    }
    this.transformCache.set(idx, t);
    return t;
  }

  /** True when the channel is displayed with a logicle transform (flow signal). */
  isLogicleChannel(idx: number): boolean {
    return this.transform(idx).kind === "logicle";
  }
  /** Auto-estimated logicle W (the slider's reset target). */
  autoLogicleW(idx: number): number {
    return this.logicleParams(idx).w;
  }
  /** Logicle T (top-of-scale) for a channel — used when exporting a logicle transform. */
  logicleT(idx: number): number {
    return this.channelScales?.logicleT(this.workspaceScaleContextKey, this.channels[idx].key)
      ?? this.ownAutoLogicleT(idx);
  }

  ownAutoLogicleT(idx: number): number {
    return this.logicleParams(idx).t;
  }
  /** CyTOF arcsinh cofactor (for exporting the fasinh transform). */
  get arcsinhCofactor(): number {
    return this.cytofCofactor;
  }
  /** Restore the global CyTOF arcsinh cofactor carried by a workspace/Gating-ML file. */
  setCytofCofactor(cofactor: number): void {
    if (!Number.isFinite(cofactor) || cofactor <= 0 || cofactor === this.cytofCofactor) return;
    // An assay drawn as stored is in its own arcsinh: the cofactor is the assay's, and a Gating-ML
    // file or a saved setting at another cofactor would draw other values than the stored ones.
    if (this.hostedAssay?.space === "display") return;
    // So is a display export opened again (storedDisplayCofactor).
    if (this.storedDisplayCofactor !== null) return;
    const previousActiveLayer = this._activeLayer;
    const previousLayerStatus = this.compensatedLayerStatusKey();
    this.cytofCofactor = cofactor;
    this.layerSuspendedByInstrument = null;
    if (
      this._activeLayer === "compensated" &&
      this.compensatedLayerStatus().state !== "ready"
    ) {
      this._activeLayer = "original";
    }
    const activeDataChanged = this.instrument === "cytof" ||
      previousActiveLayer !== this._activeLayer;
    const layerStateChanged = previousActiveLayer !== this._activeLayer ||
      this.compensatedLayerStatusKey() !== previousLayerStatus;
    if (activeDataChanged) this.invalidateAll();
    this.publishRevisions(activeDataChanged, layerStateChanged);
  }
  /**
   * Flow-scatter channels switched to an arcsinh display, by column index: scatter is linear
   * unless switched (since 2026-10-06; before, arcsinh unless switched). Only the fallback for
   * a Sample with no ChannelScales owner, which otherwise holds the choice.
   */
  private readonly scatterArcsinh = new Set<number>();
  /** Fallback for a Sample with no ChannelScales owner; mirrors scatterArcsinh. */
  private readonly fluorArcsinh = new Set<number>();
  /** Per-sample fallback for the biexponential choice, when no registry owns the scales. */
  private readonly fluorBiexOverride = new Map<number, BiexParams>();
  /** The host object's biexponential per channel key (SampleOpts.channelTransforms). */
  private readonly recordedBiexByKey = new Map<string, BiexParams>();

  /**
   * True for a flow scatter axis — the only channels the scatter scale control applies to.
   * CyTOF is excluded deliberately: arcsinh cofactor 5 is the field convention there and
   * is not offered as a choice.
   */
  isScatterAxis(idx: number): boolean {
    if (this.instrument !== "flow") return false;
    const channel = this.channels[idx];
    if (!channel) return false;
    return isScatterChannel(channel.key) || isScatterChannel(channel.pnn);
  }

  /**
   * True for a flow FLUORESCENCE channel -- not scatter, not QC/Time, not CyTOF.
   *
   * Classification, not current appearance: it stays true whether the channel is showing its
   * logicle or an arcsinh, which is what lets the scale control and the W override survive a
   * switch. Classified on $PnN as well as the display key, as transform() does, because on some
   * instruments the key is prose and only $PnN is recognisable.
   */
  isFluorChannel(idx: number): boolean {
    if (this.instrument !== "flow") return false;
    const channel = this.channels[idx];
    if (!channel) return false;
    if (isQcChannel(channel.key) || isQcChannel(channel.pnn)) return false;
    if (this.isImagingFeatureAxis(idx)) return false;
    return !isScatterChannel(channel.key) && !isScatterChannel(channel.pnn);
  }

  /** $PnFEATURE of the channel's parameter, where the file carries it. */
  private featureOf(idx: number): string | undefined {
    const channel = this.channels[idx];
    return channel ? this.fcs.channels[channel.columnIndex]?.feature : undefined;
  }

  /**
   * True for an imaging GEOMETRY feature of a flow file: a shape or position the instrument
   * derived from the cell's image (Size, Eccentricity, the moments, Centre of Mass, Delta CoM,
   * Correlation). Linear by default, arcsinh on request, as scatter is, on the same control and
   * the same cofactor store. The two intensity features (Max and Total
   * Intensity) are fluorescence channels. See isImagingGeometryChannel().
   */
  isImagingFeatureAxis(idx: number): boolean {
    if (this.instrument !== "flow") return false;
    const channel = this.channels[idx];
    if (!channel) return false;
    const feature = this.featureOf(idx);
    return isImagingGeometryChannel(channel.key, feature) || isImagingGeometryChannel(channel.pnn, feature);
  }

  /**
   * True for ANY per-event feature the S8 derived from an image, the two intensity features
   * included. Broader than isImagingFeatureAxis: Max and Total Intensity scale like fluorescence
   * but are not detectors, so a spillover matrix has no row for them.
   */
  isImagingFeatureChannel(idx: number): boolean {
    if (this.instrument !== "flow") return false;
    const channel = this.channels[idx];
    if (!channel) return false;
    const feature = this.featureOf(idx);
    return isImagingFeature(channel.key, feature) || isImagingFeature(channel.pnn, feature);
  }

  /** Display scale for an imaging geometry feature. */
  featureScale(idx: number): "linear" | "arcsinh" {
    return this.isImagingFeatureAxis(idx) && this.fluorIsArcsinh(idx) ? "arcsinh" : "linear";
  }

  /**
   * Switch an imaging geometry feature between linear and arcsinh (the scatter cofactor, 150
   * by default). Gates live in raw space for flow, so this never moves a gate. The choice is
   * kept in the arcsinh store fluorescence uses, so it persists as a fluorArcsinh key.
   */
  setFeatureScale(idx: number, scale: "linear" | "arcsinh"): void {
    if (!this.isImagingFeatureAxis(idx)) return;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.setFluorArcsinh(this.workspaceScaleContextKey, key, scale === "arcsinh");
      return;
    }
    if (scale === "arcsinh") this.fluorArcsinh.add(idx);
    else this.fluorArcsinh.delete(idx);
    this.invalidateChannel(idx);
  }

  /** Display scale for a flow fluorescence channel. */
  fluorScale(idx: number): FluorScale {
    if (this.fluorBiexParams(idx)) return "biex";
    return this.fluorIsArcsinh(idx) ? "arcsinh" : "logicle";
  }

  /**
   * Switch a flow fluorescence channel between its logicle, arcsinh (cofactor 150) and FlowJo's
   * biexponential, at the parameters the channel records (recordedBiex) or, where the object or
   * file declared none, at the default for its $PnR (defaultBiex).
   *
   * Gates are stored in raw space for flow, so this never moves a gate -- only what the axis
   * looks like. Any logicle W the user set is kept, so switching back restores their axis.
   */
  setFluorScale(idx: number, scale: FluorScale): void {
    if (!this.isFluorChannel(idx)) return;
    const key = this.channels[idx]?.key;
    const biex = scale === "biex" ? this.recordedBiex(idx) ?? this.defaultBiex(idx) : null;
    if (scale === "biex" && !biex) return;
    if (this.channelScales && key) {
      this.channelScales.setFluorBiex(this.workspaceScaleContextKey, key, biex);
      this.channelScales.setFluorArcsinh(this.workspaceScaleContextKey, key, scale === "arcsinh");
      return;
    }
    if (biex) this.fluorBiexOverride.set(idx, biex);
    else this.fluorBiexOverride.delete(idx);
    if (scale === "arcsinh") this.fluorArcsinh.add(idx);
    else this.fluorArcsinh.delete(idx);
    this.invalidateChannel(idx);
  }

  /**
   * Show a channel already on a biexponential at other parameters. Display only: gates are held
   * in raw values, or in their own stored transform for an imported FlowJo gate, so no gate moves
   * and no count changes. Workspace-wide where the scales are shared, as every scale choice.
   * Refused (false) for a channel not on biex, and for parameters whose calibration table cannot
   * be built (generateBiexLut throws), which would otherwise fail at the next draw.
   */
  setFluorBiexParams(idx: number, params: BiexParams): boolean {
    if (!this.isFluorChannel(idx) || !this.fluorBiexParams(idx)) return false;
    try {
      biexTransform(params);
    } catch {
      return false;
    }
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.setFluorBiex(this.workspaceScaleContextKey, key, params);
      return true;
    }
    this.fluorBiexOverride.set(idx, { ...params });
    this.invalidateChannel(idx);
    return true;
  }

  /**
   * Return a biexponential channel to the parameters the object, file or import recorded, or to
   * the default for its $PnR where none were recorded.
   */
  resetFluorBiex(idx: number): void {
    const target = this.recordedBiex(idx) ?? this.defaultBiex(idx);
    if (target) this.setFluorBiexParams(idx, target);
  }

  /** The biexponential the object or file declares for a channel, which the axis can be switched to. */
  recordedBiex(idx: number): BiexParams | null {
    const key = this.channels[idx]?.key;
    const params = key ? this.recordedBiexByKey.get(key) : undefined;
    return params ? { ...params } : null;
  }

  /**
   * The biexponential a fluorescence channel takes when switched to biex with nothing recorded,
   * and Reset's target: the top and decades for its $PnR (defaultBiexParams), with the
   * width basis estimated from the channel's negative spread (estimateBiexWidthBasis), shared
   * across the workspace as the logicle W is. Null for any other channel, and where $PnR gives no
   * table that can be built.
   */
  defaultBiex(idx: number): BiexParams | null {
    if (!this.isFluorChannel(idx)) return null;
    const base = defaultBiexParams(this.channels[idx]?.range ?? NaN);
    if (!base) return null;
    try {
      biexTransform(base);
    } catch {
      return null;
    }
    const key = this.channels[idx].key;
    const width = (this.channelScales && this.channelScales.autoBiexWidth(this.workspaceScaleContextKey, key)) ?? this.ownAutoBiexWidth(idx);
    const params = { ...base, widthBasis: Number.isFinite(width) ? width : base.widthBasis };
    try {
      biexTransform(params);
      return params;
    } catch {
      return base;
    }
  }

  /**
   * Whether the channel can be shown on biex: recorded parameters, or a default its $PnR can
   * build. Cheap, for the scale menu; the width estimate waits until biex is chosen.
   */
  biexOffered(idx: number): boolean {
    if (this.recordedBiex(idx)) return true;
    const base = this.isFluorChannel(idx) ? defaultBiexParams(this.channels[idx]?.range ?? NaN) : null;
    if (!base) return false;
    try {
      biexTransform(base);
      return true;
    } catch {
      return false;
    }
  }

  /** This file's own auto width basis for a channel, ignoring the shared owner; NaN off fluorescence. */
  ownAutoBiexWidth(idx: number): number {
    let width = this.biexWidthCache.get(idx);
    if (width === undefined) {
      const base = this.isFluorChannel(idx) ? defaultBiexParams(this.channels[idx]?.range ?? NaN) : null;
      if (!base) return NaN;
      try {
        width = estimateBiexWidthBasis(this.activeLinearColumn(idx), base);
      } catch {
        width = base.widthBasis;
      }
      this.biexWidthCache.set(idx, width);
    }
    return width;
  }

  /** The biexponential a fluorescence channel is shown on, or null when it is on its logicle or arcsinh. */
  fluorBiexParams(idx: number): BiexParams | null {
    if (this.instrument !== "flow") return null;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) return this.channelScales.fluorBiexParams(this.workspaceScaleContextKey, key) ?? null;
    return this.fluorBiexOverride.get(idx) ?? null;
  }

  /** Channels shown on a biexponential, with their parameters, for workspace save. */
  fluorBiexEntries(): Record<string, BiexParams> {
    const out: Record<string, BiexParams> = {};
    this.channels.forEach((channel, idx) => {
      const params = this.fluorBiexParams(idx);
      if (params) out[channel.key] = params;
    });
    return out;
  }

  /**
   * The recorded parameters of the channels shown at other ones, for workspace save, so that a
   * reset after reopening returns to what the object, file or import recorded. Empty while every
   * biex channel is shown as recorded, which keeps such a workspace as it was written before. A
   * channel with nothing recorded is measured against its default, which it then reopens with
   * as the parameters Reset returns to.
   */
  fluorBiexRecordedEntries(): Record<string, BiexParams> {
    const out: Record<string, BiexParams> = {};
    this.channels.forEach((channel, idx) => {
      const shown = this.fluorBiexParams(idx);
      if (!shown) return;
      const recorded = this.recordedBiex(idx) ?? this.defaultBiex(idx);
      if (recorded && biexIdentity(shown) !== biexIdentity(recorded)) out[channel.key] = recorded;
    });
    return out;
  }

  /**
   * Restore biexponential channels from a saved workspace; the parameters saved are the ones
   * shown. `recorded` holds, for a channel shown at adjusted parameters, the ones it was recorded
   * at (fluorBiexRecordedEntries); any other channel's recorded axis is the one shown.
   */
  applyFluorBiex(entries: Readonly<Record<string, BiexParams>>, recorded: Readonly<Record<string, BiexParams>> = {}): void {
    for (const [key, params] of Object.entries(entries)) {
      const idx = this.byName.get(key);
      if (idx === undefined || !this.isFluorChannel(idx)) continue;
      // The saved parameters become the channel's recorded axis, so the Scales tab offers them.
      this.recordedBiexByKey.set(key, { ...(recorded[key] ?? params) });
      if (this.channelScales) {
        this.channelScales.setFluorBiex(this.workspaceScaleContextKey, key, params);
        this.channelScales.setFluorArcsinh(this.workspaceScaleContextKey, key, false);
        continue;
      }
      this.fluorBiexOverride.set(idx, { ...params });
      this.fluorArcsinh.delete(idx);
      this.invalidateChannel(idx);
    }
  }

  /** Channel keys displayed with arcsinh instead of logicle, for workspace save. */
  fluorArcsinhKeys(): string[] {
    return this.channels.filter((_, idx) => this.fluorIsArcsinh(idx)).map(channel => channel.key);
  }

  /** Restore arcsinh fluorescence channels from a saved workspace. */
  applyFluorArcsinhKeys(keys: readonly string[]): void {
    this.fluorArcsinh.clear();
    for (const key of keys) {
      const idx = this.byName.get(key);
      if (idx !== undefined && (this.isFluorChannel(idx) || this.isImagingFeatureAxis(idx))) {
        if (this.channelScales) {
          this.channelScales.setFluorArcsinh(this.workspaceScaleContextKey, key, true);
          continue;
        }
        this.fluorArcsinh.add(idx);
        this.invalidateChannel(idx);
      }
    }
  }

  /**
   * Arcsinh cofactor in force for a fluorescence channel (default 150).
   *
   * Shares the per-channel cofactor store with scatter: a channel is one or the other, never
   * both, so one map serves and a workspace written now still opens in an older build.
   */
  currentFluorCofactor(idx: number): number {
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      return this.channelScales.scatterCofactor(this.workspaceScaleContextKey, key) ?? FLUOR_ARCSINH_COFACTOR;
    }
    return this.scatterCofactorOverride.get(idx) ?? FLUOR_ARCSINH_COFACTOR;
  }

  /** Override one fluorescence arcsinh cofactor; invalidates its display caches. */
  setFluorCofactor(idx: number, cofactor: number): void {
    if (!this.isFluorChannel(idx) || !Number.isFinite(cofactor) || cofactor <= 0) return;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.setScatterCofactor(this.workspaceScaleContextKey, key, cofactor);
      return;
    }
    this.scatterCofactorOverride.set(idx, cofactor);
    this.invalidateChannel(idx);
  }

  /** Clear a fluorescence cofactor override, reverting to the 150 default. */
  resetFluorCofactor(idx: number): void {
    if (!this.isFluorChannel(idx)) return;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.resetScatterCofactor(this.workspaceScaleContextKey, key);
      return;
    }
    this.scatterCofactorOverride.delete(idx);
    this.invalidateChannel(idx);
  }

  /** True when this fluorescence channel is drawn on an arcsinh axis. */
  private fluorIsArcsinh(idx: number): boolean {
    if (this.instrument !== "flow") return false;
    const shared = this.channelScales;
    const key = this.channels[idx]?.key;
    if (shared && key) return shared.isFluorArcsinh(this.workspaceScaleContextKey, key);
    return this.fluorArcsinh.has(idx);
  }

  /** Display scale for a flow scatter channel; "arcsinh" for a channel that is no scatter axis, as before. */
  scatterScale(idx: number): "arcsinh" | "linear" {
    return this.isScatterAxis(idx) && this.scatterIsLinear(idx) ? "linear" : "arcsinh";
  }

  /**
   * Switch a flow scatter channel between arcsinh and linear display. Gates are stored in
   * raw space for flow, so this never moves a gate — only what the axis looks like.
   */
  setScatterScale(idx: number, scale: "arcsinh" | "linear"): void {
    if (!this.isScatterAxis(idx)) return;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.setScatterLinear(this.workspaceScaleContextKey, key, scale === "linear");
      return;
    }
    if (scale === "arcsinh") this.scatterArcsinh.add(idx);
    else this.scatterArcsinh.delete(idx);
    this.invalidateChannel(idx);
  }

  /** Scatter channel keys displayed linearly, for workspace save. */
  scatterLinearKeys(): string[] {
    return this.channels.filter((_, idx) => this.isScatterAxis(idx) && this.scatterIsLinear(idx)).map(channel => channel.key);
  }

  /**
   * Restore the scatter display from a saved workspace: the listed channels linear, every other
   * scatter channel arcsinh. Both are set, so a workspace saved when arcsinh was the default
   * (which lists no channel, or none) opens as it was saved.
   */
  applyScatterLinearKeys(keys: readonly string[]): void {
    const linear = new Set(keys);
    for (const [idx, channel] of this.channels.entries()) {
      if (!this.isScatterAxis(idx)) continue;
      const isLinear = linear.has(channel.key);
      if (this.channelScales) {
        this.channelScales.setScatterLinear(this.workspaceScaleContextKey, channel.key, isLinear);
        continue;
      }
      if (this.scatterArcsinh.has(idx) === !isLinear) continue;
      if (isLinear) this.scatterArcsinh.delete(idx);
      else this.scatterArcsinh.add(idx);
      this.invalidateChannel(idx);
    }
  }

  /** Clear a scatter cofactor override, reverting to the 150 default. */
  resetScatterCofactor(idx: number): void {
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.resetScatterCofactor(this.workspaceScaleContextKey, key);
      return;
    }
    this.scatterCofactorOverride.delete(idx);
    this.invalidateChannel(idx);
  }

  /** Current flow-scatter arcsinh cofactor (default 150). */
  currentScatterCofactor(idx: number): number {
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      return this.channelScales.scatterCofactor(this.workspaceScaleContextKey, key) ?? 150;
    }
    return this.scatterCofactorOverride.get(idx) ?? 150;
  }
  /** Override one flow-scatter cofactor; invalidates its display/gating caches. */
  setScatterCofactor(idx: number, cofactor: number): void {
    if (!Number.isFinite(cofactor) || cofactor <= 0) return;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.setScatterCofactor(this.workspaceScaleContextKey, key, cofactor);
      return;
    }
    this.scatterCofactorOverride.set(idx, cofactor);
    this.invalidateChannel(idx);
  }
  /** User-set flow-scatter cofactors, keyed by channel key (for workspace save). */
  scatterCofactorOverrides(): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.channelScales) {
      for (const [idx, cofactor] of this.scatterCofactorOverride) out[this.channels[idx].key] = cofactor;
    }
    if (this.channelScales) {
      // Shared settings are saved into every sample's record, so the on-disk format is
      // unchanged and a workspace written now still opens in an older build.
      const context = this.workspaceScaleContextKey;
      for (const channel of this.channels) {
        const shared = this.channelScales.scatterCofactor(context, channel.key);
        if (shared !== undefined) out[channel.key] = shared;
      }
    }
    return out;
  }
  /** Current logicle W (user override or auto). */
  currentLogicleW(idx: number): number {
    const shared = this.channelScales;
    const key = this.channels[idx]?.key;
    if (shared && key) {
      const context = this.workspaceScaleContextKey;
      const explicit = shared.logicleW(context, key);
      if (explicit !== undefined) return explicit;
      // The shared auto estimate, not this file's own: per-file estimates differ (0.500 vs
      // 1.143 on one real channel), which is what made a pooled cloud open already split.
      const auto = shared.autoLogicleW(context, key);
      if (auto !== undefined) return auto;
    }
    return this.wOverride.get(idx) ?? this.logicleParams(idx).w;
  }

  /** This file's own estimate, ignoring the shared owner. Used by it to derive the shared W. */
  ownAutoLogicleW(idx: number): number {
    return this.logicleParams(idx).w;
  }

  /** Invalidate one channel's display cache after a shared-scale change. */
  invalidateChannelForScales(idx: number): void {
    this.invalidateChannel(idx);
  }

  /** True when this channel is drawn on a linear scatter axis. */
  private scatterIsLinear(idx: number): boolean {
    const shared = this.channelScales;
    const key = this.channels[idx]?.key;
    if (shared && key) return shared.isScatterLinear(this.workspaceScaleContextKey, key);
    return !this.scatterArcsinh.has(idx);
  }
  /** Override the logicle W for a channel; invalidates its cached display column. */
  setLogicleW(idx: number, w: number): void {
    // Guarded like setScatterScale. Without it a workspace-wide write lands on files where the
    // same channel key resolves to scatter or QC, persisting an override that does nothing but
    // churn this sample's display-transform identity.
    // Guarded on the channel's CLASS, not on what it currently displays: a channel switched to
    // arcsinh is still a fluorescence channel with a logicle W, and it must keep the W the user
    // set so switching back restores the axis they left. Guarding on isLogicleChannel() would
    // also make restore order load-bearing -- a workspace that applied its arcsinh keys before
    // its W overrides would silently drop every W.
    if (!this.isFluorChannel(idx)) return;
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      this.channelScales.setLogicleW(this.workspaceScaleContextKey, key, w);
      return;
    }
    this.wOverride.set(idx, Math.max(0.1, Math.min(w, 2.0)));
    this.invalidateChannel(idx);
  }
  /** User-set logicle W overrides, keyed by channel key (for workspace save). */
  logicleWOverrides(): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.channelScales) {
      for (const [idx, w] of this.wOverride) out[this.channels[idx].key] = w;
    }
    if (this.channelScales) {
      for (const [key, w] of Object.entries(
        this.channelScales.logicleWEntries(this.workspaceScaleContextKey),
      )) {
        if (this.byName.has(key)) out[key] = w;
      }
    }
    return out;
  }
  /** Clear a W override, reverting to the auto estimate. */
  resetLogicleW(idx: number): void {
    const key = this.channels[idx]?.key;
    if (this.channelScales && key) {
      // Reverts to the SHARED estimate. Reverting to each file's own estimate is what made the
      // reset button deterministically re-split a pooled cloud.
      this.channelScales.resetLogicleW(this.workspaceScaleContextKey, key);
      return;
    }
    this.wOverride.delete(idx);
    this.invalidateChannel(idx);
  }
  private invalidateChannel(idx: number): void {
    this.transformCache.delete(idx);
    this.forgetDisplayColumn(idx);
    this.gatingCache.delete(idx);
    this.rangeCache.delete(idx);
  }

  index(channel: string): number | undefined {
    return this.byName.get(channel);
  }

  channelNames(): string[] {
    return this.channels.map((c) => c.key);
  }

  /** Display label for a resolved-channel index — the Panel-tab override, else the key. */
  channelLabel(idx: number): string {
    const channel = this.channels[idx];
    // A Panel-tab rename is an explicit instruction and always wins.
    if (channel.label) return channel.label;
    if (this.channelLabelMode === "channel-marker") {
      // $PnS is the marker, $PnN the detector it was measured on. Which of them the identity
      // key ended up as depends on the file, so the label is built from the PARTS rather than
      // decorating the key -- decorating would double up on a file whose key already carries
      // both, which is exactly what a spectral export produces.
      const marker = channel.marker?.trim();
      if (marker && marker !== channel.pnn) return `${marker} (${channel.pnn})`;
      return channel.pnn || channel.key;
    }
    return channel.key;
  }

  /**
   * How channels are named on axes, pickers and tables.
   *
   * A workspace can lose the fluorophore: a file whose $PnS is "CD19" resolves to the key
   * "CD19" and the detector never appears, even though $PnN still holds it and the Panel tab
   * shows it. This is a display choice, not an identity one -- gates, masks, compensation and
   * the workspace all key off `key`, so switching modes cannot move anything.
   */
  private channelLabelMode: ChannelLabelMode = "marker";

  setChannelLabelMode(mode: ChannelLabelMode): void {
    this.channelLabelMode = mode;
  }

  get labelMode(): ChannelLabelMode {
    return this.channelLabelMode;
  }

  /** Display label for a channel identity key (key unchanged if not found). */
  labelForKey(key: string): string {
    const i = this.byName.get(key);
    return i === undefined ? key : this.channelLabel(i);
  }

  /** Resolve a display label back to its identity key (identity for un-renamed channels). */
  keyForLabel(label: string): string {
    for (let i = 0; i < this.channels.length; i++) {
      if (this.channelLabel(i) === label) return this.channels[i].key;
    }
    return label; // already a key, or unknown
  }

  /** Set (or clear, when equal to the key / empty) a channel's Panel-tab display label. */
  setChannelLabel(idx: number, label: string): void {
    const key = this.channels[idx].key;
    const trimmed = label.trim();
    this.channels[idx].label = trimmed && trimmed !== key ? trimmed : undefined;
  }

  /**
   * True when a channel may be renamed. Scatter (FSC/SSC), QC/Time and the S8's imaging
   * features (Size, the moments, Eccentricity, the intensities, Centre of Mass, Delta CoM) are
   * locked: their names are what the instrument derived, not a marker anyone chose.
   */
  isRenamable(idx: number): boolean {
    const { key, pnn } = this.channels[idx];
    const feature = this.featureOf(idx);
    return !isQcChannel(key) && !isScatterChannel(key) && !isImagingFeature(key, feature) && !isImagingFeature(pnn, feature);
  }

  /** Non-default display labels, keyed by identity key (for workspace save). */
  labelOverrides(): Record<string, string> {
    const out: Record<string, string> = {};
    this.channels.forEach((c) => {
      if (c.label && c.label !== c.key) out[c.key] = c.label;
    });
    return out;
  }

  /** Restore display labels from a saved {key: label} map (workspace open). */
  applyLabelOverrides(map: Record<string, string>): void {
    for (const [key, label] of Object.entries(map ?? {})) {
      const i = this.byName.get(key);
      if (i !== undefined) this.setChannelLabel(i, label);
    }
  }

  transformKind(idx: number): ChannelTransform["kind"] {
    return this.transform(idx).kind;
  }

  /** Display-space column (what the plot shows). Cached, within DISPLAY_COLUMN_CACHE_BYTES. */
  displayColumn(idx: number): Float32Array {
    this.assertLive();
    this.syncScaleRoster();
    const hit = this.displayCache.get(idx);
    if (hit) {
      this.touchDisplayColumn(idx);
      return hit;
    }
    const out = this.computeDisplayColumn(idx);
    this.cacheDisplayColumn(idx, out);
    return out;
  }

  /**
   * The display-space column for a computation that reads it once (an axis range, a summary of
   * every channel): the cached one where it is cached, else computed by the same code and not
   * kept, so a whole panel's ranges do not fill the cache.
   */
  transientDisplayColumn(idx: number): Float32Array {
    this.assertLive();
    this.syncScaleRoster();
    const hit = this.displayCache.get(idx);
    if (hit) {
      this.touchDisplayColumn(idx);
      return hit;
    }
    return this.computeDisplayColumn(idx);
  }

  private computeDisplayColumn(idx: number): Float32Array {
    const raw = this.activeLinearColumn(idx);
    const t = this.transform(idx);
    const out = new Float32Array(raw.length);
    if (t.kind === "identity") out.set(raw);
    else for (let i = 0; i < raw.length; i++) out[i] = t.forward(raw[i]);
    return out;
  }

  /** Gating-space column (masks run on this). Flow → raw; CyTOF → display. */
  gatingColumn(idx: number): NumericColumn {
    this.assertLive();
    if (this.gatingSpace === "raw") return this.activeLinearColumn(idx);
    const hit = this.gatingCache.get(idx);
    if (hit) {
      if (this.displayCache.get(idx) === hit) this.touchDisplayColumn(idx);
      return hit;
    }
    const col = this.displayColumn(idx); // CyTOF gating == display
    this.gatingCache.set(idx, col);
    return col;
  }

  /** Convert one axis coordinate gating → display (for rendering gates). */
  gatingToDisplay(channel: string, v: number): number {
    const idx = this.byName.get(channel);
    if (idx === undefined) return v;
    return this.gatingSpace === "raw" ? this.transform(idx).forward(v) : v;
  }

  /** Convert one axis coordinate display → gating (for storing a drawn gate). */
  displayToGating(channel: string, v: number): number {
    const idx = this.byName.get(channel);
    if (idx === undefined) return v;
    return this.gatingSpace === "raw" ? this.transform(idx).inverse(v) : v;
  }

  /** Convert a compensated linear measurement into this app's display coordinates. */
  rawToDisplay(channel: string, v: number): number {
    const idx = this.byName.get(channel);
    return idx === undefined ? v : this.transform(idx).forward(v);
  }

  /** Convert this app's display coordinate into compensated linear measurement space. */
  displayToRaw(channel: string, v: number): number {
    const idx = this.byName.get(channel);
    return idx === undefined ? v : this.transform(idx).inverse(v);
  }

  /** AssayData over gating columns, for getGateMask / applyGatingStrategy. */
  gatingData(): AssayData {
    return {
      n: this.fcs.nEvents,
      column: (ch) => {
        const i = this.byName.get(ch);
        return i === undefined ? undefined : this.gatingColumn(i);
      },
    };
  }

  /**
   * Columns resolved per gate, for the whole gating strategy.
   *
   * This is what evaluation must use: a workspace can hold gates in different spaces, and each
   * has to be tested against its own columns. Handing one AssayData to every gate is what made a
   * display-space gate count zero events — its arcsinh vertices were compared with raw values.
   */
  gateAssayData(): GateAssayData {
    return {
      n: this.fcs.nEvents,
      forGate: (gate) => this.gatingDataFor(gate),
      measured: (channel) => {
        const idx = this.index(channel);
        return idx === undefined ? undefined : this.rawColumnData(idx);
      },
      measuredHasNaN: (channel) => {
        const idx = this.index(channel);
        return idx === undefined ? undefined : this.columnHasNaN(this.rawColumnData(idx));
      },
    };
  }

  /**
   * Whether a stored column holds a NaN, found by one pass and then remembered for that column.
   *
   * The gating walk asks this for every gated channel on every evaluation of the tree. Walking
   * each column every time made the evaluation about a third slower (many-samples benchmark,
   * 2026-12-21), so the answer is kept per column. It is keyed by the column itself: a sample's
   * stored columns are replaced, never written, after they are stored (a compensated layer brings
   * new columns, as does a derived channel given new values), and a replaced column is a new key.
   * An integer column cannot hold a NaN.
   */
  private readonly nanByColumn = new WeakMap<NumericColumn, boolean>();
  private columnHasNaN(column: NumericColumn): boolean {
    let known = this.nanByColumn.get(column);
    if (known === undefined) {
      known = false;
      if (column instanceof Float32Array || column instanceof Float64Array) {
        for (let i = 0; i < column.length; i++) {
          if (Number.isNaN(column[i])) { known = true; break; }
        }
      }
      this.nanByColumn.set(column, known);
    }
    return known;
  }

  /**
   * The current display transform for one channel, in serialisable form.
   *
   * Mirrors transform() branch for branch. They must not drift, so
   * sample.transformSpec.test.ts asserts transformFromSpec(transformSpec(k)) reproduces
   * transform(idx) numerically for every channel of every fixture.
   */
  transformSpec(channelKey: string): TransformSpec {
    const idx = this.byName.get(channelKey);
    if (idx === undefined) return { kind: "identity" };
    const t = this.transform(idx);
    if (t.kind === "identity") return { kind: "identity" };
    if (t.kind === "logicle") {
      return { kind: "logicle", T: this.logicleT(idx), W: this.currentLogicleW(idx), M: this.logicleM(idx), A: 0 };
    }
    if (this.instrument === "cytof") return { kind: "asinh", cofactor: this.cytofCofactor };
    const { key, pnn } = this.channels[idx];
    if (isScatterChannel(key) || isScatterChannel(pnn) || this.isImagingFeatureAxis(idx)) {
      return { kind: "asinh", cofactor: this.currentScatterCofactor(idx) };
    }
    const biex = this.fluorBiexParams(idx);
    if (biex) return { kind: "biex", ...biex };
    // A fluorescence channel on arcsinh (chosen), or the unhealthy-logicle fallback: both
    // display asinh at the channel's current fluor cofactor, and the spec says so.
    return { kind: "asinh", cofactor: this.currentFluorCofactor(idx) };
  }

  /**
   * The values a channel's raw column holds (float32Bounds.ts, RawPrecision): float32 for a
   * Float32Array; float64 for a $DATATYPE D file, a decoded log-amplified channel or an integer
   * channel, which float32 cannot hold exactly above 2^24.
   */
  rawPrecision(channelKey: string): RawPrecision {
    const idx = this.byName.get(channelKey);
    if (idx === undefined) return "float64";
    try {
      return this.activeLinearColumn(idx) instanceof Float32Array ? "float32" : "float64";
    } catch {
      return "float64";
    }
  }

  /** Snapshot every axis of a gate at the current display transforms. */
  gateTransformSnapshot(xChannel: string, yChannel: string): Record<string, TransformSpec> {
    return { [xChannel]: this.transformSpec(xChannel), [yChannel]: this.transformSpec(yChannel) };
  }

  /** The space a gate's vertices live in; absent means this sample's pre-field default. */
  gateSpace(gate: GateSpaceRef): GateSpace {
    return gate.space ?? this.gatingSpace;
  }

  /**
   * One of a gate's stored coordinates → raw.
   *
   * A display-space gate's vertices are in ITS OWN recorded transform, which need not be the one
   * currently on screen, so this inverts the gate's transform and never the sample's.
   */
  gateToRaw(gate: GateSpaceRef, channel: string, v: number): number {
    // An edge with no bound has none in raw space either; a transform's inverse would make it
    // Infinity or pin it to a table end.
    if (this.gateSpace(gate) === "raw" || isUnbounded(v)) return v;
    const spec = gate.transforms?.[channel];
    if (!spec) return this.displayToRaw(channel, v); // legacy CyTOF: read in the current display
    return transformFromSpec(spec).inverse(v);
  }

  /**
   * Raw → the space this gate stores its vertices in.
   *
   * On FlowJo's grid a vertex goes to its channel by FlowJo's rounding, so an edited grid polygon
   * keeps its vertices on channels: beyond a linear or log axis too, where FlowJo leaves them
   * unclamped, and on a biex axis on the table's channels 0 … N, as an event is (flowjoGrid.ts).
   */
  rawToGate(gate: GateSpaceRef, channel: string, v: number): number {
    if (this.gateSpace(gate) === "raw") return v;
    const spec = gate.transforms?.[channel];
    if (!spec) return this.rawToDisplay(channel, v);
    if (spec.kind === "flowjoChannels") return flowJoGridScale(spec).vertexCell(v);
    const forward = transformFromSpec(spec).forward;
    const y = forward(v);
    // Gating-ML's own flog has no value at or below zero. A vertex dragged there is placed as
    // far down as flog goes rather than becoming NaN, which no gate could hold. That is the flog of
    // the smallest positive double, taken in log space: forward(Number.MIN_VALUE) divides by T first,
    // which underflows to 0 and gives log10(0) = -Infinity, a coordinate no workspace can save.
    if (!Number.isFinite(y) && Number.isFinite(v) && spec.kind === "flog" && spec.standard) {
      return (Math.log10(Number.MIN_VALUE) - Math.log10(spec.T)) / spec.M + 1;
    }
    return y;
  }

  /**
   * A gate's stored coordinate → the current display space, for drawing.
   *
   * Via raw, so that a gate drawn under one transform and viewed under another lands where it
   * actually falls. When the two transforms agree the round trip is exact and the gate draws
   * straight; when they differ, the difference IS the bow, which is the signal we want shown.
   */
  gateToDisplay(gate: GateSpaceRef, channel: string, v: number): number {
    // An unbounded edge, or one past what its transform reaches, is drawn past every event.
    return this.rawToDisplay(channel, drawnRaw(this.gateToRaw(gate, channel, v)));
  }

  /** A coordinate read off the current plot → the space this gate stores its vertices in. */
  displayToGate(gate: GateSpaceRef, channel: string, v: number): number {
    return this.rawToGate(gate, channel, this.displayToRaw(channel, v));
  }

  /** Snapshot to attach to a NEW gate being created in `space` on these axes. */
  newGateSpaceFields(space: GateSpace, xChannel: string, yChannel: string): GateSpaceRef {
    return space === "raw"
      ? { space }
      : { space, transforms: this.gateTransformSnapshot(xChannel, yChannel) };
  }

  /**
   * AssayData in the space THIS gate's vertices live in.
   *
   * A workspace can legitimately hold both kinds at once — importing a FlowJo .wsp brings in
   * display-space gates alongside gates drawn here in raw space — so the columns a mask runs on
   * are a property of the gate, never of the sample's current view.
   */
  gatingDataFor(gate: Gate): AssayData {
    const space = this.gateSpace(gate);
    if (space === "raw") {
      return {
        n: this.fcs.nEvents,
        column: (ch) => {
          const i = this.byName.get(ch);
          return i === undefined ? undefined : this.activeLinearColumn(i);
        },
      };
    }
    const specs = gate.transforms;
    // No snapshot: a legacy CyTOF gate, which has always been read in the current display space.
    if (!specs) return this.gatingData();
    return {
      n: this.fcs.nEvents,
      column: (ch) => {
        const i = this.byName.get(ch);
        if (i === undefined) return undefined;
        const spec = specs[ch];
        return spec ? this.pinnedColumn(i, spec) : this.gatingColumn(i);
      },
    };
  }

  /** Raw column pushed through a gate's own recorded transform. Cached per (channel, spec). */
  private pinnedColumn(idx: number, spec: TransformSpec): NumericColumn {
    const prefix = `${this.activeAssayBindingKey}|`;
    const key = `${prefix}${idx}|${JSON.stringify(spec)}`;
    const hit = this.pinnedCache.get(key);
    if (hit) return hit;
    // Evict columns pinned under OTHER assay bindings before adding one. Each entry is
    // nEvents x 4 bytes (8 for a Hyperlog column), and nothing else ever clears this cache --
    // a session that toggled compensation while holding several imported .wsp gates accumulated
    // a full set of pinned columns per layer, forever. This is the memory bound; a change of the
    // values under one binding key is handled by invalidateAll, which clears the cache.
    for (const k of this.pinnedCache.keys()) {
      if (!k.startsWith(prefix)) this.pinnedCache.delete(k);
    }
    const raw = this.activeLinearColumn(idx);
    const t = transformFromSpec(spec);
    // Hyperlog is a new stored gate space, evaluated in double precision like its definition.
    // Rounding the transformed column to float32 changes membership on near-boundary events
    // in the ISAC compliance fixture. Existing transform kinds keep their saved precision.
    const out = pinnedInDouble(spec) ? new Float64Array(raw.length) : new Float32Array(raw.length);
    if (t.kind === "identity") out.set(raw);
    else for (let i = 0; i < raw.length; i++) out[i] = t.forward(raw[i]);
    this.pinnedCache.set(key, out);
    return out;
  }

  /** Robust auto display range for an axis (0.1st–99.9th percentiles), cached. */
  displayRange(idx: number): [number, number] {
    this.syncScaleRoster();
    const hit = this.rangeCache.get(idx);
    if (hit) return hit;
    const r = this.biexDisplayRange(idx) ?? robustAxisRange(this.transientDisplayColumn(idx), this.displayCeiling(idx));
    this.rangeCache.set(idx, r);
    return r;
  }

  /**
   * The top of what the instrument measures on a channel, in display units: $PnR, past which an
   * automatic frame does not reach. Undefined for mass cytometry, whose $PnR says nothing about
   * its counts, and for a channel with no $PnR.
   */
  displayCeiling(idx: number): number | undefined {
    const range = this.channels[idx]?.range;
    if (this.instrument !== "flow" || !(range > 0)) return undefined;
    const top = this.transform(idx).forward(range);
    return Number.isFinite(top) ? top : undefined;
  }
  private readonly rangeCache = new Map<number, [number, number]>();

  /**
   * displayRange of a channel on FlowJo's biex table, without sorting its display column: the
   * table's interpolation never decreases, so the column's sorted sample is the raw column's,
   * which is kept per column (orderedQuantileSample), mapped through the table. The same range
   * robustAxisRange gives, at a fraction of the cost: on 74,000 events the sort was 18 ms of every
   * step of a biex slider's drag. Null for any other axis, and for cytolib's spline, which can
   * overshoot between its nodes and so is not certain to keep the order.
   */
  private biexDisplayRange(idx: number): [number, number] | null {
    const biex = this.fluorBiexParams(idx);
    if (!biex || biex.spline) return null;
    const raw = this.activeLinearColumn(idx);
    let ordered = this.orderedRawSamples.get(raw);
    if (!ordered) {
      ordered = orderedQuantileSample(raw);
      this.orderedRawSamples.set(raw, ordered);
    }
    const t = this.transform(idx);
    const sorted: number[] = [];
    for (const v of ordered) {
      const d = Math.fround(t.forward(v));
      if (Number.isFinite(d)) sorted.push(d);
    }
    // finiteQuantileSample scans the whole column when its positions hold nothing finite.
    return sorted.length ? robustAxisRangeOfSorted(sorted, this.displayCeiling(idx)) : null;
  }
  /** orderedQuantileSample of each linear column, by the column itself. */
  private readonly orderedRawSamples = new WeakMap<object, number[]>();

  /**
   * Display-space axis ticks for a channel over the given visible range (mirrors
   * GateLabR generate_channel_ticks): flow scatter → decade log ticks, flow signal →
   * logicle decade ticks, CyTOF metal / QC → null (cytof_plot.js falls back to D3's
   * linear ticks). Recomputed per view because the tick set depends on the visible range.
   */
  channelTicks(idx: number, axisRange: [number, number]): AxisTicks | null {
    const name = this.channels[idx].key;
    if (isQcChannel(name)) return null;
    const t = this.transform(idx);
    const fwd = (v: number) => t.forward(v);
    const inv = (v: number) => t.inverse(v);
    // Flow scatter (FSC/SSC): asinh display, raw-unit decade labels (1K/10K/100K).
    // On a LINEAR scatter axis the transform is the identity, and those decade labels
    // pile up against the low end of the axis and overlap illegibly — 10K, 100K and 1M
    // land within a few pixels of each other. Evenly spaced linear ticks are correct
    // there, so fall through to the D3 default.
    if (this.instrument === "flow" && isScatterChannel(name)) {
      // A linear scatter axis is the identity transform. Raw-unit DECADE labels pile up
      // against its low end and overlap illegibly, so it gets evenly spaced ticks — but
      // still with the K/M labels the rest of the app uses, not D3's "10,000,000".
      return t.kind === "identity"
        ? linearScatterTicks(axisRange)
        : scatterTicks(fwd, inv, axisRange, this.currentScatterCofactor(idx));
    }
    // An imaging geometry feature: evenly spaced ticks on its linear axis, raw-unit decades
    // when switched to arcsinh, exactly as a scatter axis.
    if (this.instrument === "flow" && this.isImagingFeatureAxis(idx)) {
      return t.kind === "identity"
        ? linearScatterTicks(axisRange)
        : scatterTicks(fwd, inv, axisRange, this.currentScatterCofactor(idx));
    }
    // Flow signal (fluorophore): logicle display, biexponential decade labels.
    if (t.kind === "logicle") {
      return logicleTicks(fwd, inv, axisRange, this.logicleT(idx));
    }
    // Flow signal on FlowJo's biexponential: decade labels as a logicle axis gets them, the
    // object's maxValue bounding the decades as T does there. The table pins every value beyond
    // its ends to the end channels, so the ticks beyond an end are dropped (withoutPiledTicks).
    const biex = this.instrument === "flow" ? this.fluorBiexParams(idx) : null;
    if (biex) return withoutPiledTicks(logicleTicks(fwd, inv, axisRange, biex.maxValue));
    // Flow signal on arcsinh -- either chosen, or the unhealthy-logicle fallback. scatterTicks
    // is not scatter-specific: it lays out raw-unit decades over the visible range and is what
    // any asinh axis needs. Without it the axis fell through to D3's linear ticks and was
    // labelled in DISPLAY units (-2, 0, 2, 4 …), which name nothing a cytometrist can read.
    if (this.instrument === "flow" && t.kind === "asinh") {
      return scatterTicks(fwd, inv, axisRange, this.currentFluorCofactor(idx));
    }
    return null; // CyTOF metal / identity → D3 default linear ticks
  }

  /**
   * Build a cytof_plot.js render payload for the chosen display channels.
   * `mask` restricts plotted events to a population; `xRange`/`yRange` override the
   * auto axis range (pan/zoom + Min/Max controls). Plotted points are capped at
   * `plotCap` for speed — gating/counts are unaffected (they use the full masks).
   */
  plotPayload(
    xIdx: number,
    yIdx: number,
    mode: DisplayMode,
    gates: unknown[] = [],
    mask?: Uint8Array | null,
    selectedGateId?: string | null,
    xRange?: [number, number] | null,
    yRange?: [number, number] | null,
    plotCap = PLOT_CAP,
    contourThreshold = 5,
    overlay?: OverlaySpec | null,
    options?: { plotted?: boolean; sizes?: Uint8Array | null },
  ): ScatterPayload {
    const xdFull = this.displayColumn(xIdx);
    const ydFull = this.displayColumn(yIdx);

    // Ticks depend on the visible range → compute from the effective (possibly panned) range.
    // Automatic axes are data-only and must remain invariant while gates are moved or edited.
    // Gate-aware fitting is an explicit App action that supplies fixed xRange/yRange overrides.
    const xr = xRange ?? this.displayRange(xIdx);
    const yr = yRange ?? this.displayRange(yIdx);
    const xTicks = this.channelTicks(xIdx, xr);
    const yTicks = this.channelTicks(yIdx, yr);

    // Which event indices to plot (masked population, or all). When a population is
    // larger than the plot cap, collect the evenly-spaced sample directly into the
    // capped array: allocating an Int32Array for every selected event (often millions)
    // only to discard it immediately caused severe GC pressure while switching pops.
    let indices: Int32Array | null = null;
    let plottedN = xdFull.length;
    const cap = Number.isFinite(plotCap) && plotCap > 0
      ? Math.max(1, Math.floor(plotCap))
      : null;
    if (mask) {
      let c = 0;
      for (let i = 0; i < mask.length; i++) if (mask[i]) c++;
      plottedN = c;
      if (cap !== null && c > cap) {
        indices = new Int32Array(cap);
        const denom = cap > 1 ? cap - 1 : 1;
        let samplePos = 0;
        let memberPos = 0;
        let target = 0;
        for (let i = 0; i < mask.length && samplePos < cap; i++) {
          if (!mask[i]) continue;
          if (memberPos === target) {
            indices[samplePos++] = i;
            target = samplePos < cap
              ? Math.round((samplePos * (c - 1)) / denom)
              : c;
          }
          memberPos++;
        }
      } else {
        indices = new Int32Array(c);
        let k = 0;
        for (let i = 0; i < mask.length; i++) if (mask[i]) indices[k++] = i;
      }
    }

    // Downsample for display (GateLabR: idx[round(seq(1, N, length.out = cap))]) — keep
    // evenly-spaced points; deterministic → stable across pan/zoom. cap <= 0 or Infinity
    // = no downsampling ("0 = all"). Counts/gating are untouched.
    if (!mask && cap !== null && plottedN > cap) {
      const sub = new Int32Array(cap);
      const denom = cap > 1 ? cap - 1 : 1;
      for (let k = 0; k < cap; k++) {
        const j = Math.round((k * (plottedN - 1)) / denom);
        sub[k] = j;
      }
      indices = sub;
    }

    let xd: Float32Array;
    let yd: Float32Array;
    if (indices) {
      xd = new Float32Array(indices.length);
      yd = new Float32Array(indices.length);
      for (let k = 0; k < indices.length; k++) {
        const i = indices[k];
        xd[k] = xdFull[i];
        yd[k] = ydFull[i];
      }
    } else {
      xd = xdFull;
      yd = ydFull;
    }

    // Colour overlay: subset the per-event palette index in lock-step with the plotted points.
    let overlayFields: Partial<ScatterPayload> = {};
    if (overlay) {
      const src = overlay.colors;
      let cd: Uint8Array;
      if (indices) {
        cd = new Uint8Array(indices.length);
        for (let k = 0; k < indices.length; k++) cd[k] = src[indices[k]] ?? 0;
      } else {
        cd = src.length === xd.length ? src : src.slice(0, xd.length);
      }
      overlayFields = {
        overlay_mode: true,
        color_b64: encodeUint8Base64(cd),
        color_palette: overlay.palette,
        color_labels: overlay.labels,
      };
    }
    // Point sizes: a per-event radius in tenths of a pixel (0 = the plot's own), subset like the colours.
    let sizeFields: Partial<ScatterPayload> = {};
    if (options?.sizes) {
      const src = options.sizes;
      let sd: Uint8Array;
      if (indices) {
        sd = new Uint8Array(indices.length);
        for (let k = 0; k < indices.length; k++) sd[k] = src[indices[k]] ?? 0;
      } else {
        sd = src.length === xd.length ? src : src.slice(0, xd.length);
      }
      sizeFields = { size_b64: encodeUint8Base64(sd) };
    }

    return {
      x_b64: encodeFloat32Base64(xd),
      y_b64: encodeFloat32Base64(yd),
      // x_label doubles as the gate channel identifier in cytof_plot.js (gate.x_channel
      // === x_label), so it must be the resolved channel key the Sample indexes by.
      x_label: this.channels[xIdx].key,
      y_label: this.channels[yIdx].key,
      x_range: xr,
      y_range: yr,
      display_mode: mode,
      point_alpha: 0.4,
      density_color_power: DEFAULT_DENSITY_COLOR_POWER,
      contour_threshold: contourThreshold,
      n_events: plottedN, // true population size (title); plotted array may be capped
      gates,
      selected_gate_id: selectedGateId ?? null,
      channels: this.channels.map((c) => c.key),
      // The display binding for each axis: every setting that can change that channel's
      // transform. The contour cache is built in display space, so without this a W change
      // rescales the axes and moves the gates while the cached density stays where it was.
      // Both channels' transforms have just been materialised by displayColumn(), so this
      // costs a string, not a re-derivation.
      x_binding: this.displayCoordinateBindingKey(this.channels[xIdx].key),
      y_binding: this.displayCoordinateBindingKey(this.channels[yIdx].key),
      x_is_logicle: xTicks !== null,
      y_is_logicle: yTicks !== null,
      x_logicle_ticks: xTicks,
      y_logicle_ticks: yTicks,
      ...overlayFields,
      ...sizeFields,
      ...(options?.plotted ? { plotted: { indices, xd, yd } } : {}),
    };
  }

  /**
   * Initial biplot axes. Flow opens on FSC vs SSC (area/integral preferred), matching
   * the conventional first view of an FCS file; CyTOF keeps the first two non-QC markers.
   */
  defaultChannelIndices(): [number, number] {
    const usable: number[] = [];
    this.channels.forEach((c, i) => {
      if (!isQcChannel(c.key)) usable.push(i);
    });

    if (this.instrument !== "flow") {
      const x = usable[0] ?? 0;
      const y = usable[1] ?? Math.min(1, this.channels.length - 1);
      return [x, y];
    }

    const scatter = usable
      .map((index) => ({ index, role: scatterRole(this.channels[index]) }))
      .filter((entry): entry is { index: number; role: ScatterRole } => entry.role !== null)
      .sort((a, b) =>
        scatterPreference(this.channels[a.index]) - scatterPreference(this.channels[b.index]) ||
        a.index - b.index,
      );
    const forward = scatter.find((entry) => entry.role === "forward")?.index;
    const side = scatter.find((entry) => entry.role === "side")?.index;
    const x = forward ?? scatter[0]?.index ?? usable[0] ?? 0;
    const y = side ?? scatter.find((entry) => entry.index !== x)?.index ??
      usable.find((index) => index !== x) ?? Math.min(1, this.channels.length - 1);
    return [x, y];
  }
}
