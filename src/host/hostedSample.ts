import type { FcsChannel, FcsFile, SpilloverMatrix } from "../engine/fcs";
import type { TransformSpec } from "../engine/models";
import { validateAndCanonicalizeCompensationMatrix } from "../engine/compensationProfile";
import { Sample } from "../engine/sample";
import { isScatterChannel } from "../engine/transforms";
import { detectInstrumentType } from "../engine/transforms";
import {
  GATELAB_DATASET_CONTRACT_VERSION,
  decodeChannelMajorFloat32,
  decodeEventIndexUint32,
  type GateLabHostAssayDescriptor,
  type GateLabHostDatasetDescriptor,
  type GateLabHostDatasetPort,
  type GateLabHostSampleDescriptor,
  type GateLabHostScalar,
} from "./datasetContract";

export interface GateLabHostedSample {
  datasetId: string;
  sampleId: string;
  name: string;
  assayId: string;
  assayRevision: number;
  sample: Sample;
  eventIndex: Uint32Array;
  metadata: Readonly<Record<string, GateLabHostScalar>>;
}

function chooseLinearAssay(
  dataset: GateLabHostDatasetDescriptor,
): GateLabHostAssayDescriptor {
  const defaultAssay = dataset.assays.find(
    ({ id }) => id === dataset.defaultAssayId,
  );
  const counts = dataset.assays.find(
    ({ role, coordinateSpace }) =>
      role === "counts" && coordinateSpace === "linear",
  );
  const assay = counts ??
    (defaultAssay?.coordinateSpace === "linear" ? defaultAssay : undefined) ??
    dataset.assays.find(({ coordinateSpace }) => coordinateSpace === "linear");
  if (!assay) {
    throw new Error(
      `Dataset '${dataset.label}' has no linear assay. GateLab will not ` +
      "transform an already transformed SCE assay a second time.",
    );
  }
  return assay;
}

/** The dataset's linear assay: the role-counts one, else the default when linear, else any. */
export function linearHostedAssay(
  dataset: GateLabHostDatasetDescriptor,
): GateLabHostAssayDescriptor {
  return chooseLinearAssay(dataset);
}

/** Whether the dataset has a linear assay at all. */
export function hasLinearHostedAssay(dataset: GateLabHostDatasetDescriptor): boolean {
  return dataset.assays.some(({ coordinateSpace }) => coordinateSpace === "linear");
}

/**
 * Whether an assay can be drawn: a linear one always; a display one only when the host states
 * the arcsinh its values are in, since drawing it as stored means putting them back to linear
 * values through that arcsinh.
 */
export function drawableHostedAssay(assay: GateLabHostAssayDescriptor): boolean {
  return assay.coordinateSpace === "linear" ||
    (typeof assay.displayCofactor === "number" && Number.isFinite(assay.displayCofactor) && assay.displayCofactor > 0);
}

/** A display assay that holds values no arcsinh gives: it was declared display-space by its name. */
export class HostedAssayNotArcsinhError extends Error {}

/**
 * A mass-cytometry assay taken as linear whose values all lie within an arcsinh's range: it holds
 * transformed values under a linear name (a `logcounts` of arcsinh values), and drawing it
 * through the instrument arcsinh would transform it a second time. The reverse of
 * HostedAssayNotArcsinhError.
 */
export class HostedAssayNotLinearError extends Error {}

/**
 * The largest magnitude a linear assay may hold throughout and still be refused as transformed:
 * GateLabR places an assay its name does not describe in display space when its values are at
 * most 20 (host_bridge.R, .gatelabr_assay_space_from_values), as asinh of any count a cytometer
 * records is below 20.
 */
export const HOSTED_DISPLAY_RANGE = 20;

/**
 * The smallest and largest finite values over every column when all of them lie within
 * HOSTED_DISPLAY_RANGE of 0; null as soon as one lies outside it, or when there are none.
 */
