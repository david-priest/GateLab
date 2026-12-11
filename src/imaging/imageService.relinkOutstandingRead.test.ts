// Relinking a sample's cell images while an image of the previous attachment is still being
// read. The old read must not put the old recording's planes (worker) or picture (service) back
// under the sample and event key the new attachment shares.
//
// Synthetic TIFFs, one page each: attachment A's event 0 is 4 carriers by 3 time samples (an image
// of 4 rows by 3 columns after the reader's transposition), attachment B's is 4 by 7.
import { describe, expect, it } from "vitest";
import { CVW_WORKER_PROTOCOL, type CvwWorkerResponse, type RenderLane, type RenderSpecMessage } from "./cvwProtocol";
import { createCvwWorkerRuntime } from "./cvwWorkerRuntime";
import { ImageService, type ImageWorkerLike } from "./imageService";
import type { TiffFolderImageSource } from "./imageSource";
import { defaultChannelDisplay } from "./imageWallSettings";
import { writeTiffPages } from "./tiff";
import { buildSyntheticCvw } from "./cvwFixture";
import { memoryFile } from "../testDirectory";

const tag = { protocol: CVW_WORKER_PROTOCOL } as const;
const names = new Map<number, string>([[2, "X"]]);
const spec: RenderSpecMessage = { display: defaultChannelDisplay(names), scale: { 2: 1 }, exposure: 1, hop: 16, composite: false, channels: [2] };

function tiffBytes(height: number): Uint8Array {
  return writeTiffPages([{ width: 4, height, name: "X", data: Float32Array.from({ length: 4 * height }, (_, i) => i + 1) }]);
}

/** A file whose reads answer at once except read number `holdAt`, which waits for `release`. */
function heldFile(bytes: Uint8Array, holdAt = 2) {
  let reads = 0;
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const waiting = new Promise<void>((resolve) => { reached = resolve; });
  const buffer = () => bytes.slice().buffer;
  const file = {
    size: bytes.length, type: "image/tiff", name: "A_00000000.tiff",
    arrayBuffer: async () => {
      if (++reads !== holdAt) return buffer();
      reached();
      await gate;
      return buffer();
    },
  } as unknown as File;
  return { file, release, waiting };
}

const plainFile = (bytes: Uint8Array) => ({ size: bytes.length, type: "image/tiff", name: "B_00000000.tiff", arrayBuffer: async () => bytes.slice().buffer } as unknown as File);

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

