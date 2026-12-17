// refine.worker.ts — Refine gates off the main thread (refineJob.ts): the job's columns arrive once
// ("data"), each Start runs on them ("run") and reports where it is ("progress") until it is done.
// Cancelling terminates the worker; the next Start sends the columns again.

import { runRefineJob, type RefineJobData } from "./refineJob";
import type { RefineWorkerRequest, RefineWorkerResponse } from "./refineRunner";

interface ModuleWorkerScope {
  onmessage: ((event: MessageEvent<RefineWorkerRequest>) => void) | null;
  postMessage(message: RefineWorkerResponse): void;
}

const scope = self as unknown as ModuleWorkerScope;
let data: RefineJobData | null = null;

scope.onmessage = (event) => {
  const request = event.data;
  if (request.type === "data") {
    data = request.data;
    return;
  }
  if (!data) {
    scope.postMessage({ type: "failed", id: request.id, message: "The events were not sent to the worker." });
    return;
  }
  try {
    let last = "";
    const result = runRefineJob(data, request.run, (at) => {
      const said = `${at.step}|${at.planeIndex}`;
      if (said === last) return;
      last = said;
      scope.postMessage({ type: "progress", id: request.id, progress: at });
    });
    scope.postMessage({ type: "done", id: request.id, result });
  } catch (cause) {
    scope.postMessage({ type: "failed", id: request.id, message: cause instanceof Error ? cause.message : String(cause) });
  }
};
