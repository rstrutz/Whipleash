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
    worker: {
      format: 'es',
      rollupOptions: {
        output: {
          entryFileNames: 'transcribe-models/[name]-[hash].js',
          chunkFileNames: 'transcribe-models/[name]-[hash].js',
          assetFileNames: 'transcribe-models/[name]-[hash][extname]',
        },
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('@coderline/alphatab')) {
              return 'alphatab';
            }
            const norm = id.replace(/\\/g, '/');
            if (
              norm.endsWith('/src/utils/alphaTabLoader.ts') ||
              norm.endsWith('/src/utils/soundfontCache.ts')
            ) {
              return 'soundfontCache';
            }
            return undefined;
          },
          chunkFileNames(chunkInfo) {
            if (chunkInfo.name === 'alphatab') {
              return 'alphatab/alphatab-[hash].js';
            }
            if (chunkInfo.name === 'runTranscription') {
              return 'transcribe-models/transcribe-engine-[hash].js';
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
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'prompt',
        includeManifestIcons: false,
        manifest: {
          name: 'Whipleash',
          short_name: 'Whipleash',
          description: 'Modular songbook for musicians and bands, from demos to gigs.',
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
          share_target: {
            action: '/share-target',
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              title: 'title',
              text: 'text',
              url: 'url',
              files: [
                {
                  name: 'files',
                  accept: [
                    'audio/*',
                    'application/pdf',
                    'image/jpeg',
                    'image/png',
                    'image/webp',
                    'image/gif',
                    'text/plain',
                    'text/markdown',
                    'application/octet-stream',
                    '.mp3',
                    '.m4a',
                    '.wav',
                    '.ogg',
                    '.flac',
                    '.aac',
                    '.pdf',
                    '.gp',
                    '.gp3',
                    '.gp4',
                    '.gp5',
                    '.gpx',
                    '.ptb',
                    '.mxl',
                    '.musicxml',
                    '.cho',
                    '.pro',
                    '.crd',
                    '.txt',
                    '.md',
                    '.jpg',
                    '.jpeg',
                    '.png',
                    '.webp',
                    '.gif',
                    '.whipleash',
                    '.zip',
                  ],
                },
              ],
            },
          },
        },
        injectManifest: {
          globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,woff2}'],
          globIgnores: [
            'alphatab/**',
            'demo-assets/**',
            'og-banner.png',
            '**/pdf.worker*.mjs',
            'transcribe-models/**',
            '**/*.onnx',
            '**/ort-wasm*',
          ],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        },
      }),
    ],
  };
});
