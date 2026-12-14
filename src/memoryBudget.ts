/**
 * How much memory the events of the open files take, and a warning before a load or a
 * compensation would take the page past a fixed budget.
 *
 * Event values are held in ArrayBuffers, which a Chrome tab can allocate up to about 15.75 GiB of
 * in all (measured 2026-12-14; the page's workers share it). Past that an allocation fails with
 * "RangeError: Array buffer allocation failed", and well before it a computer short of memory can
 * discard or kill the tab, which then reloads empty. Neither `navigator.deviceMemory` (capped at
 * 8 and rounded) nor `performance.memory.jsHeapSizeLimit` (the JavaScript heap, which ArrayBuffers
 * are not counted against) bounds this, so the budget is fixed.
 *
 * MEMORY_BUDGET_BYTES is 8 GiB, half the per-tab ceiling: the estimate counts event values only,
 * at four bytes each, and the page also holds population masks, plot payloads and the transient
 * copies a load or a compensation makes while it runs; 8 GiB leaves those room, and it is what a
 * laptop of 16 GB can give one tab beside the system and the browser.
 */
export const MEMORY_BUDGET_BYTES = 8 * 1024 ** 3;

/** Bytes of one event value: a float32. */
export const BYTES_PER_VALUE = 4;

/** One open file's events, as the estimate counts them. */
export interface EventLoad {
  readonly events: number;
  readonly channels: number;
  /** Channels holding a compensated layer beside the values read (0 for none). */
  readonly compensatedChannels?: number;
  /** Bytes of the file kept whole beside its values (an FCS file's bytes), 0 for none. */
  readonly keptBytes?: number;
}

/**
 * What the open files hold: each channel's values as read and its display copy (every channel
 * viewed is kept transformed for drawing), each compensated channel's values and display copy,
 * and any file kept whole beside its values.
 */
export function residentBytes(loads: readonly EventLoad[]): number {
  return loads.reduce((sum, { events, channels, compensatedChannels = 0, keptBytes = 0 }) =>
    sum + events * BYTES_PER_VALUE * (2 * channels + 2 * compensatedChannels) + keptBytes, 0);
}

/**
 * What loading files adds at most: what they will hold (residentBytes), and while the largest is
 * read, its file's bytes where they are not kept (`fileBytes`, else its values' size).
 */
export function loadBytes(files: readonly (EventLoad & { fileBytes?: number })[]): number {
  const largestRead = files.reduce((max, { events, channels, fileBytes, keptBytes = 0 }) =>
    Math.max(max, (fileBytes ?? events * channels * BYTES_PER_VALUE) - keptBytes), 0);
  return residentBytes(files) + largestRead;
}

/** What compensating files adds: for each compensated channel, its values and their display copy. */
export function compensationBytes(files: readonly EventLoad[]): number {
  return files.reduce((sum, { events, compensatedChannels = 0 }) =>
    sum + events * BYTES_PER_VALUE * 2 * compensatedChannels, 0);
}

/** A size as the warning states it: "9.6 GB". */
export function formatGigabytes(bytes: number): string {
  return `${(bytes / 1e9).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`;
}

/**
 * The warning for an operation that needs `needed` bytes beside `resident`, or null within the
 * budget. `what` names the operation ("Loading these 3 files"); `remedy` says what to do instead.
 */
export function memoryWarning(what: string, needed: number, resident: number, remedy: string): string | null {
  if (needed + resident <= MEMORY_BUDGET_BYTES) return null;
  return `${what} needs about ${formatGigabytes(needed)} of memory for event values` +
    // Open files are named once they round to 0.1 GB or more: "0.0 GB" says nothing.
    (resident >= 5e7 ? `, beside the ${formatGigabytes(resident)} the open files hold` : "") +
    `. That is more than the ${formatGigabytes(MEMORY_BUDGET_BYTES)} GateLab keeps one browser tab within: ` +
    "past it the browser can refuse the memory or close the tab, and work not saved is lost. " +
    `${remedy}`;
}

/** Whether an error is the browser refusing memory for event values. */
export function isAllocationFailure(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return (cause instanceof RangeError || /RangeError/.test(message)) &&
    /allocation failed|Array buffer allocation|Invalid (typed )?array (buffer )?length|out of memory/i.test(message);
}

/**
 * What to say when the browser refused memory for `what` ("D1.fcs: 3,192,493 events of 77
 * channels"): what became of the operation (`outcome`), and what to do.
 */
export function allocationFailureMessage(what: string, outcome: string, remedy: string): string {
  return `The browser could not give GateLab the memory for ${what}. ${outcome} ${remedy}`;
}
