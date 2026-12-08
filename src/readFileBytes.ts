/** Bytes read from a file at a time. */
export const FILE_READ_SLICE_BYTES = 256 * 1024 * 1024;

/**
 * A file's bytes, read in slices into one buffer of the file's size.
 *
 * Blob.arrayBuffer() reads a file whole, and Chrome refuses that for a file of about 2 GiB or
 * more, with a message about permissions; a slice of any file reads. The bytes are the same, in a
 * buffer of exactly the file's length, which parseFcs reads without copying. A read that fails
 * says the file's size.
 */
export async function readFileBytes(file: Blob, sliceBytes = FILE_READ_SLICE_BYTES): Promise<Uint8Array<ArrayBuffer>> {
  const size = file.size;
  try {
    const bytes = new Uint8Array(size);
    for (let at = 0; at < size; at += sliceBytes) {
      const end = Math.min(size, at + sliceBytes);
      const slice = new Uint8Array(await file.slice(at, end).arrayBuffer());
      if (slice.length !== end - at) throw new Error("the file changed while it was being read");
      bytes.set(slice, at);
    }
    return bytes;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `could not read the file's ${size.toLocaleString("en-US")} bytes (${(size / 1e9).toFixed(2)} GB): ${reason}`,
    );
  }
}
