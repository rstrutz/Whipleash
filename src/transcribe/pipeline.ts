import type { RawTranscriptionResult } from './engine/types';
import type { DraftTabDocument, MusicalTranscribeSettings } from './draftDocument';
import { emitAlphaTex } from './emitAlphaTex';
import { emitAsciiTab } from './emitAsciiTab';
import { solveFretboard } from './fretboardSolver';
import { estimateKeySignature } from './keySignature';
import { quantizeRawNotes } from './quantizer';

export interface TranscriptionPipelineOutput {
  draft: DraftTabDocument;
  /** Valid alphaTab 1.9 score notation text for live engraving and GP7 export. */
  scoreNotation: string;
  /** Cleanly aligned plain-text ASCII Tab (for live preview and Whipleash Tab blocks). */
  asciiTab: string;
}

/**
 * Pure-TS deterministic musical post-processing pipeline (`< 5 ms`, zero DOM, zero ML coupling).
 * Re-runs quantizer -> Viterbi fretboard solver -> alphaTex + ASCII Tab emitters from cached raw
 * worker detections whenever any musical setting changes.
 */
export function buildDraftTabFromRaw(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
): TranscriptionPipelineOutput {
  const quantized = quantizeRawNotes(raw.notes, raw.beats, raw.durationSec, settings, raw.chords, {
    noteEngine: raw.noteEngine,
    instrument: settings.instrument,
  });
  const solved = solveFretboard(quantized, settings);
  const detectedKey = estimateKeySignature(raw.notes, raw.chords);
  const draft: DraftTabDocument = detectedKey
    ? {
        ...solved,
        keySignature: detectedKey.label,
        keySignatureAlphaTex: detectedKey.alphaTexToken,
      }
    : solved;
  const scoreNotation = emitAlphaTex(draft);
  const asciiTab = emitAsciiTab(draft);

  return {
    draft,
    scoreNotation,
    asciiTab,
  };
}