function extentWithinDisplayRange(columns: readonly Float32Array[]): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const column of columns) {
    for (let index = 0; index < column.length; index += 1) {
      const value = column[index];
      if (!Number.isFinite(value)) continue;
      if (Math.abs(value) > HOSTED_DISPLAY_RANGE) return null;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  return min <= max ? { min, max } : null;
}

/**
 * The assay the samples are drawn from: the one named, else the host's default when it can be
 * drawn (an SCE's `exprs` is drawn as stored), else the linear assay.
 */
export function chooseHostedAssay(
  dataset: GateLabHostDatasetDescriptor,
  assayId?: string | null,
): GateLabHostAssayDescriptor {
  if (assayId) {
    const named = dataset.assays.find(({ id }) => id === assayId);
    if (!named) {
      throw new Error(`Dataset '${dataset.label}' has no assay '${assayId}'.`);
    }
    if (!drawableHostedAssay(named)) {
      throw new Error(
        `'${assayId}' cannot be drawn: it is in display space and the host states no arcsinh cofactor for it.`,
      );
    }
    return named;
  }
  const preferred = dataset.assays.find(({ id }) => id === dataset.defaultAssayId);
  return preferred && drawableHostedAssay(preferred) ? preferred : chooseLinearAssay(dataset);
}

/**
 * A sample built from a display assay, drawn as stored: under mass cytometry the instrument
 * arcsinh at the cofactor does it; under flow every fluorescence channel is put on arcsinh at
 * the cofactor, scatter and QC channels keeping their own scales.
 */
function asStoredSample(sample: Sample, nominal: { cofactor: number } | null): Sample {
  if (!nominal || sample.instrument === "cytof") return sample;
  const keys = sample.channels
    .filter((channel) => !isScatterChannel(channel.key) && !isScatterChannel(channel.pnn))
    .map((channel) => channel.key);
  sample.applyFluorArcsinhKeys(keys);
  for (const key of keys) {
    const index = sample.index(key);
    if (index !== undefined) sample.setFluorCofactor(index, nominal.cofactor);
  }
  return sample;
}

function finiteRange(values: Float32Array): number {
  let maximum = 0;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (Number.isFinite(value) && value > maximum) maximum = value;
  }
  return maximum;
}

function fcsChannels(
  dataset: GateLabHostDatasetDescriptor,
  columns: readonly Float32Array[],
): FcsChannel[] {
  return dataset.channels.map((channel, index) => {
    const name = channel.pnn?.trim() || channel.id;
    const label = channel.pns?.trim() ||
      (channel.label.trim() !== name ? channel.label.trim() : "");
    return {
      index,
      name,
      marker: label || null,
      bits: 32,
      range: finiteRange(columns[index]),
      appKey: channel.id,
      appLabel: channel.displayLabel?.trim() ||
        channel.pns?.trim() ||
        channel.label.trim() ||
        channel.id,
    };
  });
}

/**
 * A channel's logicle, as the host object holds it, written the way a FACSDiscover S8 file
 * records its own: $PnR = T, PnM = M, PnMS = R with W = (M − log10(T / R)) / 2, which the sample
 * shows in preference to its estimate (sample.ts, recordedLogicle). A GatingSet's transform is
 * the sample's own display in the same sense, so a gate drawn on it is in the object's space.
 * Only a logicle with A = 0 can be recorded this way; any other transform is applied at open
 * (hostedChannelScales) or, for a kind the axis cannot show, left to the gates it carries.
 */
export function recordedLogicleKeywords(transform: TransformSpec | undefined, parameter: number): Record<string, string> {
  if (!transform || transform.kind !== "logicle" || transform.A !== 0) return {};
  const { T, W, M } = transform;
  if (!(T > 0) || !(M > 0) || !(W >= 0) || W > M / 2) return {};
  return {
    [`$P${parameter}R`]: String(T),
    [`P${parameter}M`]: String(M),
    [`P${parameter}MS`]: String(T / Math.pow(10, M - 2 * W)),
  };
}

/**
 * The host object's transforms the sample's axes can show, applied at open: a fluorescence
 * channel's arcsinh at the object's cofactor, or FlowJo's biexponential at the object's
 * parameters. A logicle is recorded in the keywords above; a FlowJo log has no axis of its own
 * in the app, so the channel keeps its default axis and the object's gates still evaluate
 * through their own specs. A saved workspace's scales are restored after this and win.
 */
export function applyHostedChannelScales(sample: Sample, dataset: GateLabHostDatasetDescriptor): void {
  if (sample.instrument === "cytof") return;
  if (!dataset.channels.some((channel) => channel.transform)) return;
  const fluor = dataset.channels.filter((channel) =>
    channel.transform && !isScatterChannel(channel.id) && !isScatterChannel(channel.pnn ?? ""));
  const arcsinh = fluor.flatMap((channel) =>
    channel.transform?.kind === "asinh" && channel.transform.cofactor > 0
      ? [[channel.id, channel.transform.cofactor] as const]
      : []);
  if (arcsinh.length > 0) {
    sample.applyFluorArcsinhKeys(arcsinh.map(([key]) => key));
    for (const [key, cofactor] of arcsinh) {
      const index = sample.index(key);
      if (index !== undefined) sample.setFluorCofactor(index, cofactor);
    }
  }
  for (const channel of fluor) {
    if (channel.transform?.kind !== "biex") continue;
    const index = sample.index(channel.id);
    if (index !== undefined) sample.setFluorScale(index, "biex");
  }
}

