// An FCS file is read in slices into one buffer rather than whole. This holds the bytes to the
// whole read's at slice sizes that do and do not divide the file, the parsed file and a drawn
// gate's count to the whole read's, and says the file's size when a read fails. Synthetic files.

import { describe, expect, it } from "vitest";
import { readFileBytes } from "./readFileBytes";
import { writeFcs } from "./engine/fcsExport";
import { parseFcs } from "./engine/fcs";
import { Sample } from "./engine/sample";
import { coreReducer, initialCoreState, recompute } from "./store";

let seed = 20261124;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

describe("a file read in slices", () => {
  const raw = Uint8Array.from({ length: 10_000 }, () => Math.floor(256 * rand()));
  const blob = new Blob([raw]);

  for (const slice of [1, 1000, 1024, 9999, 10_000, 20_000]) {
    it(`gives the whole read's bytes, in a buffer of the file's length, ${slice} bytes at a time`, async () => {
      const whole = new Uint8Array(await blob.arrayBuffer());
      const bytes = await readFileBytes(blob, slice);
      expect(bytes).toEqual(whole);
      expect(bytes.byteOffset).toBe(0);
      expect(bytes.buffer.byteLength).toBe(raw.length);
    });
  }

  it("reads an empty file as no bytes", async () => {
    expect((await readFileBytes(new Blob([]), 4)).length).toBe(0);
  });

  it("parses to the same file, and a gate drawn on it counts its known events", async () => {
    // 3,000 events; the first 250 at FSC-A 60,000 to 70,000 and SSC-A 30,000 to 40,000.
    const KNOWN = 250;
    const fsc = Float32Array.from({ length: 3000 }, (_, e) => (e < KNOWN ? 60000 : 1000) + 10000 * rand());
    const ssc = Float32Array.from({ length: 3000 }, (_, e) => (e < KNOWN ? 30000 : 1000) + 10000 * rand());
    const file = new Blob([writeFcs([fsc, ssc], [{ name: "FSC-A", desc: "" }, { name: "SSC-A", desc: "" }]).slice()]);
    const whole = parseFcs(await file.arrayBuffer());
    const sliced = parseFcs((await readFileBytes(file, 777)).buffer as ArrayBuffer);
    expect(sliced.nEvents).toBe(whole.nEvents);
    expect(sliced.keywords).toEqual(whole.keywords);
    expect(sliced.columns).toEqual(whole.columns);

    let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: whole.nEvents });
    state = coreReducer(state, {
      type: "addGate", gateType: "rectangle", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "gate-known",
      vertices: [[55000, 25000], [75000, 45000]], name: "Known", createPop: { name: "Known", parentId: state.root_population_id! },
    });
    const pop = Object.values(state.populations).find((p) => p.name === "Known")!;
    for (const fcs of [whole, sliced])
      expect(recompute(new Sample(fcs), state).populations[pop.population_id].event_count).toBe(KNOWN);
  });

  it("says the file's size when a read is refused", async () => {
    const refused = {
      size: 5000,
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error("The requested file could not be read")) }),
    } as unknown as Blob;
    await expect(readFileBytes(refused, 1024)).rejects.toThrow(
      "could not read the file's 5,000 bytes (0.00 GB): The requested file could not be read",
    );
  });

  it("refuses a slice shorter than asked, as a file that changed while it was read", async () => {
    const shrunk = {
      size: 5000,
      slice: (start: number, end: number) => ({ arrayBuffer: async () => new ArrayBuffer(start === 0 ? end - start : 10) }),
    } as unknown as Blob;
    await expect(readFileBytes(shrunk, 1024)).rejects.toThrow("the file changed while it was being read");
  });
});
