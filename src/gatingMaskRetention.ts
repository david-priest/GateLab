// gatingMaskRetention.ts -- population masks of a gating result, held apart from the result so a
// superseded result does not keep them.
//
// A gating result (store.ts GatingDerived) carries one n-event Uint8Array per population: about
// 300 MB for a 99-population tree over 3.2 million events. The app keeps results in React memos,
// and every closure an App render creates shares that render's scope, so a callback or listener
// kept from an older render (a useCallback with unchanged dependencies, a key listener, an
// effect's cleanup) keeps that render's results, and through the older callbacks it holds, older
// renders' results too. Each gate move made a new result, and 20 moves left several superseded
// results reachable: 1.5-1.8 GB more ArrayBuffers after 20 drags on a 3.2M-event file, never given
// back.
//
// Here the result holds its masks only through this module. The newest result of each (scope,
// sample, tree) keeps its masks; an older one keeps them while it is still read, and gives them up
// GRACE_MS after its last read. A result whose masks were given up and is read again rebuilds them
// from what it kept (its gate masks and its tree), with the same function and the same inputs, so
// the masks are the same bytes.

import type { MaskMap } from "./engine/populations";

/** How long a superseded result keeps its masks after its last read. */
export const SUPERSEDED_MASKS_GRACE_MS = 2000;

interface Slot {
  masks: MaskMap | null;
  rebuild: () => MaskMap;
  lastRead: number;
  /** The (scope, sample, tree) this result is a version of. */
  family: Map<string, object>;
  familyKey: string;
  timer: ReturnType<typeof setTimeout> | null;
}

const slots = new WeakMap<object, Slot>();
const families = new WeakMap<object, WeakMap<object, Map<string, object>>>();

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

function familyOf(scope: object, owner: object): Map<string, object> {
  let byOwner = families.get(scope);
  if (!byOwner) families.set(scope, (byOwner = new WeakMap()));
  let family = byOwner.get(owner);
  if (!family) byOwner.set(owner, (family = new Map()));
  return family;
}

function isNewest(result: object, slot: Slot): boolean {
  return slot.family.get(slot.familyKey) === result;
}

function scheduleRelease(result: object, slot: Slot, delay = SUPERSEDED_MASKS_GRACE_MS): void {
  if (slot.timer !== null || slot.masks === null || isNewest(result, slot)) return;
  slot.timer = setTimeout(() => {
    slot.timer = null;
    if (slot.masks === null || isNewest(result, slot)) return;
    const idle = now() - slot.lastRead;
    if (idle >= SUPERSEDED_MASKS_GRACE_MS) slot.masks = null;
    else scheduleRelease(result, slot, SUPERSEDED_MASKS_GRACE_MS - idle);
  }, delay);
  // A pending release never keeps a Node process (headless, tests) alive.
  (slot.timer as { unref?: () => void }).unref?.();
}

/**
 * `base` with a `masks` property read through this module, registered as the newest version of
 * (`scope`, `owner`, `familyKey`); the version it replaces gives up its masks once unread for
 * SUPERSEDED_MASKS_GRACE_MS. `rebuild` must return the same masks from inputs it keeps; it must
 * not close over anything large it would keep alive (the point is that the result is small).
 */
export function withRetainedMasks<T extends { masks: MaskMap }>(
  base: Omit<T, "masks">,
  masks: MaskMap,
  rebuild: () => MaskMap,
  scope: object,
  owner: object,
  familyKey: string,
): T {
  const result = { ...base } as T;
  const family = familyOf(scope, owner);
  const slot: Slot = { masks, rebuild, lastRead: now(), family, familyKey, timer: null };
  Object.defineProperty(result, "masks", {
    enumerable: true,
    configurable: false,
    get(): MaskMap {
      slot.lastRead = now();
      if (slot.masks === null) {
        slot.masks = slot.rebuild();
        scheduleRelease(result, slot);
      }
      return slot.masks;
    },
  });
  slots.set(result, slot);
  const previous = family.get(familyKey);
  family.set(familyKey, result);
  const previousSlot = previous ? slots.get(previous) : undefined;
  if (previous && previousSlot) scheduleRelease(previous, previousSlot);
  return result;
}

/**
 * `base` with `patch` laid over it, keeping a `masks` read through this module unread: a spread
 * would read the masks and hold them in the copy.
 */
export function overMasks<T extends object>(base: T, patch: Partial<T>): T {
  const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(base)) as T;
  for (const [key, value] of Object.entries(patch)) {
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** The newest result registered for (`scope`, `owner`, `familyKey`), if any. */
export function newestResult<T extends object>(scope: object, owner: object, familyKey: string): T | undefined {
  return families.get(scope)?.get(owner)?.get(familyKey) as T | undefined;
}

/** Whether a result currently holds its masks (false once given up). For tests. */
export function holdsMasks(result: object): boolean {
  const slot = slots.get(result);
  return slot ? slot.masks !== null : true;
}