describe("A relinked attachment and an outstanding read of the old one", () => {
  it("worker: a fresh request for event 0 after relinking returns B's image, not A's", async () => {
    const log: CvwWorkerResponse[] = [];
    const runtime = createCvwWorkerRuntime({ emit: (r) => { log.push(r); }, yieldToEventLoop: async () => undefined, makeBitmap: async () => null });
    const a = heldFile(tiffBytes(3));
    runtime.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "tiff-files", files: { 0: a.file } }, eventCount: 1, scaleSample: 0 });
    await runtime.idle();
    runtime.dispatch({ ...tag, type: "render", requestId: "a1", fileKey: "S1", eventIndex: 0, lane: "batch", spec });
    await a.waiting;
    // Relink: A dropped, B opened under the same key, while A's event read is still out.
    runtime.dispatch({ ...tag, type: "drop-source", fileKey: "S1" });
    runtime.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "tiff-files", files: { 0: plainFile(tiffBytes(7)) } }, eventCount: 1, scaleSample: 0 });
    await flush();
    expect(log.filter((r) => r.type === "source-ready")).toHaveLength(2);
    a.release();
    await runtime.idle();
    runtime.dispatch({ ...tag, type: "render", requestId: "b1", fileKey: "S1", eventIndex: 0, lane: "batch", spec });
    await runtime.idle();
    const answer = log.find((r) => r.type === "image" && r.requestId === "b1");
    // Before: rows 4, cols 3 (A's planes, cached by the old read after the drop).
    expect(answer).toMatchObject({ rows: 4, cols: 7 });
  });

  it("worker: the same for a .cvw recording, whose event read is held", async () => {
    const log: CvwWorkerResponse[] = [];
    const runtime = createCvwWorkerRuntime({ emit: (r) => { log.push(r); }, yieldToEventLoop: async () => undefined, makeBitmap: async () => null });
    // A's event 0 is 1,024 samples long, B's 768: their pictures differ in width.
    const recording = (name: string, samples: number) => memoryFile(name, buildSyntheticCvw([{ samples, carriers: [{ slot: 2, row: 20, amplitude: () => 300 }] }]));
    const base = recording("A.cvw", 1024);
    let armed = false;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const waiting = new Promise<void>((resolve) => { reached = resolve; });
    // Reads answer at once until armed; the first read after that (the event's block) waits for release.
    const a = {
      name: "A.cvw", size: base.size, type: "",
      slice: (start?: number, end?: number) => {
        const part = base.slice(start, end);
        if (!armed) return part;
        armed = false;
        return { size: part.size, arrayBuffer: async () => { reached(); await gate; return part.arrayBuffer(); } };
      },
    } as unknown as File;
    runtime.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "file", file: a }, eventCount: 1, scaleSample: 0 });
    await runtime.idle();
    armed = true;
    runtime.dispatch({ ...tag, type: "render", requestId: "a1", fileKey: "S1", eventIndex: 0, lane: "batch", spec });
    await waiting;
    runtime.dispatch({ ...tag, type: "drop-source", fileKey: "S1" });
    runtime.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "file", file: recording("B.cvw", 768) }, eventCount: 1, scaleSample: 0 });
    await flush();
    expect(log.filter((r) => r.type === "source-ready")).toHaveLength(2);
    release();
    await runtime.idle();
    runtime.dispatch({ ...tag, type: "render", requestId: "b1", fileKey: "S1", eventIndex: 0, lane: "batch", spec });
    await runtime.idle();
    // B's picture as a runtime that never saw A draws it.
    const control: CvwWorkerResponse[] = [];
    const fresh = createCvwWorkerRuntime({ emit: (r) => { control.push(r); }, yieldToEventLoop: async () => undefined, makeBitmap: async () => null });
    fresh.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "file", file: recording("B.cvw", 768) }, eventCount: 1, scaleSample: 0 });
    fresh.dispatch({ ...tag, type: "render", requestId: "b0", fileKey: "S1", eventIndex: 0, lane: "batch", spec });
    await fresh.idle();
    const want = control.find((r) => r.type === "image");
    const got = log.find((r) => r.type === "image" && r.requestId === "b1");
    const aImage = log.find((r) => r.type === "image" && r.requestId === "a1");
    expect(want?.type === "image" && aImage?.type === "image" && want.cols !== aImage.cols).toBe(true);
    expect(got?.type === "image" ? got.cols : null).toBe(want?.type === "image" ? want.cols : NaN);
  });

  it("worker: an open dropped while measuring its scale does not leave A's planes for B", async () => {
    const log: CvwWorkerResponse[] = [];
    const runtime = createCvwWorkerRuntime({ emit: (r) => { log.push(r); }, yieldToEventLoop: async () => undefined, makeBitmap: async () => null });
    // Read 1 is the open's first file; read 2, the scale sample of event 0, is held.
    const a = heldFile(tiffBytes(3), 2);
    runtime.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "tiff-files", files: { 0: a.file } }, eventCount: 1 });
    await a.waiting;
    runtime.dispatch({ ...tag, type: "drop-source", fileKey: "S1" });
    runtime.dispatch({ ...tag, type: "open-source", fileKey: "S1", source: { kind: "tiff-files", files: { 0: plainFile(tiffBytes(7)) } }, eventCount: 1, scaleSample: 0 });
    a.release();
    await runtime.idle();
    runtime.dispatch({ ...tag, type: "render", requestId: "b1", fileKey: "S1", eventIndex: 0, lane: "batch", spec });
    await runtime.idle();
    expect(log.find((r) => r.type === "image" && r.requestId === "b1")).toMatchObject({ rows: 4, cols: 7 });
  });

  it("service: after relinking, rendering event 0 again gives B's picture, not A's", async () => {
    class RuntimeWorker implements ImageWorkerLike {
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      private readonly runtime = createCvwWorkerRuntime({
        emit: (response) => { queueMicrotask(() => this.onmessage?.({ data: response } as MessageEvent<unknown>)); },
        yieldToEventLoop: async () => undefined,
        makeBitmap: async () => null,
      });
      constructor(readonly lane: RenderLane | "count") {}
      postMessage(message: unknown): void { this.runtime.dispatch(message); }
      terminate(): void {}
    }
    const source = (fileName: string, file: File): TiffFolderImageSource => ({
      kind: "tiff-folder", fileName, handle: null, files: { 0: file }, eventCount: 1, imageCount: 1,
      naming: { prefix: `${fileName}_`, digits: 8, suffix: ".tiff", layout: "flat" },
      channelNames: names, pixelAspectRatio: 1.2, display: defaultChannelDisplay(names), mask: null,
    });
    const service = new ImageService({ workerFactory: (lane) => new RuntimeWorker(lane), timeoutMs: 0, countWorkers: 1 });
    // Reads of A: 1 and 2 the interactive lane's open and scale; 3 the batch lane's open; 4 the
    // batch render of event 0, which is held.
    const a = heldFile(tiffBytes(3), 4);
    service.attach("S1", source("A", a.file));
    await service.info("S1");
    const first = service.render("S1", 0, spec, "batch");
    first.promise.catch(() => undefined);
    await a.waiting;
    service.detach("S1");
    service.attach("S1", source("B", plainFile(tiffBytes(7))));
    expect((await service.info("S1")).imageCount).toBe(1);
    a.release();
    await first.promise.catch(() => undefined);
    await flush();
    // The service's own picture cache must not hold A's reply under the shared key.
    const held = service.cached("S1", 0, spec);
    expect(held?.kind === "image" ? held.image.cols : null).not.toBe(3);
    const again = await service.render("S1", 0, spec, "batch").promise;
    const dims = again.kind === "image" ? { rows: again.image.rows, cols: again.image.cols } : null;
    // Before: { rows: 4, cols: 3 }, A's picture, from the cache or the worker's planes.
    expect(dims).toEqual({ rows: 4, cols: 7 });
  });
});
