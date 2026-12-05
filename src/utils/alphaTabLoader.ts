export type AlphaTabModule = typeof import('@coderline/alphatab/core');

export const ALPHATAB_CORE_URL = '/alphatab/alphaTab.core.min.mjs';
export const ALPHATAB_WORKER_URL = '/alphatab/alphaTab.worker.mjs';
export const ALPHATAB_WORKLET_URL = '/alphatab/alphaTab.worklet.mjs';
export const ALPHATAB_FONT_DIR = '/alphatab/font/';

let loaderPromise: Promise<AlphaTabModule> | null = null;
let initialized = false;

/**
 * Stage 1 lazy loader for alphaTab's pre-built self-hosted ESM core
 * (`/alphatab/alphaTab.core.min.mjs`).
 *
 * Loading the exact same `/alphatab/alphaTab.core.min.mjs` asset used by
 * `alphaTab.worker.mjs` and `alphaTab.worklet.mjs` eliminates bundling a
 * duplicate ~1.31 MB Vite chunk, keeps alphaTab completely out of the initial
 * bundle and Workbox precache, and lets main thread + worker + worklet share
 * one cached module inside `whipleash-alphatab-engine-v1`.
 */
export function loadAlphaTab(): Promise<AlphaTabModule> {
  if (!loaderPromise) {
    const coreHref =
      typeof window !== 'undefined'
        ? new URL(ALPHATAB_CORE_URL, window.location.origin).href
        : ALPHATAB_CORE_URL;

    loaderPromise = (import(/* @vite-ignore */ coreHref) as Promise<AlphaTabModule>)
      .then((mod) => {
        if (!initialized && typeof window !== 'undefined') {
          initialized = true;
          mod.Environment.initializeMain(
            () => new Worker(ALPHATAB_WORKER_URL, { type: 'module' }),
            (context) => context.audioWorklet.addModule(ALPHATAB_WORKLET_URL),
          );
        }
        return mod;
      })
      .catch((err) => {
        loaderPromise = null;
        throw err;
      });
  }
  return loaderPromise;
}
