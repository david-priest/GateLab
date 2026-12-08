// A display assay's columns are put back to linear values by a loop into a preallocated array.
// They were made by Float32Array.from with a callback. This holds every converted value, bit for
// bit, to that expression, on values that include -0, NaN, infinities and the largest an arcsinh
// assay is allowed, and counts the known events of a gate drawn on the loaded sample. Synthetic
// values only.

import { describe, expect, it } from "vitest";
import {
  GATELAB_DATASET_CONTRACT_VERSION,
  type GateLabHostDatasetDescriptor,
  type GateLabHostDatasetPort,
} from "./datasetContract";
import { loadHostedDataset } from "./hostedSample";
import { coreReducer, initialCoreState, recompute } from "../store";

const COFACTOR = 5;
const CHANNELS = 3;
const KNOWN = 1200;
const EVENTS = 30_000;

let seed = 20261124;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };

// Channel-major asinh(x / 5). Events 0 to KNOWN - 1 sit at 6 to 7 on C1 and C2; the rest below 5
// on C1. The last few values of every channel are edge cases.
const EDGE = [0, -0, NaN, Infinity, -Infinity, 29.9, -29.9, 1e-40, -1e-40, 3.4e-38];
const stored = new Float32Array(CHANNELS * EVENTS);
for (let c = 0; c < CHANNELS; c++) {
  for (let e = 0; e < EVENTS; e++) {
    let v: number;
    if (e >= EVENTS - EDGE.length) v = c === 0 ? 1 : EDGE[e - (EVENTS - EDGE.length)];
    else if (e < KNOWN && c < 2) v = 6 + rand();
    else if (c === 0) v = Math.min(4.9, Math.asinh((Math.exp(4 + gauss()) - 30) / COFACTOR));
    else v = Math.asinh((Math.exp(4 + gauss()) - 30) / COFACTOR);
    stored[c * EVENTS + e] = v;
  }
}

const dataset: GateLabHostDatasetDescriptor = {
  contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
  id: "sce",
  label: "Synthetic SCE",
  instrument: "cytof",
  eventCount: EVENTS,
  channels: [
    { id: "C1", label: "C1", pnn: "Nd142Di", pns: "C1" },
    { id: "C2", label: "C2", pnn: "Nd143Di", pns: "C2" },
    { id: "C3", label: "C3", pnn: "Nd144Di", pns: "C3" },
  ],
  assays: [{
    id: "exprs", label: "exprs", role: "transformed", coordinateSpace: "display", revision: 0,
    encoding: "channel-major-float32-le", displayCofactor: COFACTOR, displayCofactorStated: true,
  }],
  defaultAssayId: "exprs",
  samples: [{
    id: "D1", label: "D1", eventCount: EVENTS, metadata: {},
    assayByteLength: stored.byteLength, eventIndexEncoding: "uint32-le", eventIndexByteLength: 4 * EVENTS,
  }],
};
const port: GateLabHostDatasetPort = {
  async listDatasets() { return [dataset]; },
  async readAssay() { return stored.slice().buffer as ArrayBuffer; },
  async readEventIndex() { return Uint32Array.from({ length: EVENTS }, (_, i) => i).buffer as ArrayBuffer; },
};

const bytes = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

describe("a display assay's linear values from the loop", () => {
  it("are bit for bit the values of Float32Array.from with the callback", async () => {
    const [hosted] = await loadHostedDataset(port, dataset);
    for (let c = 0; c < CHANNELS; c++) {
      const column = stored.subarray(c * EVENTS, (c + 1) * EVENTS);
      const before = Float32Array.from(column, (value) => COFACTOR * Math.sinh(value));
      const after = hosted.sample.originalColumnData(c);
      expect(after.length).toBe(EVENTS);
      expect(bytes(after)).toEqual(bytes(before));
    }
  });

  it("hold the known events in a gate drawn on the stored values", async () => {
    const [hosted] = await loadHostedDataset(port, dataset);
    const sample = hosted.sample;
    // The plot shows the stored values; a rectangle drawn from 5.5 to 7.5 on C1 and C2.
    expect(sample.rawToDisplay("C1", sample.originalColumnData(0)[0])).toBeCloseTo(stored[0], 4);
    const vertices: [number, number][] = [
      [sample.displayToGating("C1", 5.5), sample.displayToGating("C2", 5.5)],
      [sample.displayToGating("C1", 7.5), sample.displayToGating("C2", 7.5)],
    ];
    let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: EVENTS });
    state = coreReducer(state, {
      type: "addGate", gateType: "rectangle", xChannel: "C1", yChannel: "C2", gateId: "gate-known",
      vertices, name: "Known", createPop: { name: "Known", parentId: state.root_population_id! },
      ...sample.newGateSpaceFields(sample.gatingSpace, "C1", "C2"),
    });
    const pop = Object.values(state.populations).find((p) => p.name === "Known")!;
    expect(recompute(sample, state).populations[pop.population_id].event_count).toBe(KNOWN);
  });
});
