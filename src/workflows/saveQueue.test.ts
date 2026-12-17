import { describe, expect, it } from "vitest";
import { buildNow, createSaveQueue, SaveBlockedError } from "./saveQueue";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createSaveQueue", () => {
  it("starts a second write only after the first has settled", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    const order: string[] = [];
    const first = deferred();
    const a = queue.enqueue("explicit", () => null, async () => {
      order.push("first started");
      await first.promise;
      order.push("first done");
      return "a";
    });
    const b = queue.enqueue("explicit", () => null, async () => {
      order.push("second started");
      return "b";
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["first started"]);
    first.resolve();
    expect(await a).toBe("a");
    expect(await b).toBe("b");
    expect(order).toEqual(["first started", "first done", "second started"]);
  });

  it("runs the next write after a rejected one, and passes the rejection to its caller", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    const failed = queue.enqueue("explicit", () => null, async () => {
      throw new Error("refused");
    });
    const next = queue.enqueue("explicit", () => null, async () => "written");
    await expect(failed).rejects.toThrow("refused");
    await expect(next).resolves.toBe("written");
  });

  it("hands a write what was built and the revision read with it, however long it waited", async () => {
    // The workspace is a synthetic record of the population name at each revision.
    let revision = 1;
    let shown = "FIRST";
    const queue = createSaveQueue({ currentRevision: () => revision });
    const first = deferred();
    void queue.enqueue("autosave", () => shown, () => first.promise);
    // A Save asked for while the autosave writes, then an edit while it waits.
    shown = "SECOND";
    revision = 2;
    const save = queue.enqueue("explicit", () => shown, async (built, written) => ({ built, written }));
    shown = "THIRD";
    revision = 3;
    first.resolve();
    // The Save writes SECOND at revision 2: THIRD is not counted as saved.
    expect(await save).toEqual({ built: "SECOND", written: 2 });
    expect(queue.isCurrent(2)).toBe(false);
  });

  it("builds once per save, when it is asked for, and does not queue a build that throws", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    let builds = 0;
    const first = deferred();
    void queue.enqueue("explicit", () => ++builds, () => first.promise);
    void queue.enqueue("explicit", () => ++builds, async () => undefined);
    expect(builds).toBe(2);
    const broken = queue.enqueue("explicit", () => {
      throw new Error("not ready to save");
    }, async () => "written");
    await expect(broken).rejects.toThrow("not ready to save");
    first.resolve();
  });

  it("with buildNow, builds with the revision and reports a failed build where the write takes it", async () => {
    let revision = 1;
    const queue = createSaveQueue({ currentRevision: () => revision });
    let builds = 0;
    const steps: string[] = [];
    const save = queue.enqueue("autosave", () => buildNow(() => {
      builds++;
      throw new Error("not ready to save");
    }), async (built, at) => {
      // The write checks its target first, then takes what was built.
      steps.push(`checked at ${at}`);
      try {
        built();
      } catch (cause) {
        steps.push(`stopped: ${(cause as Error).message}`);
      }
      return "stopped";
    });
    revision = 2;
    expect(builds).toBe(1);
    await expect(save).resolves.toBe("stopped");
    expect(steps).toEqual(["checked at 1", "stopped: not ready to save"]);
    const fine = buildNow(() => "WORKSPACE");
    expect(fine()).toBe("WORKSPACE");
  });

  it("tells a write overtaken by an edit that it is no longer current", async () => {
    let revision = 4;
    const queue = createSaveQueue({ currentRevision: () => revision });
    const written = await queue.enqueue("explicit", () => null, async (_built, at) => {
      revision = 5;
      return at;
    });
    expect(written).toBe(4);
    expect(queue.isCurrent(written)).toBe(false);
  });

  it("records the revision written and forgets it", () => {
    let revision = 2;
    const queue = createSaveQueue({ currentRevision: () => revision });
    expect(queue.savedRevision).toBe(-1);
    expect(queue.savedIsCurrent()).toBe(false);
    queue.recordSaved(2);
    expect(queue.savedRevision).toBe(2);
    expect(queue.savedIsCurrent()).toBe(true);
    revision = 3;
    expect(queue.savedIsCurrent()).toBe(false);
    queue.forgetSaved();
    expect(queue.savedRevision).toBe(-1);
  });

  it("skips an autosave at a revision already written, and writes an explicit save", async () => {
    const revision = 3;
    const queue = createSaveQueue({ currentRevision: () => revision });
    queue.recordSaved(3);
    let writes = 0;
    const write = async () => {
      writes++;
      return "written";
    };
    await expect(queue.enqueue("autosave", () => null, write, { alreadySaved: () => "skipped" })).resolves.toBe("skipped");
    expect(writes).toBe(0);
    await expect(queue.enqueue("explicit", () => null, write, { alreadySaved: () => "skipped" })).resolves.toBe("written");
    expect(writes).toBe(1);
    // Without alreadySaved the autosave writes.
    await expect(queue.enqueue("autosave", () => null, write)).resolves.toBe("written");
    expect(writes).toBe(2);
  });

  it("skips an autosave queued behind a save that wrote its revision", async () => {
    const queue = createSaveQueue({ currentRevision: () => 7 });
    const save = queue.enqueue("explicit", () => null, async (_built, at) => {
      queue.recordSaved(at);
      return "saved";
    });
    const autosave = queue.enqueue("autosave", () => null, async () => "written", { alreadySaved: () => "skipped" });
    expect(await save).toBe("saved");
    expect(await autosave).toBe("skipped");
  });

  it("refuses an autosave while blocked, and lets the next write go on", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    queue.block("the saved workspace could not be restored");
    let wrote = false;
    const autosave = queue.enqueue("autosave", () => null, async () => {
      wrote = true;
    }, { refusal: (why) => `Not saved: ${why}` });
    await expect(autosave).rejects.toBeInstanceOf(SaveBlockedError);
    await expect(autosave).rejects.toThrow("Not saved: the saved workspace could not be restored");
    expect(wrote).toBe(false);
    expect(queue.blocked).toBe("the saved workspace could not be restored");
  });

  it("asks before an explicit save while blocked: a refusal writes nothing and keeps the block", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    queue.block("refused restore");
    const asked: string[] = [];
    let wrote = false;
    const save = queue.enqueue("explicit", () => null, async () => {
      wrote = true;
    }, { confirm: (why) => { asked.push(why); return false; } });
    await expect(save).rejects.toBeInstanceOf(SaveBlockedError);
    expect(asked).toEqual(["refused restore"]);
    expect(wrote).toBe(false);
    expect(queue.blocked).toBe("refused restore");
  });

  it("writes an explicit save the user confirms while blocked, and lets the block go", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    queue.block("refused restore");
    const save = queue.enqueue("explicit", () => null, async () => "written", { confirm: () => true });
    await expect(save).resolves.toBe("written");
    expect(queue.blocked).toBeNull();
    // Autosaves go on once the block is gone.
    await expect(queue.enqueue("autosave", () => null, async () => "autosaved")).resolves.toBe("autosaved");
  });

  it("writes an explicit save given no confirm while blocked, and leaves the block to the caller", async () => {
    const queue = createSaveQueue<{ reason: string }>({ currentRevision: () => 0 });
    const stop = { reason: "conflict" };
    queue.block(stop);
    await expect(queue.enqueue("explicit", () => null, async () => "written")).resolves.toBe("written");
    expect(queue.blocked).toBe(stop);
    queue.unblock();
    expect(queue.blocked).toBeNull();
  });

  it("checks the block when the write starts, not when it is queued", async () => {
    const queue = createSaveQueue({ currentRevision: () => 0 });
    const first = deferred();
    void queue.enqueue("explicit", () => null, () => first.promise);
    const autosave = queue.enqueue("autosave", () => null, async () => "written");
    queue.block("stopped while waiting");
    first.resolve();
    await expect(autosave).rejects.toBeInstanceOf(SaveBlockedError);
  });

  it("keeps separate queues apart", async () => {
    const local = createSaveQueue({ currentRevision: () => 0 });
    const drive = createSaveQueue({ currentRevision: () => 0 });
    const held = deferred();
    void local.enqueue("autosave", () => null, () => held.promise);
    local.block("blocked");
    let driveWrote = false;
    await drive.enqueue("autosave", () => null, async () => {
      driveWrote = true;
    });
    expect(driveWrote).toBe(true);
    held.resolve();
  });
});
