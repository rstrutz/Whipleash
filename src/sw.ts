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

// Automatically evict legacy v1 transcription cache on SW activation
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith('whipleash-transcribe-v') && k !== 'whipleash-transcribe-v2')
          .map((k) => caches.delete(k)),
      ),
    ),
  );
});

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

const appShellHandler = createHandlerBoundToURL('/index.html');

// Per-route cross-origin isolation STRICTLY on /audio-to-tab ONLY (online & offline PWA reload,
// including ?fromSong=&block=&start=&end= query handoffs). Registered before NavigationRoute.
registerRoute(
  ({ request, url }) =>
    request.mode === 'navigate' && /^\/audio-to-tab\/?$/.test(url.pathname),
  async (options) => {
    const baseResponse = await appShellHandler(options);
    const headers = new Headers(baseResponse.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(baseResponse.body, {
      status: baseResponse.status,
      statusText: baseResponse.statusText,
      headers,
    });
  },
);

// Preserve SPA navigation fallback while keeping internal handoff paths & isolated /audio-to-tab excluded
// (Note: Workbox NavigationRoute tests denylist against `url.pathname + url.search`)
registerRoute(
  new NavigationRoute(appShellHandler, {
    denylist: [
      new RegExp(`^${SHARE_HANDOFF_PREFIX.replace(/\//g, '\\/')}`),
      /^\/audio-to-tab(?:\/|\?|$)/,
    ],
  }),
);

// Reject SPA fallback `text/html` documents from ever entering or serving out of
// non-navigation runtime caches (pdf.worker, alphaTab engine, soundfont, transcribe-models).
// Prevents Cloudflare Pages `/* /index.html 200` from poisoning deleted hashed JS/worker URLs.
const isHtmlContentType = (response: Response): boolean =>
  /\btext\/html\b/i.test(response.headers.get('Content-Type') ?? '');

const rejectHtmlResponsePlugin = {
  async cacheWillUpdate({ response }: { response: Response }): Promise<Response | null> {
    if (!response || isHtmlContentType(response)) {
      return null;
    }
    return response;
  },
  async cachedResponseWillBeUsed({
    cachedResponse,
  }: {
    cachedResponse?: Response;
  }): Promise<Response | undefined> {
    if (!cachedResponse || isHtmlContentType(cachedResponse)) {
      return undefined;
    }
    return cachedResponse;
  },
};

// Upgrade cached dedicated worker scripts with COEP: require-corp and strip Vary
// so same-origin pthread `new Worker()` requests (no Origin) and module `import()`
// requests (with Origin) always share the same offline Cache Storage entry.
const ensureWorkerCoepPlugin = {
  async cacheWillUpdate({
    request,
    response,
  }: {
    request: Request;
    response: Response;
  }): Promise<Response | null> {
    if (!response || response.status !== 200) return response;
    const pathname = new URL(request.url).pathname;
    const isWorkerAsset =
      /^\/transcribe-models\//i.test(pathname) ||
      /^\/alphatab\/alphaTab\.worker\.mjs$/i.test(pathname);
    if (!isWorkerAsset) return response;
    const headers = new Headers(response.headers);
    headers.delete('Vary');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
  async cachedResponseWillBeUsed({
    request,
    cachedResponse,
  }: {
    request: Request;
    cachedResponse?: Response;
  }): Promise<Response | undefined> {
    if (!cachedResponse) return cachedResponse;
    const pathname = new URL(request.url).pathname;
    const isWorkerAsset =
      /^\/transcribe-models\//i.test(pathname) ||
      /^\/alphatab\/alphaTab\.worker\.mjs$/i.test(pathname);
    if (
      !isWorkerAsset ||
      (cachedResponse.headers.get('Cross-Origin-Embedder-Policy') === 'require-corp' &&
        !cachedResponse.headers.has('Vary'))
    ) {
      return cachedResponse;
    }
    const headers = new Headers(cachedResponse.headers);
    headers.delete('Vary');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(cachedResponse.body, {
      status: cachedResponse.status,
      statusText: cachedResponse.statusText,
      headers,
    });
  },
};

// Runtime Cache 1: Lazy pdf.js worker
registerRoute(
  ({ url }) => /\/pdf\.worker[^/]*\.mjs$/i.test(url.pathname),
  new CacheFirst({
    cacheName: 'whipleash-pdf-worker-v1',
    matchOptions: { ignoreVary: true },
    plugins: [
      rejectHtmlResponsePlugin,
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
    matchOptions: { ignoreVary: true },
    plugins: [
      rejectHtmlResponsePlugin,
      ensureWorkerCoepPlugin,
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
    matchOptions: { ignoreVary: true },
    plugins: [
      rejectHtmlResponsePlugin,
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

// Runtime Cache 4: Lazy Audio-to-Tab ORT JS glue and worker/engine chunks
// (strictly fetched on first "Transcribe selection" click; never precached on install;
// R2 .onnx weights & .wasm binaries are fetched/verified directly into whipleash-transcribe-v2)
registerRoute(
  ({ url }) => /^\/transcribe-models\//i.test(url.pathname),
  new CacheFirst({
    cacheName: 'whipleash-transcribe-v2',
    matchOptions: { ignoreVary: true },
    plugins: [
      rejectHtmlResponsePlugin,
      ensureWorkerCoepPlugin,
      new ExpirationPlugin({
        maxEntries: 64,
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
