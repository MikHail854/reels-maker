import { type ComponentType, lazy } from 'react';

import { chunkLoadError } from './errorKinds';

/**
 * `React.lazy` over a screen module loader; a failed chunk load rejects with the tagged
 * `E_INTERNAL` of {@link chunkLoadError} (its restart reloads the page, see `App`).
 */
export function lazyScreen(load: () => Promise<ComponentType>) {
  return lazy(() =>
    load().then(
      (component) => ({ default: component }),
      (error: unknown) => {
        throw chunkLoadError(error);
      },
    ),
  );
}
