import type { DrumPieceId, RawTranscriptionResult } from './engine/types';
import type {
  DraftTabBar,
  DraftTabDocument,
  DraftTabEvent,
  DraftTabNote,
  MusicalTranscribeSettings,
} from './draftDocument';
import { emitAlphaTex } from './emitAlphaTex';
import { emitAsciiTab } from './emitAsciiTab';
import { solveFretboard } from './fretboardSolver';
import { estimateKeySignature } from './keySignature';
import { quantizeRawNotes, type QuantizationResult } from './quantizer';

export interface TranscriptionPipelineOutput {
  draft: DraftTabDocument;
  /** Valid alphaTab 1.9 score notation text for live engraving and GP7 export. */
  scoreNotation: string;
  /** Cleanly aligned plain-text ASCII Tab (for fretted & drum tracks; empty for Vocal Staff). */
  asciiTab: string;
}

const DRUM_ASCII_LABELS = ['CC', 'HH', 'SN', 'T1', 'BD'] as const;

function resolveDrumPieceFromNote(midiPitch: number, explicit?: DrumPieceId): DrumPieceId {
  if (explicit) return explicit;
  if (midiPitch === 35 || midiPitch === 36) return 'kick';
  if (midiPitch === 38 || midiPitch === 40) return 'snare';
  if (midiPitch === 46) return 'hihat-open';
  if (midiPitch === 42 || midiPitch === 44) return 'hihat-closed';
  if (midiPitch === 49 || midiPitch === 51 || midiPitch === 55 || midiPitch === 57) return 'cymbal';
  return 'tom';
}

function getDrumLaneIndex(piece: DrumPieceId): number {
  switch (piece) {
    case 'cymbal':
      return 1; // CC
    case 'hihat-closed':
    case 'hihat-open':
      return 2; // HH
    case 'snare':
      return 3; // SN
    case 'tom':
      return 4; // T1
    case 'kick':
    default:
      return 5; // BD
  }
}

function buildVocalDraftDocument(
  quantized: QuantizationResult,
  settings: MusicalTranscribeSettings,
): DraftTabDocument {
  let totalNoteCount = 0;
  const bars: DraftTabBar[] = quantized.bars.map((qb) => {
    const events: DraftTabEvent[] = [];
    for (const slot of qb.slots) {
      if (slot.notes.length === 0) continue;
      // Vocal staff is strictly monophonic: keep strongest pitch if multiple survived
      const picked = [...slot.notes].sort((a, b) => b.confidence - a.confidence)[0];
      const note: DraftTabNote = {
        id: `b${qb.barIndex}-e${events.length}-n0-v`,
        midiPitch: picked.midiPitch,
        string: 1,
        fret: 0,
        confidence: picked.confidence,
        ...(picked.tieFromPrev ? { tieFromPrev: true } : {}),
        ...(picked.tieToNext ? { tieToNext: true } : {}),
      };
      if (!note.tieFromPrev) totalNoteCount += 1;
      events.push({
        id: `b${qb.barIndex}-e${events.length}`,
        step: slot.step,
        durationSteps: slot.durationSteps,
        notes: [note],
      });
    }
    return {
      barIndex: qb.barIndex,
      grid: qb.grid,
      stepsPerBar: qb.stepsPerBar,
      events,
      ...(qb.chords && qb.chords.length > 0 ? { chords: qb.chords.map((c) => ({ ...c })) } : {}),
    };
  });

  let finalBars = totalNoteCount > 0 ? bars : [];
  while (finalBars.length > 1 && finalBars[finalBars.length - 1].events.length === 0) {
    finalBars = finalBars.slice(0, -1);
  }

  return {
    version: 1,
    title: settings.title?.trim() || 'Transcribed Draft',
    instrument: 'vocals',
    tuningId: settings.tuningId,
    tuningLabel: settings.vocalClef === 'treble-8vb' ? 'Treble 8vb' : 'Treble',
    shortTuningLowToHigh: '',
    stringCount: 0,
    stringNotesHighToLow: [],
    stringMidiHighToLow: [],
    asciiLabelsHighToLow: [],
    capo: 0,
    bpm: quantized.bpm,
    meter: quantized.meter,
    vocalClef: settings.vocalClef ?? 'treble',
    timingGrid: quantized.timingGrid,
    usedTempoDrift: quantized.usedTempoDrift,
    showChords: settings.showChords !== false,
    twoVoiceGuitar: false,
    bars: finalBars,
    totalNoteCount,
  };
}

