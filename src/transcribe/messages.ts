// Director-approved plain-musician copy for Audio to Tab (Stage 2)
// Zero plumbing jargon, zero em-dashes, zero exclamation confirmations.

export const TRANSCRIBE_DOWNLOADING_MESSAGE =
  'Downloading transcription files (about 5 MB, one time only)...';

export const TRANSCRIBE_RUNNING_MESSAGE = 'Transcribing selection...';

export const TRANSCRIBE_OFFLINE_MESSAGE =
  'Audio to Tab needs a quick one-time download (about 5 MB) before it can work offline. Connect once to enable it on this device.';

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
