import { assignPianoHandsFallback } from './engine/pm2sDsp';
import type { DrumPieceId, RawNoteCandidate, RawTranscriptionResult } from './engine/types';
import {
  getStepsPerBar,
  type DraftTabBar,
  type DraftTabDocument,
  type DraftTabEvent,
  type DraftTabNote,
  type MusicalTranscribeSettings,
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
  if (midiPitch === 51 || midiPitch === 53) return 'ride';
  if (midiPitch === 49 || midiPitch === 55 || midiPitch === 57) return 'crash';
  if (midiPitch === 41 || midiPitch === 43) return 'tom-floor';
  if (midiPitch === 45 || midiPitch === 47) return 'tom-mid';
  return 'tom';
}

function getDrumLaneIndex(piece: DrumPieceId): number {
  switch (piece) {
    case 'cymbal':
    case 'crash':
    case 'ride':
      return 1; // CC
    case 'hihat-closed':
    case 'hihat-open':
      return 2; // HH
    case 'snare':
      return 3; // SN
    case 'tom':
    case 'tom-high':
    case 'tom-mid':
    case 'tom-floor':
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
      ...(typeof qb.tempoBpm === 'number' ? { tempoBpm: qb.tempoBpm } : {}),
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
          ...(typeof n.velocity === 'number' ? { velocity: n.velocity } : {}),
          ...(n.drumDynamics ? { drumDynamics: n.drumDynamics } : {}),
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
      ...(typeof qb.tempoBpm === 'number' ? { tempoBpm: qb.tempoBpm } : {}),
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

function convertQuantizedPianoStaffBars(
  quantized: QuantizationResult,
  staffTag: 'rh' | 'lh',
): { bars: DraftTabBar[]; noteCount: number } {
  let noteCount = 0;
  const bars: DraftTabBar[] = quantized.bars.map((qb) => {
    const events: DraftTabEvent[] = [];
    for (const slot of qb.slots) {
      if (slot.notes.length === 0) continue;
      const seenPitches = new Set<number>();
      const notes: DraftTabNote[] = [];
      const sorted = [...slot.notes].sort((a, b) => a.midiPitch - b.midiPitch);
      for (const n of sorted) {
        const pitch = Math.max(21, Math.min(108, Math.round(n.midiPitch)));
        if (seenPitches.has(pitch)) continue;
        seenPitches.add(pitch);
        const note: DraftTabNote = {
          id: `b${qb.barIndex}-e${events.length}-${staffTag}-${pitch}`,
          midiPitch: pitch,
          string: notes.length + 1,
          fret: 0,
          confidence: n.confidence,
          ...(n.tieFromPrev ? { tieFromPrev: true } : {}),
          ...(n.tieToNext ? { tieToNext: true } : {}),
        };
        if (!note.tieFromPrev) noteCount += 1;
        notes.push(note);
      }
      if (notes.length === 0) continue;
      events.push({
        id: `b${qb.barIndex}-e${events.length}-${staffTag}`,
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
      ...(staffTag === 'rh' && qb.chords && qb.chords.length > 0
        ? { chords: qb.chords.map((c) => ({ ...c })) }
        : {}),
      ...(staffTag === 'rh' && typeof qb.tempoBpm === 'number' ? { tempoBpm: qb.tempoBpm } : {}),
    };
  });

  return { bars, noteCount };
}

function buildPianoDraftDocument(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
): DraftTabDocument {
  const needsFallbackHands = raw.notes.some((n) => n.hand !== 'right' && n.hand !== 'left');
  const fallbackHands = needsFallbackHands ? assignPianoHandsFallback(raw.notes) : null;

  const rightHandNotes: RawNoteCandidate[] = [];
  const leftHandNotes: RawNoteCandidate[] = [];
  for (let i = 0; i < raw.notes.length; i += 1) {
    const n = raw.notes[i];
    const hand = n.hand === 'left' || n.hand === 'right' ? n.hand : (fallbackHands?.[i] ?? 'right');
    if (hand === 'left') {
      leftHandNotes.push(n);
    } else {
      rightHandNotes.push(n);
    }
  }

  const rhQuantized = quantizeRawNotes(
    rightHandNotes,
    raw.beats,
    raw.durationSec,
    settings,
    raw.chords,
    { noteEngine: raw.noteEngine, instrument: 'piano' },
  );
  const lhQuantized = quantizeRawNotes(
    leftHandNotes,
    raw.beats,
    raw.durationSec,
    settings,
    undefined,
    { noteEngine: raw.noteEngine, instrument: 'piano' },
  );

  const rh = convertQuantizedPianoStaffBars(rhQuantized, 'rh');
  const lh = convertQuantizedPianoStaffBars(lhQuantized, 'lh');
  const totalNoteCount = rh.noteCount + lh.noteCount;

  const barCount = totalNoteCount > 0 ? Math.max(rh.bars.length, lh.bars.length, 1) : 0;
  const makeEmptyBar = (barIndex: number): DraftTabBar => {
    const grid = settings.perBarGridOverrides?.[barIndex] ?? rhQuantized.timingGrid;
    return {
      barIndex,
      grid,
      stepsPerBar: getStepsPerBar(rhQuantized.meter, grid),
      events: [],
    };
  };

  let finalRhBars: DraftTabBar[] = [];
  let finalLhBars: DraftTabBar[] = [];
  for (let i = 0; i < barCount; i += 1) {
    finalRhBars.push(rh.bars[i] ?? makeEmptyBar(i));
    finalLhBars.push(lh.bars[i] ?? makeEmptyBar(i));
  }

  while (
    finalRhBars.length > 1 &&
    finalRhBars[finalRhBars.length - 1].events.length === 0 &&
    finalLhBars[finalLhBars.length - 1].events.length === 0
  ) {
    finalRhBars = finalRhBars.slice(0, -1);
    finalLhBars = finalLhBars.slice(0, -1);
  }

  const detectedKey = raw.detectedKeySignature ?? estimateKeySignature(raw.notes, raw.chords);

  return {
    version: 1,
    title: settings.title?.trim() || 'Transcribed Draft',
    instrument: 'piano',
    tuningId: settings.tuningId,
    tuningLabel: 'Grand Staff',
    shortTuningLowToHigh: '',
    stringCount: 0,
    stringNotesHighToLow: [],
    stringMidiHighToLow: [],
    asciiLabelsHighToLow: [],
    capo: 0,
    bpm: rhQuantized.bpm,
    meter: rhQuantized.meter,
    ...(detectedKey
      ? {
          keySignature: detectedKey.label,
          keySignatureAlphaTex: detectedKey.alphaTexToken,
          preferFlats: detectedKey.preferFlats,
        }
      : {}),
    timingGrid: rhQuantized.timingGrid,
    usedTempoDrift: rhQuantized.usedTempoDrift,
    showChords: settings.showChords !== false,
    twoVoiceGuitar: false,
    bars: finalRhBars,
    bassStaffBars: finalLhBars,
    totalNoteCount,
  };
}

/**
 * Pure-TS deterministic musical post-processing pipeline (`< 5 ms`, zero DOM, zero ML coupling).
 * Re-runs quantizer -> instrument solver (Fretboard / Grand Staff / Vocal Staff / Drum Kit) -> alphaTex + ASCII emitters
 * from cached raw worker detections whenever any musical setting changes.
 */
export function buildDraftTabFromRaw(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
): TranscriptionPipelineOutput {
  if (settings.instrument === 'piano') {
    const draft = buildPianoDraftDocument(raw, settings);
    return {
      draft,
      scoreNotation: emitAlphaTex(draft),
      asciiTab: '',
    };
  }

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
