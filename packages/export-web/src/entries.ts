/**
 * One output file: `path` = segments relative to the `<TripName>` folder
 * (e.g. `['carousels', '01_Рим', '01.jpg']`); `data` = JPEG blob or the original `File` (streamed,
 * never read whole).
 */
export type ExportEntry = {
  readonly path: ReadonlyArray<string>;
  readonly data: Blob;
};

/** Export progress (prd 3.12.3): output files done / total. */
export type ExportProgress = {
  readonly done: number;
  readonly total: number;
};

/** Async or sync stream of output files. */
export type ExportEntries = AsyncIterable<ExportEntry> | Iterable<ExportEntry>;

/** Called after each output file is written. */
export type EntryWrittenCallback = (entry: ExportEntry) => void;

/** Iterates sync or async {@link ExportEntries} as one async stream. */
export async function* toAsync(entries: ExportEntries): AsyncGenerator<ExportEntry> {
  yield* entries;
}
