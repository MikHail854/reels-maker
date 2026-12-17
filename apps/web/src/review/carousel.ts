export type ClipRange = Readonly<{
  start: number;
  end: number;
  target?: string;
  after?: number;
}>;

// A source belongs to the current import. Release its selection with the File.
const selections = new WeakMap<File, ClipRange>();

export function selectedClip(file: File) {
  return selections.get(file);
}

export function selectClip(file: File, range: ClipRange | undefined) {
  if (!range) {
    selections.delete(file);
    return;
  }
  const { start, end } = range;
  if (!(start >= 0 && end > start && end - start <= 60)) throw new RangeError();
  selections.set(file, { ...range });
}

export type Slide =
  | { kind: 'photo'; file: File }
  | { kind: 'video'; file: File; range: ClipRange };

/** Keep the caller's order. Pending videos without a selection are skipped. */
export function carouselSlides(sources: readonly { kind: 'photo' | 'video'; file: File }[]) {
  const slides: Slide[] = [];
  for (const source of sources) {
    const { file } = source;
    if (source.kind === 'photo') slides.push({ kind: 'photo', file });
    else {
      const range = selectedClip(file);
      if (range) slides.push({ kind: 'video', file, range });
    }
  }
  return slides;
}
