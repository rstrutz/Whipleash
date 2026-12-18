import { detectDeviceTier, type DeviceTierEnvironment } from './deviceTier';

// Plain-musician copy for Audio to Tab.
// Zero plumbing jargon, zero em-dashes, zero exclamation confirmations.

export interface DownloadSizeEnvironment extends DeviceTierEnvironment {
  hasWebGpu?: boolean;
}

export function getTranscribeDownloadSizeLabel(
  env?: DownloadSizeEnvironment,
): 'about 5 MB' | 'about 8 MB' {
  const tier = detectDeviceTier(env);
  if (tier.isSafariOrWebKit || tier.isMobileOrTouch) {
    return 'about 5 MB';
  }

  const hasWebGpu =
    env?.hasWebGpu !== undefined
      ? env.hasWebGpu
      : typeof navigator !== 'undefined' &&
        'gpu' in navigator &&
        Boolean((navigator as Navigator & { gpu?: unknown }).gpu);

  return hasWebGpu ? 'about 8 MB' : 'about 5 MB';
}

export function getTranscribeDownloadingMessage(
  tierOrEnv?: 'wasm' | 'webgpu' | DownloadSizeEnvironment,
): string {
  const sizeLabel =
    tierOrEnv === 'webgpu'
      ? 'about 8 MB'
      : tierOrEnv === 'wasm'
        ? 'about 5 MB'
        : getTranscribeDownloadSizeLabel(tierOrEnv);
  return `Downloading transcription files (${sizeLabel}, one time only)...`;
}

export function getTranscribeOfflineMessage(
  tierOrEnv?: 'wasm' | 'webgpu' | DownloadSizeEnvironment,
): string {
  const sizeLabel =
    tierOrEnv === 'webgpu'
      ? 'about 8 MB'
      : tierOrEnv === 'wasm'
        ? 'about 5 MB'
        : getTranscribeDownloadSizeLabel(tierOrEnv);
  return `Audio to Tab needs a quick one-time download (${sizeLabel}) before it can work offline. Connect once to enable it on this device.`;
}

export const TRANSCRIBE_DOWNLOADING_MESSAGE = getTranscribeDownloadingMessage('wasm');

export const TRANSCRIBE_RUNNING_MESSAGE = 'Transcribing selection...';

export const TRANSCRIBE_OFFLINE_MESSAGE = getTranscribeOfflineMessage('wasm');

export const TRANSCRIBE_NO_NOTES_MESSAGE =
  'No clear guitar or bass notes were found in this selection. Try lowering note sensitivity or choosing a louder section.';

export const TRANSCRIBE_WORKER_FAILED_MESSAGE =
  'Transcription stopped on this device. Try trimming to a shorter section and running again.';

/**
 * Zero-network local cache peek used on click so first-time runs immediately display
 * the download label without waiting for the lazy engine bundle import.
 */
export async function hasLocalTranscribeCacheQuick(): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return false;
  }
  try {
    const cache = await window.caches.open('whipleash-transcribe-v1');
    const hit = await cache.match('/transcribe-models/manifest.json');
    return Boolean(hit && hit.ok);
  } catch {
    return false;
  }
}
