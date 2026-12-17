import { useSyncExternalStore } from 'react';

import type { LegalPageId } from './i18n/legalRu';

const PARAM = 'page';

/** Address of a legal page; stable, it is meant to be linked from outside. */
export function legalPageHref(page: LegalPageId): string {
  return `${import.meta.env.BASE_URL}?${PARAM}=${page}`;
}

/** Legal page named by the query string (`location.search`); `null` = the app itself. */
export function legalPageOf(search: string): LegalPageId | null {
  const page = new URLSearchParams(search).get(PARAM);
  return page === 'privacy' || page === 'terms' ? page : null;
}

/** `history.state` of an entry pushed by {@link openLegalPage}: going back returns to the app. */
type LegalState = { readonly tripPackLegal: true };

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    removeEventListener('popstate', listener);
  };
}

/** The legal page of the current address; `null` = show the app. */
export function useLegalPage(): LegalPageId | null {
  return useSyncExternalStore(subscribe, () => legalPageOf(location.search));
}

/** Opens a legal page in this tab without a reload, so the store (an analysed trip) survives. */
export function openLegalPage(page: LegalPageId): void {
  if (legalPageOf(location.search) === null) {
    const state: LegalState = { tripPackLegal: true };
    history.pushState(state, '', legalPageHref(page));
  } else {
    // From one legal page to the other: one step back still leaves them.
    history.replaceState(history.state, '', legalPageHref(page));
  }
  notify();
  scrollTo(0, 0);
}

/** Returns to the app: the screen it was opened from, or the start page for a direct visit. */
export function closeLegalPage(): void {
  if ((history.state as Partial<LegalState> | null)?.tripPackLegal === true) {
    history.back();
    return;
  }
  history.replaceState(null, '', import.meta.env.BASE_URL);
  notify();
}
