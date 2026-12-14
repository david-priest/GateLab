// @vitest-environment jsdom

// A Layout image wall and a Layout cell panel draw the new recording's cells once a file's images
// are replaced (Import > Replace cell images), although they keep the file's scale and pictures
// from before: they key them on the service's per-file source generation.
//
// Synthetic TIFFs, one page each: recording A's event 0 is 4 carriers by 3 time samples (a picture
// 3 columns wide after the reader's transposition), recording B's is 4 by 7 (7 columns).
// The drawn picture is read back from the canvas calls: drawTile copies a scratch canvas as wide as
// the picture's columns.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutImageWallRecipe } from "../engine/imageWallBlock";
import { LayoutImageWall } from "../imaging/LayoutImageWall";
import { LayoutCellPanel } from "../imaging/LayoutCellPanel";
import { defaultCellPanel } from "../engine/cellPanelBlock";
import { CVW_WORKER_PROTOCOL, type RenderLane } from "../imaging/cvwProtocol";
import { createCvwWorkerRuntime } from "../imaging/cvwWorkerRuntime";
import { ImageService, type ImageWorkerLike } from "../imaging/imageService";
import type { TiffFolderImageSource } from "../imaging/imageSource";
import { defaultChannelDisplay } from "../imaging/imageWallSettings";
import { writeTiffPages } from "../imaging/tiff";

void CVW_WORKER_PROTOCOL;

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

const names = new Map<number, string>([[2, "X"]]);
const tiffFile = (name: string, height: number) => {
  const bytes = writeTiffPages([{ width: 4, height, name: "X", data: Float32Array.from({ length: 4 * height }, (_, i) => i + 1) }]);
  return { size: bytes.length, type: "image/tiff", name, arrayBuffer: async () => bytes.slice().buffer } as unknown as File;
};
const source = (fileName: string, height: number): TiffFolderImageSource => ({
  kind: "tiff-folder", fileName, handle: null, files: { 0: tiffFile(`${fileName}_00000000.tiff`, height) }, eventCount: 1, imageCount: 1,
  naming: { prefix: `${fileName}_`, digits: 8, suffix: ".tiff", layout: "flat" },
  channelNames: names, pixelAspectRatio: 1.2, display: defaultChannelDisplay(names), mask: null,
});

/** Widths of the pictures copied onto any canvas, most recent last. */
let drawnWidths: number[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  drawnWidths = [];
  vi.stubGlobal("ImageData", class { constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {} });
  const ctx = new Proxy({}, {
    get: (_t, key) => {
      if (key === "drawImage") return (image: HTMLCanvasElement) => { drawnWidths.push(image.width); };
      if (key === "measureText") return () => ({ width: 10 });
      return () => undefined;
    },
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); }); };

const recipe: LayoutImageWallRecipe = {
  kind: "imagewall", sampleId: "S1", fileName: "D1.fcs", populationId: "p1", populationName: "CD4_positive",
  events: [0], imaged: 1, populationCount: 1, sortKey: "", sortLabel: "", sortDesc: false,
  display: defaultChannelDisplay(names), exposure: 1, tile: 40, columns: 1,
};

describe("Layout image blocks after the file's images are replaced", () => {
  it("the Layout image wall draws recording B's cell, not A's, after B replaces A", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    const service = new ImageService({ workerFactory: (lane) => new RuntimeWorker(lane), timeoutMs: 0, countWorkers: 1 });
    service.attach("S1", source("A", 3));
    act(() => root.render(<LayoutImageWall recipe={recipe} service={service} width={200} height={200} />));
    await settle();
    // Control: A's 3-column picture is on the wall.
    expect(drawnWidths.at(-1)).toBe(3);

    // Replace the images of S1 (App calls attach with the new source, which detaches the old one),
    // then the page re-renders, e.g. on a resize.
    service.attach("S1", source("B", 7));
    act(() => root.render(<LayoutImageWall recipe={recipe} service={service} width={200} height={200} />));
    await settle();
    act(() => root.render(<LayoutImageWall recipe={recipe} service={service} width={210} height={200} />));
    await settle();
    const afterReplacement = drawnWidths.at(-1);
    // Control: the same block mounted afresh on the same service draws B's 7-column picture.
    act(() => root.unmount());
    const fresh = createRoot(host);
    drawnWidths = [];
    act(() => fresh.render(<LayoutImageWall recipe={recipe} service={service} width={210} height={200} />));
    await settle();
    expect(drawnWidths.at(-1)).toBe(7);
    act(() => fresh.unmount());
    // B's event 0 is 7 columns wide: the mounted block draws (and exports) B's picture, not A's 3 columns.
    expect(afterReplacement).toBe(7);
    host.remove();
    service.dispose();
  });

  it("the Layout cell panel draws recording B's cell after B replaces A", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    const service = new ImageService({ workerFactory: (lane) => new RuntimeWorker(lane), timeoutMs: 0, countWorkers: 1 });
    service.attach("S1", source("A", 3));
    const panel = defaultCellPanel({
      sampleId: "S1", fileName: "D1.fcs", cells: [{ event: 0, label: "Event 0" }],
      display: defaultChannelDisplay(names), exposure: 1, mask: null, outline: false,
    });
    act(() => root.render(<LayoutCellPanel recipe={panel} service={service} width={300} height={200} />));
    await settle();
    expect(drawnWidths.length).toBeGreaterThan(0);
    expect(new Set(drawnWidths)).toEqual(new Set([3]));
    service.attach("S1", source("B", 7));
    drawnWidths = [];
    act(() => root.render(<LayoutCellPanel recipe={panel} service={service} width={310} height={200} />));
    await settle();
    expect(drawnWidths.length).toBeGreaterThan(0);
    // Every picture drawn after the replacement is B's (7 columns), none A's (3).
    expect(new Set(drawnWidths)).toEqual(new Set([7]));
    act(() => root.unmount());
    host.remove();
    service.dispose();
  });
});