/** A sample drawn as stored keeps the assay's arcsinh; one drawn from linear values takes the object's transforms. */
function withHostedChannelScales(sample: Sample, dataset: GateLabHostDatasetDescriptor, nominal: { cofactor: number } | null): Sample {
  if (!nominal) applyHostedChannelScales(sample, dataset);
  return sample;
}

function hostedFcs(
  dataset: GateLabHostDatasetDescriptor,
  sampleDescriptor: GateLabHostSampleDescriptor,
  columns: Float32Array[],
): FcsFile {
  const channels = fcsChannels(dataset, columns);
  const detected = detectInstrumentType(
    channels.map(({ name, marker }) => marker || name),
  );
  const instrument = dataset.instrument === "unknown"
    ? detected
    : dataset.instrument;
  // No $TOT. A hosted sample is an SCE's cells, not an acquisition, and its cell count is not the
  // event count a cytometer recorded: set as $TOT, it read as the acquisition's own, so a .wsp
  // sample recording $TOT 9,387 "contradicted" a hosted sample of 9,100 cells of the same name
  // and its tree was refused. The count is nEvents.
  const keywords: Record<string, string> = {
    "$PAR": String(channels.length),
    "$DATATYPE": "F",
    "$BYTEORD": "1,2,3,4",
    "$SRC": sampleDescriptor.label,
  };
  channels.forEach((channel, index) => {
    keywords[`$P${index + 1}N`] = channel.name;
    if (channel.marker) keywords[`$P${index + 1}S`] = channel.marker;
    keywords[`$P${index + 1}B`] = "32";
    keywords[`$P${index + 1}R`] = String(channel.range);
    Object.assign(keywords, recordedLogicleKeywords(dataset.channels[index].transform, index + 1));
  });
  const hostedMatrix = dataset.compensationMatrix;
  let spillover: SpilloverMatrix | null = null;
  if (hostedMatrix?.kind === "flow-spillover") {
    const validated = validateAndCanonicalizeCompensationMatrix(
      hostedMatrix,
      "flow-spillover",
    );
    if (validated.ok) {
      const receiverPositions = validated.value.sourceChannels.map(
        (channel) => validated.value.receiverChannels.indexOf(channel),
      );
      spillover = {
        channels: Array.from(validated.value.sourceChannels),
        matrix: validated.value.matrix.map((row) =>
          receiverPositions.map((receiverIndex) => row[receiverIndex])),
      };
    }
  }
  return {
    version: "SCE1.0",
    nEvents: sampleDescriptor.eventCount,
    channels,
    keywords,
    columns,
    spillover,
    instrument,
  };
}

/**
 * Samples whose payloads are requested at once. A browser answers only so many requests
 * outstanding from one page (Chrome refused those past about 1,370), so a dataset of several
 * hundred samples requested together failed to load; a few at a time still keep every connection
 * the browser opens to the host busy.
 */
export const HOSTED_SAMPLES_IN_FLIGHT = 8;

/** fn over items, at most `limit` at once, results in the items' order; a failure stops new calls. */
async function mapInOrder<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const run = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/**
 * Materialise one SCE dataset as native GateLab Samples.
 *
 * Payloads are fetched per sample, a few samples at a time, so GateLab never receives or
 * browser-splits one monolithic multi-sample SCE matrix.
 */
