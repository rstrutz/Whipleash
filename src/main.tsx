import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { captureOAuthCallback } from './sync/oauthCallback';
import './index.css';
import App from './App';

const STANDALONE_ZERO_DEXIE_PATHS = new Set(['/privacy', '/terms', '/audio-to-tab']);
const currentPath =
  typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/';

// Standalone routes (/privacy, /terms, /audio-to-tab) must remain 100% zero-Dexie on cold visit
if (!STANDALONE_ZERO_DEXIE_PATHS.has(currentPath)) {
  // CRITICAL: Capture Dropbox PKCE (?code=...) & Google implicit (#access_token=...) callbacks
  // BEFORE <BrowserRouter> mounts, stripping sensitive params cleanly via history.replaceState.
  captureOAuthCallback();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
