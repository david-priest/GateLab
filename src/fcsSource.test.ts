// An open sample keeps its FCS file on disk, not a second copy of its bytes, and reads the file
// again where the bytes are needed. This holds the bytes read again to the file's, a gate drawn on
// the file read again to the count it had, a file that can no longer be read (moved, changed,
// deleted) to an error naming it, and bytes held in memory (no file on disk) to themselves.
// Synthetic files D1.fcs and D2.fcs.

import { describe, expect, it } from "vitest";
import { FcsSourceUnreadableError, fcsSourceSize, readFcsSource, readFcsSources, sizedStandIn } from "./fcsSource";
import { writeFcs } from "./engine/fcsExport";
import { parseFcs } from "./engine/fcs";
import { Sample } from "./engine/sample";
import { coreReducer, initialCoreState, recompute } from "./store";

let seed = 20261214;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

// 2,000 events; the first 300 at FSC-A 60,000 to 70,000 and SSC-A 30,000 to 40,000.
const KNOWN = 300;
const fsc = Float32Array.from({ length: 2000 }, (_, e) => (e < KNOWN ? 60000 : 1000) + 10000 * rand());
const ssc = Float32Array.from({ length: 2000 }, (_, e) => (e < KNOWN ? 30000 : 1000) + 10000 * rand());
const D1 = writeFcs([fsc, ssc], [{ name: "FSC-A", desc: "" }, { name: "SSC-A", desc: "" }]).slice();

/** A file on disk that can be moved away after it was opened: then every read of it is refused, as Chrome refuses one. */
class MovableFile extends File {
  moved = false;
  override slice(start?: number, end?: number, type?: string): Blob {
    if (!this.moved) return super.slice(start, end, type);
    return {
      arrayBuffer: () => Promise.reject(new DOMException(
        "The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.",
        "NotReadableError",
      )),
    } as unknown as Blob;
  }
}

function knownCount(fcsBytes: Uint8Array): number | null {
  const fcs = parseFcs(fcsBytes.slice().buffer);
  let state = coreReducer(initialCoreState(), { type: "loadSample", nEvents: fcs.nEvents });
  state = coreReducer(state, {
    type: "addGate", gateType: "rectangle", xChannel: "FSC-A", yChannel: "SSC-A", gateId: "gate-known",
    vertices: [[55000, 25000], [75000, 45000]], name: "CD4_positive", createPop: { name: "CD4_positive", parentId: state.root_population_id! },
  });
  const pop = Object.values(state.populations).find((p) => p.name === "CD4_positive")!;
  return recompute(new Sample(fcs), state).populations[pop.population_id].event_count;
}

describe("an FCS file read again from disk", () => {
  it("gives the bytes it was opened with, and a gate drawn on them counts the same events", async () => {
    const file = new MovableFile([D1], "D1.fcs");
    expect(fcsSourceSize(file)).toBe(D1.byteLength);
    const again = await readFcsSource("D1.fcs", file);
    expect(again).toEqual(D1);
    expect(knownCount(D1)).toBe(KNOWN);
    expect(knownCount(again)).toBe(KNOWN);
  });

  it("is refused by name once the file has been moved, changed or deleted", async () => {
    const file = new MovableFile([D1], "D1.fcs");
    file.moved = true;
    const refusal = readFcsSource("D1.fcs", file);
    await expect(refusal).rejects.toBeInstanceOf(FcsSourceUnreadableError);
    await expect(refusal).rejects.toThrow(/GateLab could not read D1\.fcs again from disk \(could not read the file's [\d,]+ bytes .*NotReadableError|could not be read/);
    await expect(refusal).rejects.toThrow("moved, renamed, changed or deleted since it was opened");
  });

  it("is refused when it reads to another size than it was opened with", async () => {
    // A file whose reads come back short, as a file truncated under a reference can.
    const short = new File([D1], "D2.fcs");
    Object.defineProperty(short, "slice", { value: () => new Blob([D1.subarray(0, 10)]) });
    await expect(readFcsSource("D2.fcs", short)).rejects.toThrow(/GateLab could not read D2\.fcs again from disk/);
  });

  it("returns bytes held in memory as they are, without copying them", async () => {
    expect(await readFcsSource("D1.fcs", D1)).toBe(D1);
    expect(fcsSourceSize(D1)).toBe(D1.byteLength);
  });

  it("reads several in order, a file shared by two samples once, and none where a sample has no file", async () => {
    const counted = new MovableFile([D1], "D1.fcs");
    let slices = 0;
    const slice = counted.slice.bind(counted);
    Object.defineProperty(counted, "slice", { value: (...args: Parameters<File["slice"]>) => { slices++; return slice(...args); } });
    const read = await readFcsSources([
      { name: "D1.fcs", source: counted },
      { name: "D2.fcs", source: null },
      { name: "D1.fcs", source: counted },
      { name: "D2.fcs", source: D1 },
    ]);
    expect(read[0]).toEqual(D1);
    expect(read[1]).toBeNull();
    expect(read[2]).toBe(read[0]);
    expect(read[3]).toBe(D1);
    expect(slices).toBe(1);
  });

  it("stops at the first file that cannot be read, naming it", async () => {
    const gone = new MovableFile([D1], "D2.fcs");
    gone.moved = true;
    await expect(readFcsSources([
      { name: "D1.fcs", source: new MovableFile([D1], "D1.fcs") },
      { name: "D2.fcs", source: gone },
    ])).rejects.toThrow(/could not read D2\.fcs again/);
  });

  it("gives a preview a stand-in of the file's size that holds no bytes", () => {
    const standIn = sizedStandIn(983_304_904);
    expect(standIn.byteLength).toBe(983_304_904);
    expect(standIn.length).toBe(983_304_904);
  });
});
