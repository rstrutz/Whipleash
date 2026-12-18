/// <reference lib="webworker" />

import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
  type PrecacheEntry,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import {
  SHARE_HANDOFF_PREFIX,
  storeShareHandoff,
} from './utils/intake/shareHandoff';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

// Prompt-controlled SW activation (`registerType: 'prompt'` + PwaUpdateToast Reload)
self.addEventListener('message', (event) => {
  if (event.data && typeof event.data === 'object' && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Preserve SPA navigation fallback while keeping internal handoff paths excluded
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [new RegExp(`^${SHARE_HANDOFF_PREFIX.replace(/\//g, '\\/')}`)],
  }),
);

// Runtime Cache 1: Lazy pdf.js worker
registerRoute(
  ({ url }) => /\/pdf\.worker[^/]*\.mjs$/i.test(url.pathname),
  new CacheFirst({
    cacheName: 'whipleash-pdf-worker-v1',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 4,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  }),
);

// Runtime Cache 2: Lazy alphaTab engine & font assets (excluding sonivox.sf2)
registerRoute(
  ({ url }) => /^\/alphatab\/(?!.*\.sf2$)/i.test(url.pathname),
  new CacheFirst({
    cacheName: 'whipleash-alphatab-engine-v1',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 16,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  }),
);

// Runtime Cache 3: Stage 2 lazy soundfont (only fetched on explicit Play or Settings download)
registerRoute(
  ({ url }) => /^\/alphatab\/.*\.sf2$/i.test(url.pathname),
  new CacheFirst({
    cacheName: 'whipleash-soundfont-v1',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 2,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  }),
);

// Runtime Cache 4: Lazy Audio-to-Tab models, ORT runtime, and worker/engine chunks
// (strictly fetched on first "Transcribe selection" click; never precached on install)
registerRoute(
  ({ url }) => /^\/transcribe-models\//i.test(url.pathname),
  new CacheFirst({
    cacheName: 'whipleash-transcribe-v1',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 32,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  }),
);

// Intercept PWA Web Share Target POST (`multipart/form-data`) -> transient Cache API handoff -> 303 redirect
registerRoute(
  ({ url, request }) =>
    request.method === 'POST' && url.pathname === '/share-target',
  async ({ request }) => {
    try {
      const formData = await request.formData();
      const rawTitle = formData.get('title');
      const rawText = formData.get('text');
      const rawUrl = formData.get('url');

      const files: File[] = [];
      for (const fieldName of ['files', 'file', 'media']) {
        for (const entry of formData.getAll(fieldName)) {
          if (entry instanceof File && entry.size > 0) {
            files.push(entry);
          }
        }
      }

      const manifest = await storeShareHandoff(
        {
          title: typeof rawTitle === 'string' ? rawTitle : '',
          text: typeof rawText === 'string' ? rawText : '',
          url: typeof rawUrl === 'string' ? rawUrl : '',
          files,
        },
        {
          cacheStorage: caches,
          origin: self.location.origin,
        },
      );

      return Response.redirect(
        `/share-target?incoming=${encodeURIComponent(manifest.id)}`,
        303,
      );
    } catch {
      return Response.redirect('/share-target?error=handoff', 303);
    }
  },
  'POST',
);