export async function loadHostedDataset(
  port: GateLabHostDatasetPort,
  dataset: GateLabHostDatasetDescriptor,
  signal?: AbortSignal,
  assayId?: string | null,
): Promise<GateLabHostedSample[]> {
  if (dataset.contractVersion !== GATELAB_DATASET_CONTRACT_VERSION) {
    throw new Error(
      `Unsupported dataset contract ${String(dataset.contractVersion)}.`,
    );
  }
  if (dataset.channels.length === 0) {
    throw new Error(`Dataset '${dataset.label}' has no channels.`);
  }
  const assay = chooseHostedAssay(dataset, assayId);
  const linearExtents: ({ min: number; max: number } | null)[] = [];
  let instrument: FcsFile["instrument"] | null = null;

  const loaded = await mapInOrder(dataset.samples, HOSTED_SAMPLES_IN_FLIGHT, async (sampleDescriptor) => {
    const [assayPayload, eventIndexPayload] = await Promise.all([
      port.readAssay(dataset.id, sampleDescriptor.id, assay.id, signal),
      port.readEventIndex(dataset.id, sampleDescriptor.id, signal),
    ]);
    const stored = decodeChannelMajorFloat32(
      assayPayload,
      dataset.channels.length,
      sampleDescriptor.eventCount,
    );
    // A display assay holds asinh(linear / cofactor). It is put back to nominal linear values
    // here and drawn through an arcsinh at that cofactor, which shows the stored values exactly
    // and puts a gate drawn on it in the same space as one drawn on counts (a gate records the
    // transform its vertices are in, and is evaluated through it). Under mass cytometry that is
    // the instrument transform; under flow every fluorescence channel is set to arcsinh at the
    // cofactor below. The cofactor is the host's: chooseHostedAssay admits no display assay
    // without one.
    const nominal = assay.coordinateSpace === "display"
      ? { cofactor: assay.displayCofactor as number }
      : null;
    if (nominal) {
      // asinh of any count a cytometer records is below 20; a larger value says the assay is
      // not an arcsinh at all (counts under another name, a log, a score), and sinh of it
      // overflows to Infinity, which no gate holds.
      const largest = stored.reduce((max, column) => Math.max(max, finiteRange(column)), 0);
      if (largest > 30) {
        throw new HostedAssayNotArcsinhError(
          `'${assay.id}' is in display space by its name but holds values up to ${Math.round(largest).toLocaleString()}, ` +
          "which an arcsinh assay cannot. Declare its space in R: " +
          `metadata(sce)$gatelabr_assay_coordinate_spaces <- list(${assay.id} = "linear").`,
        );
      }
    } else {
      // The reverse, judged over the whole assay below: a sample's extent while all its values
      // lie within an arcsinh's range.
      linearExtents.push(extentWithinDisplayRange(stored));
      if (instrument === null) instrument = hostedFcs(dataset, sampleDescriptor, stored).instrument;
    }
    // A loop into a preallocated array: the same values as Float32Array.from with a callback,
    // which took most of a large load's time.
    const columns = nominal
      ? stored.map((column) => {
        const linear = new Float32Array(column.length);
        for (let i = 0; i < column.length; i++) linear[i] = nominal.cofactor * Math.sinh(column[i]);
        return linear;
      })
      : stored;
    const eventIndex = decodeEventIndexUint32(
      eventIndexPayload,
      sampleDescriptor.eventCount,
    );
    return {
      datasetId: dataset.id,
      sampleId: sampleDescriptor.id,
      name: sampleDescriptor.label,
      assayId: assay.id,
      assayRevision: assay.revision,
      sample: withHostedChannelScales(
        asStoredSample(
          new Sample(hostedFcs(dataset, sampleDescriptor, columns), {
            ...(nominal ? { cytofCofactor: nominal.cofactor } : {}),
            // The role travels with the assay: values the host calls compensated are never
            // compensated again, by the host's matrix or any other (Sample.storedCompensation).
            hostedAssay: { id: assay.id, space: assay.coordinateSpace, role: assay.role },
            channelTransforms: Object.fromEntries(dataset.channels.flatMap((channel) =>
              channel.transform ? [[channel.id, channel.transform] as const] : [])),
          }),
          nominal,
        ),
        dataset,
        nominal,
      ),
      eventIndex,
      metadata: sampleDescriptor.metadata,
    };
  });
  // Mass-cytometry counts are drawn through the instrument arcsinh, and an assay taken as linear
  // whose values all lie within an arcsinh's range, in every sample, holds transformed values
  // already. Refused, naming the assay and its range, rather than transformed a second time.
  // Judged over the whole assay, as GateLabR judges an assay its name does not place: one small
  // sample of low counts is not evidence.
  if (instrument === "cytof" && linearExtents.length > 0 && linearExtents.every((extent) => extent !== null)) {
    const extents = linearExtents as { min: number; max: number }[];
    const min = Math.min(...extents.map((extent) => extent.min));
    const max = Math.max(...extents.map((extent) => extent.max));
    const format = (value: number) => (Math.round(value * 100) / 100).toLocaleString("en-US");
    throw new HostedAssayNotLinearError(
      `'${assay.id}' is taken as linear by its name, but every value it holds lies between ` +
      `${format(min)} and ${format(max)}, within an arcsinh's range (at most ${HOSTED_DISPLAY_RANGE} ` +
      "either side of 0): it holds transformed values, and GateLab will not draw it through an " +
      "arcsinh a second time. Declare its space in R: " +
      `metadata(sce)$gatelabr_assay_coordinate_spaces <- list(${assay.id} = "display").`,
    );
  }
  return loaded;
}
