import type { RawTranscriptionResult } from './engine/types';
import type { DraftTabDocument, MusicalTranscribeSettings } from './draftDocument';
import { emitAlphaTex } from './emitAlphaTex';
import { emitAsciiTab } from './emitAsciiTab';
import { solveFretboard } from './fretboardSolver';
import { quantizeRawNotes } from './quantizer';

export interface TranscriptionPipelineOutput {
  draft: DraftTabDocument;
  /** Valid alphaTab 1.9 score notation text (for Phase 2.2-3 live engraving & Phase 2.2-4 GP7 export). */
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
  const quantized = quantizeRawNotes(raw.notes, raw.beats, raw.durationSec, settings);
  const draft = solveFretboard(quantized, settings);
  const scoreNotation = emitAlphaTex(draft);
  const asciiTab = emitAsciiTab(draft);

  return {
    draft,
    scoreNotation,
    asciiTab,
  };
}
