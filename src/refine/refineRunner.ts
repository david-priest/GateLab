// refineRunner.ts — the main thread's side of Refine gates in a Web Worker (refine.worker.ts):
// send a job's columns once for a key (the files, the population and the gates they were taken
// under), run each Start on them, hear where the run is, cancel it. Where there is no Worker
// (tests in jsdom), the job runs on the main thread after a paint, with the same results.

import type { RefineProgress } from "./refineGates";
import { runRefineJob, type RefineJobData, type RefineJobRun } from "./refineJob";
import type { RefineTreeResult } from "./refineTree";

export type RefineWorkerRequest =
  | { type: "data"; data: RefineJobData }
  | { type: "run"; id: number; run: RefineJobRun };

export type RefineWorkerResponse =
  | { type: "progress"; id: number; progress: RefineProgress }
  | { type: "done"; id: number; result: RefineTreeResult }
  | { type: "failed"; id: number; message: string };

/** A Start that was cancelled; not a failure. */
export class RefineCancelled extends Error {
  constructor() { super("Refine gates was cancelled."); }
}

interface WorkerLike {
  onmessage: ((event: MessageEvent<RefineWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: RefineWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface RefineRunner {
  /** The key the worker holds columns for; null when it holds none. */
  readonly dataKey: string | null;
  /** Send a job's columns under `key` (their buffers are transferred, not copied). */
  send(key: string, data: RefineJobData, transfer: ArrayBuffer[]): void;
  /** Run on the columns sent. Rejects with RefineCancelled when cancelled. */
  run(run: RefineJobRun, onProgress: (at: RefineProgress) => void): Promise<RefineTreeResult>;
  /** Stop the run in progress, if any. */
  cancel(): void;
  dispose(): void;
}

const makeWorker = (): WorkerLike =>
  new Worker(new URL("./refine.worker.ts", import.meta.url), { type: "module", name: "gatelab-refine" }) as unknown as WorkerLike;

export function createRefineRunner(create: (() => WorkerLike) | null = typeof Worker === "undefined" ? null : makeWorker): RefineRunner {
  let worker: WorkerLike | null = null;
  let held: RefineJobData | null = null; // the in-thread runner's columns
  let dataKey: string | null = null;
  let id = 0;
  let pending: { id: number; resolve: (r: RefineTreeResult) => void; reject: (e: Error) => void; onProgress: (at: RefineProgress) => void } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const settle = (fail?: Error, result?: RefineTreeResult) => {
    const p = pending;
    pending = null;
    if (!p) return;
    if (fail) p.reject(fail);
    else p.resolve(result!);
  };
  const ensure = (): WorkerLike => {
    if (worker) return worker;
    worker = create!();
    worker.onmessage = (event) => {
      const m = event.data;
      if (!pending || m.id !== pending.id) return;
      if (m.type === "progress") pending.onProgress(m.progress);
      else if (m.type === "done") settle(undefined, m.result);
      else settle(new Error(m.message));
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      settle(new Error(event.message || "Refine gates stopped with an error."));
      stop();
    };
    return worker;
  };
  const stop = () => {
    worker?.terminate();
    worker = null;
    dataKey = null;
  };

  return {
    get dataKey() { return dataKey; },
    send(key, data, transfer) {
      if (create) ensure().postMessage({ type: "data", data }, transfer);
      else held = data;
      dataKey = key;
    },
    run(run, onProgress) {
      if (pending) settle(new RefineCancelled());
      const runId = ++id;
      return new Promise<RefineTreeResult>((resolve, reject) => {
        pending = { id: runId, resolve, reject, onProgress };
        if (create) {
          ensure().postMessage({ type: "run", id: runId, run });
          return;
        }
        timer = setTimeout(() => {
          timer = null;
          if (!pending || pending.id !== runId) return;
          try {
            const result = runRefineJob(held!, run, (at) => pending?.id === runId && pending.onProgress(at));
            if (pending?.id === runId) settle(undefined, result);
          } catch (cause) {
            if (pending?.id === runId) settle(cause instanceof Error ? cause : new Error(String(cause)));
          }
        }, 20);
      });
    },
    cancel() {
      if (!pending) return;
      if (timer) { clearTimeout(timer); timer = null; }
      // A worker mid-run is stopped by terminating it; its columns go with it.
      if (create) stop();
      settle(new RefineCancelled());
    },
    dispose() {
      if (timer) clearTimeout(timer);
      settle(new RefineCancelled());
      stop();
      held = null;
    },
  };
}
