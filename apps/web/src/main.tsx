import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { appStore } from './app/store';
import { browserThemeEnv, initTheme } from './app/theme';
import { type DebugTarget, installDebugHook } from './debug/debugMode';
import { Root } from './Root';
import './index.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root is missing in index.html');
}

// prd 3.22.2: a stored theme choice is applied before the first render (the CSS media-query
// default needs no script, so the default case never flashes).
initTheme(browserThemeEnv());

// prd 3.14.2: `window.__tripPackDebug` exists only with `?debug=1`.
installDebugHook(window as DebugTarget, window.location.search, () => appStore.getState().session);

// Errors caught by the screen boundary are logged once, with an id, by the store (prd §4).
createRoot(rootElement, { onCaughtError: () => undefined }).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
