import { isAppError } from '@trip-pack/core';
import { makeZip } from 'client-zip';

import { type EntryWrittenCallback, type ExportEntries, toAsync } from './entries';
import { exportFailed, throwIfAborted, toExportError } from './errors';

/** Options of {@link writeZip}. */
export type WriteZipOptions = {
  readonly signal: AbortSignal;
  readonly onEntryWritten?: EntryWrittenCallback;
};

/** MIME type of the produced archive. */
export const ZIP_MIME_TYPE = 'application/zip';

type Failure = { readonly error: unknown; readonly path?: string };

/**
 * The bytes of `data` as a stream that reports its read error to `onError` before propagating it:
 * `Response.blob()` replaces the original error with a generic `TypeError`, so without this an
 * unreadable original (`NotReadableError`) could not be told apart from a failing archive.
 */
function tapErrors(data: Blob, onError: (error: unknown) => void): ReadableStream<Uint8Array> {
  const reader = data.stream().getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        onError(error);
        throw error;
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/**
 * Streams `entries` into one ZIP Blob (prd 2.4, prd 3.12.1): every file is **stored** (JPEGs are
 * already compressed), under `<rootName>/<path>` with UTF-8 names. Entries are pulled one at a time
 * (client-zip streams each file's data), so nothing is buffered beyond the browser's Blob store.
 *
 * @throws AppError `E_CANCELLED` (signal), `E_EXPORT_FAILED` (write failure), or the error an entry
 *   producer raised (e.g. a renderer failure)
 */
export async function writeZip(
  entries: ExportEntries,
  rootName: string,
  options: WriteZipOptions,
): Promise<Blob> {
  const { signal, onEntryWritten } = options;
  let failure: Failure | null = null;
  const fail = (value: Failure): void => {
    failure ??= value;
  };

  async function* files() {
    try {
      for await (const entry of toAsync(entries)) {
        throwIfAborted(signal);
        const path = entry.path.join('/');
        yield {
          name: `${rootName}/${path}`,
          input: tapErrors(entry.data, (error) => fail({ error, path })),
          size: entry.data.size,
          // A `File` entry keeps its modification time when unpacked; rendered slides get "now".
          lastModified: entry.data instanceof File ? new Date(entry.data.lastModified) : new Date(),
          compress: false,
        };
        // Resumed when client-zip asks for the next file: this one is fully in the stream.
        onEntryWritten?.(entry);
      }
      throwIfAborted(signal);
    } catch (error) {
      fail({ error });
      throw error;
    }
  }

  try {
    throwIfAborted(signal);
    const blob = await new Response(makeZip(files(), { compress: false })).blob();
    throwIfAborted(signal);
    return new Blob([blob], { type: ZIP_MIME_TYPE });
  } catch (error) {
    const first = failure as Failure | null;
    if (first !== null) {
      const details = first.path === undefined ? {} : { path: first.path };
      throw toExportError(first.error, signal, { target: 'zip', ...details });
    }
    if (signal.aborted || isAppError(error) || error instanceof DOMException) {
      throw toExportError(error, signal, { target: 'zip' });
    }
    // The archive stream itself failed (e.g. the Blob store is out of space).
    throw exportFailed('write_failed', 'ZIP could not be written', { target: 'zip' }, error);
  }
}
