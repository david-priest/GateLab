import { readFileBytes } from "./readFileBytes";

/**
 * Where an open sample's FCS bytes are read from when something needs them again (an export, a
 * bundle, an upload, an identity check): the file on disk, as it was picked, dropped or found
 * through a handle, or, for bytes that exist nowhere on disk (a file inside a workspace bundle, a
 * data set cut out of a multi-data-set file, a file downloaded from the lab Drive), those bytes.
 *
 * A File is a reference the browser reads from disk, not a copy in the page's memory. Until
 * 2026-12 every sample also kept its file's bytes beside the parsed events, which doubled the
 * page's memory for its largest part: 0.92 GB on a file of 3.19 million events of 77 channels.
 */
export type FcsSource = File | Uint8Array;

/** The size of the file a source holds, without reading it. */
export function fcsSourceSize(source: FcsSource): number {
  return source instanceof Uint8Array ? source.byteLength : source.size;
}

/** A file kept by reference that can no longer be read as it was opened. */
export class FcsSourceUnreadableError extends Error {
  constructor(readonly fileName: string, reason: string) {
    super(
      `GateLab could not read ${fileName} again from disk (${reason}). GateLab keeps a reference to each FCS file ` +
        "rather than a second copy in memory, and this file has been moved, renamed, changed or deleted since it was opened. " +
        "Put it back where it was, unchanged, and try again, or open the file again.",
    );
    this.name = "FcsSourceUnreadableError";
  }
}

/**
 * The bytes of the file a sample was read from. Bytes held in memory are returned as they are; a
 * file on disk is read again, and a file that cannot be read, or reads to another size than it had
 * when it was opened, is refused by name rather than giving other bytes than the sample's.
 */
export async function readFcsSource(fileName: string, source: FcsSource): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  let bytes: Uint8Array;
  try {
    bytes = await readFileBytes(source);
  } catch (cause) {
    throw new FcsSourceUnreadableError(fileName, cause instanceof Error ? cause.message : String(cause));
  }
  if (bytes.byteLength !== source.size) {
    throw new FcsSourceUnreadableError(
      fileName,
      `it now holds ${bytes.byteLength.toLocaleString("en-US")} bytes, not the ${source.size.toLocaleString("en-US")} it was opened with`,
    );
  }
  return bytes;
}

/**
 * The bytes of several samples' files, read one after another, in order. A source shared by
 * several samples is read once and the same bytes given to each, as when they were kept.
 */
export async function readFcsSources<T extends { name: string; source: FcsSource | null }>(
  items: readonly T[],
): Promise<(Uint8Array | null)[]> {
  const read = new Map<FcsSource, Uint8Array>();
  const out: (Uint8Array | null)[] = [];
  for (const { name, source } of items) {
    if (!source) {
      out.push(null);
      continue;
    }
    let bytes = read.get(source);
    if (!bytes) {
      bytes = await readFcsSource(name, source);
      read.set(source, bytes);
    }
    out.push(bytes);
  }
  return out;
}

/**
 * A stand-in for `size` bytes where only their number is read: the export dialogs size a folder
 * or an upload from it while they are shown, before any file is read again from disk. It holds no
 * bytes; anything that writes or hashes a file is given the bytes read by readFcsSource instead.
 */
export function sizedStandIn(size: number): Uint8Array {
  return Object.freeze({ byteLength: size, length: size }) as unknown as Uint8Array;
}
