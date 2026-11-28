import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bootAuthEagerly, captureOAuthRedirectHash } from './sync/auth';
import './index.css';
import App from './App';

// CRITICAL: Capture OAuth implicit redirect hash (#access_token=...) BEFORE <BrowserRouter> mounts
captureOAuthRedirectHash();
bootAuthEagerly();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
