// The image service's per-file source generation: a new value, and a notification, on every
// attach, replacement or detach of a file's source, and none when the same source is attached again.

import { describe, expect, it } from "vitest";
import { ImageService, type ImageWorkerLike } from "./imageService";
import type { CellImageSource } from "./imageSource";

class SilentWorker implements ImageWorkerLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(): void {}
  terminate(): void {}
}

const source = (fileName: string) => ({ kind: "cvw", fileName }) as unknown as CellImageSource;

describe("ImageService source generation", () => {
  it("changes on attach, replacement and detach, per file, and notifies subscribers", () => {
    const service = new ImageService({ workerFactory: () => new SilentWorker(), timeoutMs: 0, countWorkers: 1 });
    let notified = 0;
    const unsubscribe = service.subscribeSources(() => { notified++; });
    expect(service.sourceGeneration("S1")).toBe(0);
    const a = source("A.cvw");
    service.attach("S1", a);
    const first = service.sourceGeneration("S1");
    expect(first).toBeGreaterThan(0);
    expect(notified).toBe(1);
    // The same source again changes nothing.
    service.attach("S1", a);
    expect(service.sourceGeneration("S1")).toBe(first);
    expect(notified).toBe(1);
    // Another file's attachment leaves S1's generation alone.
    service.attach("S2", source("C.cvw"));
    expect(service.sourceGeneration("S1")).toBe(first);
    // Replaced: a new generation (the detach of A and the attach of B each notify).
    service.attach("S1", source("B.cvw"));
    const replaced = service.sourceGeneration("S1");
    expect(replaced).not.toBe(first);
    expect(notified).toBe(4);
    service.detach("S1");
    expect(service.sourceGeneration("S1")).not.toBe(replaced);
    expect(service.hasSource("S1")).toBe(false);
    unsubscribe();
    service.attach("S1", a);
    expect(notified).toBe(5);
    service.dispose();
  });
});
