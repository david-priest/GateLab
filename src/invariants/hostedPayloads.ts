// hostedPayloads.ts — the hosted (GateLabR SCE) payloads of the compensation and transform invariant
// harness, built here as the existing host tests build them: a dataset descriptor and a port that
// answers with each assay's channel-major float32 values. These are what GateLab receives; what
// GateLabR must do to send them is listed in the pull request. Test support only.

import {
  GATELAB_DATASET_CONTRACT_VERSION,
  type GateLabHostAssayDescriptor,
  type GateLabHostCompensationMatrixDescriptor,
  type GateLabHostDatasetDescriptor,
  type GateLabHostDatasetPort,
} from "../host/datasetContract";

export interface HostedAssayInput {
  descriptor: Omit<GateLabHostAssayDescriptor, "revision" | "encoding" | "label"> & { revision?: number };
  /** Per channel, in the dataset's channel order. */
  columns: readonly ArrayLike<number>[];
}

export interface HostedInput {
  instrument: "flow" | "cytof";
  channels: readonly { id: string; pnn: string; pns?: string }[];
  assays: readonly HostedAssayInput[];
  defaultAssayId: string;
  compensationMatrix?: GateLabHostCompensationMatrixDescriptor;
  sampleLabel?: string;
}

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

/** One sample's dataset descriptor and the port that serves its assays. */
export function hostedDataset(input: HostedInput): { dataset: GateLabHostDatasetDescriptor; port: GateLabHostDatasetPort } {
  const n = input.assays[0].columns[0].length;
  const dataset: GateLabHostDatasetDescriptor = {
    contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
    id: "sce",
    label: "Synthetic SCE",
    instrument: input.instrument,
    eventCount: n,
    channels: input.channels.map((c) => ({ id: c.id, label: c.pns ?? c.id, pnn: c.pnn, ...(c.pns ? { pns: c.pns } : {}) })),
    assays: input.assays.map((a) => ({ label: a.descriptor.id, revision: 0, encoding: "channel-major-float32-le" as const, ...a.descriptor })),
    defaultAssayId: input.defaultAssayId,
    samples: [{
      id: "sample-1", label: input.sampleLabel ?? "D1", eventCount: n, metadata: { donor: "D1" },
      assayByteLength: n * input.channels.length * 4, eventIndexEncoding: "uint32-le", eventIndexByteLength: n * 4,
    }],
    ...(input.compensationMatrix ? { compensationMatrix: input.compensationMatrix } : {}),
  };
  const port: GateLabHostDatasetPort = {
    async listDatasets() { return [dataset]; },
    async readAssay(_datasetId, _sampleId, assayId) {
      const assay = input.assays.find((a) => a.descriptor.id === assayId);
      if (!assay) throw new Error(`no assay ${assayId}`);
      const out = new Float32Array(n * input.channels.length);
      assay.columns.forEach((col, c) => { for (let i = 0; i < n; i++) out[c * n + i] = col[i]; });
      return bufferOf(out);
    },
    async readEventIndex() { return bufferOf(Uint32Array.from({ length: n }, (_, i) => i)); },
  };
  return { dataset, port };
}