function buildDrumDraftDocument(
  quantized: QuantizationResult,
  settings: MusicalTranscribeSettings,
): DraftTabDocument {
  let totalNoteCount = 0;
  const bars: DraftTabBar[] = quantized.bars.map((qb) => {
    const events: DraftTabEvent[] = [];
    for (const slot of qb.slots) {
      if (slot.notes.length === 0) continue;
      const seenLanes = new Set<number>();
      const notes: DraftTabNote[] = [];
      const sorted = [...slot.notes].sort((a, b) => b.confidence - a.confidence);
      for (const n of sorted) {
        const piece = resolveDrumPieceFromNote(n.midiPitch, n.drumPiece);
        const lane = getDrumLaneIndex(piece);
        if (seenLanes.has(lane)) continue;
        seenLanes.add(lane);
        notes.push({
          id: `b${qb.barIndex}-e${events.length}-d${lane}`,
          midiPitch: n.midiPitch,
          string: lane,
          fret: 0,
          confidence: n.confidence,
          drumPiece: piece,
        });
        totalNoteCount += 1;
      }
      if (notes.length === 0) continue;
      notes.sort((a, b) => a.string - b.string);
      events.push({
        id: `b${qb.barIndex}-e${events.length}`,
        step: slot.step,
        durationSteps: slot.durationSteps,
        notes,
      });
    }
    return {
      barIndex: qb.barIndex,
      grid: qb.grid,
      stepsPerBar: qb.stepsPerBar,
      events,
    };
  });

  let finalBars = totalNoteCount > 0 ? bars : [];
  while (finalBars.length > 1 && finalBars[finalBars.length - 1].events.length === 0) {
    finalBars = finalBars.slice(0, -1);
  }

  return {
    version: 1,
    title: settings.title?.trim() || 'Transcribed Draft',
    instrument: 'drums',
    tuningId: settings.tuningId,
    tuningLabel: 'Standard Kit',
    shortTuningLowToHigh: '',
    stringCount: 5,
    stringNotesHighToLow: [],
    stringMidiHighToLow: [],
    asciiLabelsHighToLow: DRUM_ASCII_LABELS,
    capo: 0,
    bpm: quantized.bpm,
    meter: quantized.meter,
    timingGrid: quantized.timingGrid,
    usedTempoDrift: quantized.usedTempoDrift,
    showChords: false,
    twoVoiceGuitar: false,
    bars: finalBars,
    totalNoteCount,
  };
}

/**
 * Pure-TS deterministic musical post-processing pipeline (`< 5 ms`, zero DOM, zero ML coupling).
 * Re-runs quantizer -> instrument solver (Fretboard / Vocal Staff / Drum Kit) -> alphaTex + ASCII emitters
 * from cached raw worker detections whenever any musical setting changes.
 */
export function buildDraftTabFromRaw(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
): TranscriptionPipelineOutput {
  const quantized = quantizeRawNotes(raw.notes, raw.beats, raw.durationSec, settings, raw.chords, {
    noteEngine: raw.noteEngine,
    instrument: settings.instrument,
  });

  if (settings.instrument === 'drums') {
    const draft = buildDrumDraftDocument(quantized, settings);
    return {
      draft,
      scoreNotation: emitAlphaTex(draft),
      asciiTab: emitAsciiTab(draft),
    };
  }

  if (settings.instrument === 'vocals') {
    const vocalBase = buildVocalDraftDocument(quantized, settings);
    const detectedKey = estimateKeySignature(raw.notes, raw.chords);
    const draft: DraftTabDocument = detectedKey
      ? {
          ...vocalBase,
          keySignature: detectedKey.label,
          keySignatureAlphaTex: detectedKey.alphaTexToken,
          preferFlats: detectedKey.preferFlats,
        }
      : vocalBase;
    return {
      draft,
      scoreNotation: emitAlphaTex(draft),
      asciiTab: '',
    };
  }

  const solved = solveFretboard(quantized, settings);
  const detectedKey = estimateKeySignature(raw.notes, raw.chords);
  const draft: DraftTabDocument = detectedKey
    ? {
        ...solved,
        keySignature: detectedKey.label,
        keySignatureAlphaTex: detectedKey.alphaTexToken,
        preferFlats: detectedKey.preferFlats,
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
