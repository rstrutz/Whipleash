import { formatRoundedDownloadMb } from './transcriptionStorage';
import {
  getStemForInstrument,
  isBassInstrument,
  type TranscribeInstrument,
} from './tunings';

export { formatRoundedDownloadMb };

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

export const T3_HIGH_DETAIL_DOWNLOAD_NOTE =
  'Downloads higher-detail tools once on this computer (~600 MB) for denser mixes and fuller drum detail.';

export const T3_DEMOTED_TO_STANDARD_NOTE =
  'Switched to standard detail for this recording.';

function joinListNatural(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? 'guitar';
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}`;
}

function formatInstrumentPhrase(
  instrument?: TranscribeInstrument,
  targets?: readonly TranscribeInstrument[],
): { noun: string; isPlural: boolean } {
  const effective = targets && targets.length > 0 ? targets : instrument ? [instrument] : ['guitar-6' as const];
  const hasGuitar = effective.some((i) => i === 'guitar-6' || i === 'guitar-7');
  const hasUkulele = effective.some((i) => i === 'ukulele');
  const hasBass = effective.some((i) => isBassInstrument(i));
  const hasPiano = effective.some((i) => i === 'piano');
  const hasDrums = effective.some((i) => i === 'drums');
  const hasVocals = effective.some((i) => i === 'vocals');

  const words: string[] = [];
  if (hasGuitar) words.push('guitar');
  if (hasUkulele) words.push('ukulele');
  if (hasBass) words.push('bass');
  if (hasPiano) words.push('piano');
  if (hasDrums) words.push('drum');
  if (hasVocals) words.push('vocal');
  if (words.length === 0) {
    words.push('guitar');
  }

  return {
    noun: joinListNatural(words),
    isPlural: words.length > 1,
  };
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
  const hasPianoStem = effective.some((i) => getStemForInstrument(i) === 'piano');
  const hasDrumsStem = effective.some((i) => getStemForInstrument(i) === 'drums');
  const hasVocalsStem = effective.some((i) => getStemForInstrument(i) === 'vocals');

  const guitarStemWord =
    effective.includes('ukulele') && !effective.includes('guitar-6') && !effective.includes('guitar-7')
      ? 'ukulele'
      : 'guitar';

  const stems: string[] = [];
  if (hasGuitarStem) stems.push(guitarStemWord);
  if (hasBassStem) stems.push('bass');
  if (hasPianoStem) stems.push('piano');
  if (hasDrumsStem) stems.push('drum');
  if (hasVocalsStem) stems.push('vocal');
  if (stems.length === 0) stems.push('guitar');

  if (stems.length === 1) {
    return `Isolating ${stems[0]} track...`;
  }
  return `Isolating ${joinListNatural(stems)} tracks...`;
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
