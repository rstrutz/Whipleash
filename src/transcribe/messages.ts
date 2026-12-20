import type { TranscribeInstrument } from './tunings';

// Plain-musician copy for Audio to Tab.
// Zero plumbing jargon, zero em-dashes, zero exclamation confirmations.

export interface TranscribeCopyParams {
  instrument?: TranscribeInstrument;
  targets?: readonly TranscribeInstrument[];
  missingBytes?: number;
  hasUncachedStem?: boolean;
}

export const FULL_MIX_DESKTOP_ONLY_NOTE =
  'Full-mix separation works on desktop browsers. Use a solo recording here or open on desktop.';

export function formatRoundedDownloadMb(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 1;
  return Math.max(1, Math.round(bytes / 1_000_000));
}

function isDualInstrumentTargets(targets?: readonly TranscribeInstrument[]): boolean {
  return Boolean(targets && targets.includes('guitar-6') && targets.includes('bass-4'));
}

export function getTranscribeDownloadingMessage(params?: TranscribeCopyParams): string {
  const modelWord = params?.hasUncachedStem
    ? 'track separator'
    : isDualInstrumentTargets(params?.targets)
      ? 'guitar and bass models'
      : params?.instrument === 'bass-4'
        ? 'bass model'
        : 'guitar model';
  if (typeof params?.missingBytes === 'number' && params.missingBytes > 0) {
    const mb = formatRoundedDownloadMb(params.missingBytes);
    return `Downloading ${modelWord} (about ${mb} MB, one time only)...`;
  }
  return `Downloading ${modelWord} (one time only)...`;
}

export function getStemSeparatingMessage(
  instrument?: TranscribeInstrument,
  targets?: readonly TranscribeInstrument[],
): string {
  if (isDualInstrumentTargets(targets)) {
    return 'Isolating guitar and bass tracks...';
  }
  return instrument === 'bass-4' ? 'Isolating bass track...' : 'Isolating guitar track...';
}

export function getTranscribeOfflineMessage(params?: TranscribeCopyParams): string {
  if (params?.hasUncachedStem) {
    if (typeof params.missingBytes === 'number' && params.missingBytes > 0) {
      const mb = formatRoundedDownloadMb(params.missingBytes);
      return `Audio to Tab needs a one-time track separator download (about ${mb} MB) before full-mix mode can work offline. Connect once to enable it on this device.`;
    }
    return 'Audio to Tab needs a one-time track separator download before full-mix mode can work offline. Connect once to enable it on this device.';
  }
  const modelWord = isDualInstrumentTargets(params?.targets)
    ? 'guitar and bass'
    : params?.instrument === 'bass-4'
      ? 'bass'
      : 'guitar';
  if (typeof params?.missingBytes === 'number' && params.missingBytes > 0) {
    const mb = formatRoundedDownloadMb(params.missingBytes);
    return `Audio to Tab needs a one-time ${modelWord} download (about ${mb} MB) before it can work offline. Connect once to enable it on this device.`;
  }
  return `Audio to Tab needs a quick one-time ${modelWord} download before it can work offline. Connect once to enable it on this device.`;
}

export function getTranscribeStorageSpaceMessage(missingBytes: number): string {
  const mb = formatRoundedDownloadMb(missingBytes);
  return `Not enough free storage space on this device to download the audio models (about ${mb} MB needed). Free up a little space and try again.`;
}

export const TRANSCRIBE_RUNNING_MESSAGE = 'Transcribing selection...';

export const TRANSCRIBE_NO_NOTES_MESSAGE =
  'No clear guitar or bass notes were found in this selection. Try lowering note sensitivity or choosing a louder section.';

export const TRANSCRIBE_WORKER_FAILED_MESSAGE =
  'Transcription stopped on this device. Try trimming to a shorter section and running again.';
