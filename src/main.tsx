import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { captureOAuthCallback } from './sync/oauthCallback';
import './index.css';
import App from './App';

const STANDALONE_LEGAL_PATHS = new Set(['/privacy', '/terms']);
const currentPath =
  typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/';

// Standalone legal pages (/privacy, /terms) must remain 100% zero-Dexie even in Private Browsing
if (!STANDALONE_LEGAL_PATHS.has(currentPath)) {
  // CRITICAL: Capture Dropbox PKCE (?code=...) & Google implicit (#access_token=...) callbacks
  // BEFORE <BrowserRouter> mounts, stripping sensitive params cleanly via history.replaceState.
  captureOAuthCallback();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
