// The main thread's side of Refine gates in a worker: columns sent once for a key, each Start run
// on them with its progress heard, a run cancelled by terminating the worker. A stand-in worker
// answers as refine.worker.ts does; without a Worker the job runs on the main thread.

import { describe, expect, it, vi } from "vitest";
import type { RefineJobData, RefineJobRun } from "./refineJob";
import { createRefineRunner, RefineCancelled, type RefineWorkerRequest, type RefineWorkerResponse } from "./refineRunner";

const DATA: RefineJobData = { displaySpecs: {}, gatingSpace: "display", groups: [] };
const RUN: RefineJobRun = { tree: { gates: {}, populations: {}, root_population_id: "root" }, chosen: {}, options: {} };

function standIn() {
  const sent: RefineWorkerRequest[] = [];
  const workers: { terminated: boolean; reply: (m: RefineWorkerResponse) => void }[] = [];
  const create = () => {
    const w = {
      onmessage: null as ((e: MessageEvent<RefineWorkerResponse>) => void) | null,
      onerror: null,
      postMessage: (m: RefineWorkerRequest) => { sent.push(m); },
      terminate: () => { record.terminated = true; },
    };
    const record = { terminated: false, reply: (m: RefineWorkerResponse) => w.onmessage?.({ data: m } as MessageEvent<RefineWorkerResponse>) };
    workers.push(record);
    return w;
  };
  return { sent, workers, create };
}

describe("Refine gates' worker, from the main thread", () => {
  it("sends the columns once for a key, runs each Start on them and hears its progress", async () => {
    const w = standIn();
    const runner = createRefineRunner(w.create);
    expect(runner.dataKey).toBeNull();
    runner.send("k1", DATA, []);
    expect(runner.dataKey).toBe("k1");
    const heard: string[] = [];
    const first = runner.run(RUN, (at) => heard.push(at.step));
    const id = (w.sent[1] as { id: number }).id;
    w.workers[0].reply({ type: "progress", id, progress: { step: "assignment", plane: null, planeIndex: -1, planes: 2 } });
    w.workers[0].reply({ type: "done", id, result: { groups: [], proposed: {} } });
    await expect(first).resolves.toEqual({ groups: [], proposed: {} });
    expect(heard).toEqual(["assignment"]);
    expect(w.sent.map((m) => m.type)).toEqual(["data", "run"]);
    // A second Start on the same columns sends no columns again.
    const second = runner.run(RUN, () => {});
    w.workers[0].reply({ type: "done", id: (w.sent[2] as { id: number }).id, result: { groups: [], proposed: {} } });
    await second;
    expect(w.sent.map((m) => m.type)).toEqual(["data", "run", "run"]);
    expect(w.workers).toHaveLength(1);
  });

  it("cancels a run by terminating the worker; the next Start sends the columns again", async () => {
    const w = standIn();
    const runner = createRefineRunner(w.create);
    runner.send("k1", DATA, []);
    const running = runner.run(RUN, () => {});
    runner.cancel();
    await expect(running).rejects.toBeInstanceOf(RefineCancelled);
    expect(w.workers[0].terminated).toBe(true);
    expect(runner.dataKey).toBeNull();
    runner.send("k1", DATA, []);
    expect(w.workers).toHaveLength(2);
  });

  it("reports a failed run", async () => {
    const w = standIn();
    const runner = createRefineRunner(w.create);
    runner.send("k1", DATA, []);
    const running = runner.run(RUN, () => {});
    w.workers[0].reply({ type: "failed", id: (w.sent[1] as { id: number }).id, message: "no column" });
    await expect(running).rejects.toThrow("no column");
  });

  it("runs on the main thread after a paint where there is no Worker, and can be cancelled before it starts", async () => {
    vi.useFakeTimers();
    try {
      const runner = createRefineRunner(null);
      runner.send("k1", DATA, []);
      const done = runner.run(RUN, () => {});
      vi.advanceTimersByTime(50);
      await expect(done).resolves.toEqual({ groups: [], proposed: {} });
      const cancelled = runner.run(RUN, () => {});
      runner.cancel();
      await expect(cancelled).rejects.toBeInstanceOf(RefineCancelled);
    } finally {
      vi.useRealTimers();
    }
  });
});
