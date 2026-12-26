import type { GuitarToneMode, RecordingMode, TranscribeDetailLevel } from './prefs';
import type { TranscribeInstrument, TuningSelectionId } from './tunings';

export interface SongHandoffContext {
  songId: string;
  blockId: string;
  songTitle: string;
  tuning?: string;
  instrument?: string;
  capo?: number;
}

export interface LoadedAudioSource {
  file: File;
  fileName: string;
  sizeBytes: number;
  durationSec: number;
  peaks: Uint8Array;
  isSampleRiff?: boolean;
  songContext?: SongHandoffContext;
}

/**
 * Stage 3 workbench source descriptor: `file` is `null` when reopened from a
 * zero-audio `Recent` draft until the musician optionally attaches audio.
 */
export type Stage3AudioSource = Omit<LoadedAudioSource, 'file'> & {
  file: File | null;
};

export interface IsolatedStemAudio {
  wavBlob: Blob;
  sampleRate: 44100;
  durationSec: number;
  targetStem: 'guitar' | 'bass' | 'piano' | 'drums' | 'vocals';
}

export interface TranscribeSelectionPayload {
  file: File;
  fileName: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  songContext?: SongHandoffContext;
  instrument?: TranscribeInstrument;
  /** Optional multi-instrument selection for desktop `Full mix` single-pass runs. */
  targets?: TranscribeInstrument[];
  tuningId?: TuningSelectionId;
  customTuning?: string[];
  guitarTone?: GuitarToneMode;
  recordingMode?: RecordingMode;
  detailLevel?: TranscribeDetailLevel;
}
