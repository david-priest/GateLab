/**
 * One write queue per save destination (the open workspace file, the lab Drive, the hosted SCE),
 * with the edit-revision bookkeeping and the blocked state each destination keeps.
 *
 * Writes to one destination run one behind another: a Save made while an autosave is still writing
 * waits for it, so the earlier write never lands over the later one. A rejected write does not stop
 * the next.
 *
 * The queue builds the workspace a save writes and reads the edit revision in the same step, when
 * the save is asked for, and hands both to the write once the writes before it have settled. The
 * revision a destination records as written is therefore the revision of what it wrote, however
 * long the write waited, and an edit made while it waited stays unsaved (PERS-2, PERS-4, PERS-6).
 *
 * The queue also holds why the destination is blocked, if it is, checked when the write starts:
 * while blocked an autosave is refused, and an explicit save goes ahead only if the caller's
 * `confirm` agrees, which lets the block go (HOST-1). An explicit save given no `confirm` goes ahead
 * and leaves the block for the caller to let go.
 *
 * See "GateLab — splitting App.tsx, plan (2026-12-15)", PRs 1 and 2.
 */
export type SaveKind = "autosave" | "explicit";

/** A write the queue refused because its destination is blocked. */
export class SaveBlockedError<B = unknown> extends Error {
  readonly blocked: B;
  constructor(blocked: B, message: string) {
    super(message);
    this.name = "SaveBlockedError";
    this.blocked = blocked;
  }
}

/**
 * Runs `build` now and keeps the outcome for later: calling the result returns what was built, or
 * throws what `build` threw. For a save whose write first checks other things (a target, a sign-in,
 * an open under way): it builds with the revision in one step, and a build that failed still fails
 * where the write used to build, after those checks.
 */
export function buildNow<W>(build: () => W): () => W {
  try {
    const built = build();
    return () => built;
  } catch (cause) {
    return () => {
      throw cause;
    };
  }
}

export interface EnqueueOptions<T, B> {
  /**
   * For an explicit save while the destination is blocked: true to go ahead, which lets the block go.
   * Without it an explicit save goes ahead and the block stays.
   */
  confirm?: (blocked: B) => boolean;
  /** The message of the error a refused write rejects with. */
  refusal?: (blocked: B) => string;
  /**
   * For an autosave when the destination already holds the revision it would write: the value
   * returned instead of writing. Without it the autosave writes anyway.
   */
  alreadySaved?: () => T;
}

export interface SaveQueue<B = string> {
  /**
   * Builds the workspace with `build` and reads the edit revision now, then runs `write` with both
   * once every write queued before it has settled, and returns its result. A build that throws
   * rejects the save and queues nothing.
   */
  enqueue<W, T>(
    kind: SaveKind,
    build: () => W,
    write: (built: W, revision: number) => Promise<T>,
    options?: EnqueueOptions<T, B>,
  ): Promise<T>;
  /** The edit revision last recorded as written to this destination; -1 when none. */
  readonly savedRevision: number;
  /** Records `revision` as the one this destination holds. */
  recordSaved(revision: number): void;
  /** Forgets the revision written, for another workspace or another target. */
  forgetSaved(): void;
  /** No edit has been made since `revision`. */
  isCurrent(revision: number): boolean;
  /** The destination holds the current edit revision. */
  savedIsCurrent(): boolean;
  /** Why the destination is blocked, or null. */
  readonly blocked: B | null;
  block(reason: B): void;
  unblock(): void;
}

export interface SaveQueueOptions {
  /** The workspace's current edit revision, read when asked. */
  currentRevision: () => number;
}

export function createSaveQueue<B = string>({ currentRevision }: SaveQueueOptions): SaveQueue<B> {
  let chain: Promise<unknown> = Promise.resolve();
  let savedRevision = -1;
  let blocked: B | null = null;
  const refuse = (reason: B, refusal?: (blocked: B) => string): never => {
    throw new SaveBlockedError(reason, refusal ? refusal(reason) : "Not saved: saving here is blocked.");
  };
  return {
    enqueue<W, T>(
      kind: SaveKind,
      build: () => W,
      write: (built: W, revision: number) => Promise<T>,
      options: EnqueueOptions<T, B> = {},
    ): Promise<T> {
      let built: W;
      let revision: number;
      try {
        // One step: what is written and the revision it holds.
        revision = currentRevision();
        built = build();
      } catch (cause) {
        return Promise.reject(cause);
      }
      const run = chain.then(() => {
        if (blocked !== null) {
          const reason = blocked;
          if (kind === "autosave") refuse(reason, options.refusal);
          if (options.confirm) {
            if (!options.confirm(reason)) refuse(reason, options.refusal);
            blocked = null;
          }
        }
        if (kind === "autosave" && options.alreadySaved && savedRevision >= revision) {
          return options.alreadySaved();
        }
        return write(built, revision);
      });
      chain = run.catch(() => undefined);
      return run;
    },
    get savedRevision() {
      return savedRevision;
    },
    recordSaved(revision: number) {
      savedRevision = revision;
    },
    forgetSaved() {
      savedRevision = -1;
    },
    isCurrent(revision: number) {
      return currentRevision() === revision;
    },
    savedIsCurrent() {
      return savedRevision === currentRevision();
    },
    get blocked() {
      return blocked;
    },
    block(reason: B) {
      blocked = reason;
    },
    unblock() {
      blocked = null;
    },
  };
}
