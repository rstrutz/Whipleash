import {
  getStemForInstrument,
  isBassInstrument,
  type TranscribeInstrument,
} from './tunings';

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

function formatInstrumentPhrase(
  instrument?: TranscribeInstrument,
  targets?: readonly TranscribeInstrument[],
): { noun: string; isPlural: boolean } {
  const effective = targets && targets.length > 0 ? targets : instrument ? [instrument] : ['guitar-6' as const];
  const hasGuitar = effective.some((i) => i === 'guitar-6' || i === 'guitar-7');
  const hasUkulele = effective.some((i) => i === 'ukulele');
  const hasBass = effective.some((i) => isBassInstrument(i));

  const words: string[] = [];
  if (hasGuitar) words.push('guitar');
  if (hasUkulele) words.push('ukulele');
  if (hasBass) words.push('bass');
  if (words.length === 0) {
    const first = effective[0];
    if (first === 'piano') words.push('piano');
    else if (first === 'drums') words.push('drums');
    else if (first === 'vocals') words.push('vocals');
    else words.push('guitar');
  }

  if (words.length > 1) {
    return { noun: words.join(' and '), isPlural: true };
  }
  return { noun: words[0], isPlural: false };
}

export function getTranscribeDownloadingMessage(params?: TranscribeCopyParams): string {
  const phrase = formatInstrumentPhrase(params?.instrument, params?.targets);
  const modelWord = params?.hasUncachedStem
    ? 'track separator'
    : `${phrase.noun} ${phrase.isPlural ? 'models' : 'model'}`;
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
  const effective = targets && targets.length > 0 ? targets : instrument ? [instrument] : ['guitar-6' as const];
  const hasGuitarStem = effective.some((i) => getStemForInstrument(i) === 'guitar');
  const hasBassStem = effective.some((i) => getStemForInstrument(i) === 'bass');
  const guitarStemWord = effective.includes('ukulele') && !effective.includes('guitar-6') && !effective.includes('guitar-7')
    ? 'ukulele'
    : 'guitar';

  if (hasGuitarStem && hasBassStem) {
    return `Isolating ${guitarStemWord} and bass tracks...`;
  }
  return hasBassStem ? 'Isolating bass track...' : `Isolating ${guitarStemWord} track...`;
}

export function getTranscribeOfflineMessage(params?: TranscribeCopyParams): string {
  if (params?.hasUncachedStem) {
    if (typeof params.missingBytes === 'number' && params.missingBytes > 0) {
      const mb = formatRoundedDownloadMb(params.missingBytes);
      return `Audio to Tab needs a one-time track separator download (about ${mb} MB) before full-mix mode can work offline. Connect once to enable it on this device.`;
    }
    return 'Audio to Tab needs a one-time track separator download before full-mix mode can work offline. Connect once to enable it on this device.';
  }
  const phrase = formatInstrumentPhrase(params?.instrument, params?.targets);
  if (typeof params?.missingBytes === 'number' && params.missingBytes > 0) {
    const mb = formatRoundedDownloadMb(params.missingBytes);
    return `Audio to Tab needs a one-time ${phrase.noun} download (about ${mb} MB) before it can work offline. Connect once to enable it on this device.`;
  }
  return `Audio to Tab needs a quick one-time ${phrase.noun} download before it can work offline. Connect once to enable it on this device.`;
}

export function getTranscribeStorageSpaceMessage(missingBytes: number): string {
  const mb = formatRoundedDownloadMb(missingBytes);
  return `Not enough free storage space on this device to download the audio models (about ${mb} MB needed). Free up a little space and try again.`;
}

export const TRANSCRIBE_RUNNING_MESSAGE = 'Transcribing selection...';

export const TRANSCRIBE_NO_NOTES_MESSAGE =
  'No clear notes or hits were found in this selection. Try raising sensitivity or choosing a louder section.';

export const TRANSCRIBE_WORKER_FAILED_MESSAGE =
  'Transcription stopped on this device. Try trimming to a shorter section and running again.';
