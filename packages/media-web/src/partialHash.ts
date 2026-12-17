/**
 * Partial content hash for exact-duplicate detection (prd 3.1.4): SHA-256 over the first and the
 * last 64 KB of the file, read with `Blob.slice` (never the whole file, prd 3.13).
 * The decision (which copy is kept) is made in core `findExactDuplicates`.
 */
import { AppError } from '@trip-pack/core';

/** Bytes hashed at each end of the file. */
export const PARTIAL_HASH_CHUNK_BYTES = 64 * 1024; // prd 3.1.4

async function readEnds(file: Blob): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const tailStart = Math.max(0, file.size - PARTIAL_HASH_CHUNK_BYTES);
    const end = file.slice(tailStart).arrayBuffer();
    // Small files hash the same bytes twice, but only need one read.
    const [head, tail] = await Promise.all([
      tailStart === 0 ? end : file.slice(0, PARTIAL_HASH_CHUNK_BYTES).arrayBuffer(),
      end,
    ]);
    const out = new Uint8Array(head.byteLength + tail.byteLength);
    out.set(new Uint8Array(head), 0);
    out.set(new Uint8Array(tail), head.byteLength);
    return out;
  } catch (e) {
    // The file vanished or cannot be read (NotFoundError / NotReadableError).
    throw new AppError('E_DECODE_FAILED', 'File could not be read for hashing', { cause: e });
  }
}

/**
 * Hex SHA-256 of `head(64 KB) ‖ tail(64 KB)`. Files ≤ 64 KB hash their content twice (head and
 * tail overlap), which is fine because duplicates also have equal size.
 *
 * @throws AppError `E_DECODE_FAILED` when the file cannot be read; `E_INTERNAL` when hashing fails
 */
export async function headTailHash(file: Blob): Promise<string> {
  const bytes = await readEnds(file);
  let digest: Uint8Array;
  try {
    digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  } catch (e) {
    throw new AppError('E_INTERNAL', 'SHA-256 digest failed', { cause: e });
  }
  let hex = '';
  for (const b of digest) hex += b.toString(16).padStart(2, '0');
  return hex;
}
