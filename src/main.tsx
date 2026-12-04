import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bootAuthEagerly, captureOAuthRedirectHash } from './sync/auth';
import './index.css';
import App from './App';

const STANDALONE_LEGAL_PATHS = new Set(['/privacy', '/terms']);
const currentPath =
  typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/';

// Standalone legal pages (/privacy, /terms) must remain 100% zero-Dexie even in Private Browsing
if (!STANDALONE_LEGAL_PATHS.has(currentPath)) {
  // CRITICAL: Capture OAuth implicit redirect hash (#access_token=...) BEFORE <BrowserRouter> mounts
  captureOAuthRedirectHash();
  bootAuthEagerly();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
