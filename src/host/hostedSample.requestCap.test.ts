// A hosted dataset's payloads are requested a few samples at a time, not all at once. This holds
// the requests in flight to the cap, the loaded samples to their order and values whatever order
// the payloads arrive in, stops new requests after one fails, and counts the known events of a
// gate drawn on a loaded sample. Synthetic samples S1 to S60 only.

import { describe, expect, it } from "vitest";
import {
  GATELAB_DATASET_CONTRACT_VERSION,
  type GateLabHostDatasetDescriptor,
  type GateLabHostDatasetPort,
} from "./datasetContract";
import { HOSTED_SAMPLES_IN_FLIGHT, loadHostedDataset } from "./hostedSample";
import { coreReducer, initialCoreState, recompute } from "../store";

const SAMPLES = 60;
const KNOWN = 7;
const eventsOf = (s: number) => 20 + s;
// FSC-A of sample s, event e: 100 * (s + 1) + e; SSC-A: 5, except the first KNOWN events of each
// sample, at 500.
const value = (s: number, c: number, e: number) => (c === 0 ? 100 * (s + 1) + e : e < KNOWN ? 500 : 5);

const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce",
  label: "Synthetic SCE",
  instrument: "flow",
  eventCount: Array.from({ length: SAMPLES }, (_, s) => eventsOf(s)).reduce((a, b) => a + b, 0),
  channels: [{ id: "FSC-A", label: "FSC-A", pnn: "FSC-A" }, { id: "SSC-A", label: "SSC-A", pnn: "SSC-A" }],
  assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
  defaultAssayId: "counts",
  samples: Array.from({ length: SAMPLES }, (_, s) => ({
    id: `S${s + 1}`, label: `S${s + 1}`, eventCount: eventsOf(s), metadata: { order: s },
    assayByteLength: 8 * eventsOf(s), eventIndexEncoding: "uint32-le" as const, eventIndexByteLength: 4 * eventsOf(s),
  })),
};

/** A port whose replies arrive after a delay that falls with the sample, so later ones overtake. */
function port(failAt?: string) {
  let inFlight = 0;
  let most = 0;
  const requested: string[] = [];
  const reply = async <T,>(sampleId: string, body: () => T): Promise<T> => {
    requested.push(sampleId);
    inFlight++;
    most = Math.max(most, inFlight);
    const s = Number(sampleId.slice(1)) - 1;
    await new Promise((resolve) => setTimeout(resolve, sampleId === failAt ? 0 : (SAMPLES - s) % 7));
    inFlight--;
    if (sampleId === failAt) throw new Error(`no payload for ${sampleId}`);
    return body();
  };
  const p: GateLabHostDatasetPort = {
    async listDatasets() { return [dataset]; },
    readAssay: (_d, sampleId) => reply(sampleId, () => {
      const s = Number(sampleId.slice(1)) - 1;
      const n = eventsOf(s);
      return Float32Array.from({ length: 2 * n }, (_, k) => value(s, Math.floor(k / n), k % n)).buffer as ArrayBuffer;
    }),
    readEventIndex: (_d, sampleId) => reply(sampleId, () => {
      const s = Number(sampleId.slice(1)) - 1;
      return Uint32Array.from({ length: eventsOf(s) }, (_, e) => 1000 * s + e).buffer as ArrayBuffer;
    }),
  };
  return { p, requested, most: () => most, inFlight: () => inFlight };
}

describe("hosted payloads requested a few samples at a time", () => {
  it("keeps at most the cap of samples' requests in flight and returns every sample in order with its values", async () => {
    const mock = port();
    const loaded = await loadHostedDataset(mock.p, dataset);
    expect(HOSTED_SAMPLES_IN_FLIGHT).toBeGreaterThan(1);
    expect(mock.most()).toBe(2 * HOSTED_SAMPLES_IN_FLIGHT);
    expect(mock.requested).toHaveLength(2 * SAMPLES);
    expect(loaded.map((h) => h.sampleId)).toEqual(dataset.samples.map((s) => s.id));
    loaded.forEach((h, s) => {
      expect(h.metadata).toEqual({ order: s });
      expect(Array.from(h.sample.originalColumnData(0))).toEqual(Array.from({ length: eventsOf(s) }, (_, e) => value(s, 0, e)));
      expect(Array.from(h.sample.originalColumnData(1))).toEqual(Array.from({ length: eventsOf(s) }, (_, e) => value(s, 1, e)));
      expect(Array.from(h.eventIndex)).toEqual(Array.from({ length: eventsOf(s) }, (_, e) => 1000 * s + e));
    });
  });

  it("requests nothing after a payload fails, and rejects with that failure", async () => {
    const mock = port("S20");
    await expect(loadHostedDataset(mock.p, dataset)).rejects.toThrow("no payload for S20");
    const atRejection = mock.requested.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mock.requested.length).toBe(atRejection);
    expect(new Set(mock.requested).size).toBeLessThan(SAMPLES);
    expect(mock.most()).toBeLessThanOrEqual(2 * HOSTED_SAMPLES_IN_FLIGHT);
  });

  it("holds the known events of each sample in a gate drawn on it", async () => {
    const loaded = await loadHostedDataset(port().p, dataset);
    let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: eventsOf(0) });
    state = coreReducer(state, {
      type: "addGate", gateType: "rectangle", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "gate-known",
      vertices: [[0, 400], [100000, 600]], name: "Known", createPop: { name: "Known", parentId: state.root_population_id! },
    });
    const pop = Object.values(state.populations).find((p) => p.name === "Known")!;
    for (const h of [loaded[0], loaded[29], loaded[SAMPLES - 1]])
      expect(recompute(h.sample, state).populations[pop.population_id].event_count).toBe(KNOWN);
  });
});
