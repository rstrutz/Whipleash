import fs from 'node:fs';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

function publicUrlMetaPlugin(publicUrl: string): Plugin {
  const normalized = publicUrl.replace(/\/+$/, '');
  return {
    name: 'whipleash-public-url-meta',
    transformIndexHtml(html) {
      return html.replace(/%PUBLIC_URL%/g, normalized);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const publicUrl = (env.VITE_PUBLIC_URL || 'https://whipleash.app').trim();

  return {
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('@coderline/alphatab')) {
              return 'alphatab';
            }
            return undefined;
          },
          chunkFileNames(chunkInfo) {
            if (chunkInfo.name === 'alphatab') {
              return 'alphatab/alphatab-[hash].js';
            }
            return 'assets/[name]-[hash].js';
          },
        },
      },
    },
    plugins: [
      publicUrlMetaPlugin(publicUrl),
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeManifestIcons: false,
        manifest: {
          name: 'Whipleash',
          short_name: 'Whipleash',
          description: 'Offline-first songbook, score reader, and setlist manager for musicians',
          categories: ['music', 'utilities', 'productivity'],
          display: 'standalone',
          start_url: '/',
          scope: '/',
          background_color: '#0E0E11',
          theme_color: '#0E0E11',
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,woff2}'],
          globIgnores: [
            'alphatab/**',
            'demo-assets/**',
            'og-banner.png',
            '**/pdf.worker*.mjs',
          ],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          navigateFallback: '/index.html',
          cleanupOutdatedCaches: true,
          runtimeCaching: [
            {
              urlPattern: ({ url }) => /\/pdf\.worker[^/]*\.mjs$/i.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'whipleash-pdf-worker-v1',
                expiration: {
                  maxEntries: 4,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: ({ url }) => /^\/alphatab\/(?!.*\.sf2$)/i.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'whipleash-alphatab-engine-v1',
                expiration: {
                  maxEntries: 16,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: ({ url }) => /^\/alphatab\/.*\.sf2$/i.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'whipleash-soundfont-v1',
                expiration: {
                  maxEntries: 2,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
      }),
    ],
  };
});
