import { useMemo } from 'react';

import { useApp } from '../app/store';
import { type MediaService, mediaServiceFor } from './mediaService';

/** The review image service of the current session (null without a session). */
export function useMediaService(): MediaService | null {
  const session = useApp((s) => s.session);
  const track = useApp((s) => s.trackResource);
  return useMemo(
    () => (session === null ? null : mediaServiceFor(session, track)),
    [session, track],
  );
}
