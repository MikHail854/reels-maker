/** Trim a local video in seconds. Only the encoded MP4 is buffered in memory. */
export async function exportClip(
  file: File,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<Blob> {
  signal.throwIfAborted();
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new RangeError('Invalid clip interval');
  }
  const { ALL_FORMATS, BlobSource, Input, Conversion, Output, Mp4OutputFormat, BufferTarget } =
    await import('mediabunny');
  signal.throwIfAborted();
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    if (!(await input.getPrimaryVideoTrack())) throw new Error('Missing video track');
    signal.throwIfAborted();
    const target = new BufferTarget();
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat(), target }),
      tracks: 'primary',
      trim: { start, end },
      video: { codec: 'avc', forceTranscode: true },
      audio: { codec: 'aac', forceTranscode: true },
      tags: {},
    });
    signal.throwIfAborted();
    if (!conversion.isValid || conversion.discardedTracks.length > 0) {
      throw new Error('Unsupported clip conversion');
    }
    const cancel = () => {
      void conversion.cancel().catch(() => undefined);
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await conversion.execute();
    } finally {
      signal.removeEventListener('abort', cancel);
      signal.throwIfAborted();
    }
    if (!target.buffer) throw new Error('Missing encoded clip');
    return new Blob([target.buffer], { type: 'video/mp4' });
  } finally {
    input.dispose();
  }
}
