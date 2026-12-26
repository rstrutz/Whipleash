import type { TranscribeInstrument } from '../tunings';
import type { MuscriptorVariant } from './muscriptorDsp';
import type { RawNoteCandidate } from './types';

/**
 * Pure-TS **Hybrid Specialist Fusion** engine combining MuScriptor full-mix polyphonic note
 * predictions with Whipleash's proven specialist heads (`Guitab E25`, `Okarina L`, `Transkun v2`,
 * and `GAME 1.0 Small`) without ever discarding specialist strengths:
 * - Preserves `Guitab E25` audio-matched `detectedString`/`detectedFret` & pure-TS bends/slides.
 * - Preserves `Okarina L` extended-range 7-string/5-string/ukulele tuning bounds & low-end heads.
 * - Preserves monophonic bass clarity via fundamental de-clumping (no chord-bleed stacks).
 * - Preserves `Transkun v2` velocity & sustain-pedal (`sustainedEndSec`) metadata on Full-mix Piano
 *   (Solo Piano NEVER calls fusion and remains 100% `Transkun v2 + PM2S`).
 * - Preserves `GAME 1.0 Small` vocal onset/offset boundaries on T3 Full-mix Vocals while verifying
 *   pitch consensus and repairing low-confidence octave flips.
 */

const CONSENSUS_ONSET_TOLERANCE_SEC = 0.065;
const DUPLICATE_PITCH_WINDOW_SEC = 0.08;
const BASS_MONOPHONIC_DECLUMP_WINDOW_SEC = 0.035;
const VOCAL_OCTAVE_CONFIDENCE_CEILING = 0.58;

export interface HybridFusionOptions {
  readonly instrument: TranscribeInstrument;
  readonly variant: MuscriptorVariant;
  readonly durationSec: number;
  readonly minMidi?: number;
  readonly maxMidi?: number;
}

function clampConfidence(v: number): number {
  return Math.round(Math.max(0.05, Math.min(0.99, v)) * 1000) / 1000;
}

function intervalsOverlapSec(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function hasNearbySamePitch(
  notes: readonly RawNoteCandidate[],
  midiPitch: number,
  startSec: number,
  endSec: number,
): boolean {
  for (let i = 0; i < notes.length; i += 1) {
    const n = notes[i];
    if (n.midiPitch !== midiPitch) continue;
    if (Math.abs(n.startSec - startSec) <= DUPLICATE_PITCH_WINDOW_SEC) {
      return true;
    }
    const ov = intervalsOverlapSec(n.startSec, n.endSec, startSec, endSec);
    if (ov >= Math.min(endSec - startSec, n.endSec - n.startSec) * 0.45) {
      return true;
    }
  }
  return false;
}

function findBestConsensusMatchIndex(
  muscriptorNotes: readonly RawNoteCandidate[],
  used: Uint8Array,
  targetPitch: number,
  targetStartSec: number,
): number {
  let bestIdx = -1;
  let bestDelta = CONSENSUS_ONSET_TOLERANCE_SEC + 1e-6;
  for (let i = 0; i < muscriptorNotes.length; i += 1) {
    if (used[i]) continue;
    const m = muscriptorNotes[i];
    if (m.midiPitch !== targetPitch) continue;
    const delta = Math.abs(m.startSec - targetStartSec);
    if (delta < bestDelta) {
      bestDelta = delta;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function sortAndTrimSamePitchOverlaps(
  notes: RawNoteCandidate[],
  durationSec: number,
): RawNoteCandidate[] {
  const sorted = [...notes].sort(
    (a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch || b.confidence - a.confidence,
  );
  const lastByPitch = new Map<number, RawNoteCandidate>();
  const out: RawNoteCandidate[] = [];

  for (const n of sorted) {
    const startSec = Math.max(0, Math.min(durationSec, n.startSec));
    const endSec = Math.max(startSec + 0.02, Math.min(durationSec, n.endSec));
    const prev = lastByPitch.get(n.midiPitch);
    if (prev) {
      if (Math.abs(startSec - prev.startSec) <= 0.03) {
        // Keep the stronger / specialist-annotated candidate
        if (
          (n.detectedString !== undefined && prev.detectedString === undefined) ||
          n.confidence > prev.confidence
        ) {
          Object.assign(prev, { ...n, startSec, endSec });
        }
        continue;
      }
      if (prev.endSec > startSec) {
        prev.endSec = Math.max(prev.startSec + 0.02, startSec);
      }
    }
    const copy: RawNoteCandidate = { ...n, startSec, endSec };
    lastByPitch.set(copy.midiPitch, copy);
    out.push(copy);
  }
  return out;
}

/**
 * Collapses accidental simultaneous bass chord-stack bleed within `35 ms` to the strongest
 * fundamental note so 4-string / 5-string bass tabs stay cleanly monophonic & playable.
 */
export function declumpMonophonicBassNotes(
  notes: readonly RawNoteCandidate[],
): RawNoteCandidate[] {
  if (notes.length <= 1) return [...notes];
  const sorted = [...notes].sort(
    (a, b) => a.startSec - b.startSec || b.confidence - a.confidence || a.midiPitch - b.midiPitch,
  );
  const kept: RawNoteCandidate[] = [];

  for (const cand of sorted) {
    const last = kept[kept.length - 1];
    if (!last || cand.startSec - last.startSec > BASS_MONOPHONIC_DECLUMP_WINDOW_SEC) {
      kept.push({ ...cand });
      continue;
    }
    // Same simultaneous onset window: prefer clearly higher confidence; on near-tie prefer lower fundamental
    const candScore = cand.confidence - (cand.midiPitch - last.midiPitch) * 0.004;
    const lastScore = last.confidence;
    if (candScore > lastScore + 0.02) {
      kept[kept.length - 1] = { ...cand };
    }
  }

  // Ensure strictly non-overlapping sequential bass phrasing
  for (let i = 1; i < kept.length; i += 1) {
    if (kept[i - 1].endSec > kept[i].startSec) {
      kept[i - 1].endSec = Math.max(kept[i - 1].startSec + 0.03, kept[i].startSec);
    }
  }
  return kept;
}

/**
 * Fuses Guitar (6/7-string) or Ukulele specialist notes (`Guitab E25` / `Okarina L`) with
 * MuScriptor full-mix guitar detections.
 */
export function fuseGuitarOrUkuleleNotes(
  specialist: readonly RawNoteCandidate[],
  muscriptor: readonly RawNoteCandidate[],
  options: HybridFusionOptions,
): RawNoteCandidate[] {
  if (muscriptor.length === 0) return [...specialist];
  const minMidi = options.minMidi ?? (options.instrument === 'ukulele' ? 55 : 33);
  const maxMidi = options.maxMidi ?? (options.instrument === 'ukulele' ? 84 : 88);
  const consensusBoost = options.variant === 'medium' ? 0.14 : 0.1;
  const rescueConf = options.variant === 'medium' ? 0.62 : 0.56;

  const usedM = new Uint8Array(muscriptor.length);
  const fused: RawNoteCandidate[] = [];

  for (const spec of specialist) {
    const matchIdx = findBestConsensusMatchIndex(muscriptor, usedM, spec.midiPitch, spec.startSec);
    if (matchIdx >= 0) {
      usedM[matchIdx] = 1;
      fused.push({
        ...spec,
        confidence: clampConfidence(Math.max(spec.confidence, 0.52) + consensusBoost),
      });
    } else {
      fused.push({ ...spec });
    }
  }

  // Rescue dense-mix notes detected by MuScriptor that stem separation masked
  for (let i = 0; i < muscriptor.length; i += 1) {
    if (usedM[i]) continue;
    const m = muscriptor[i];
    if (m.midiPitch < minMidi || m.midiPitch > maxMidi) continue;
    if (m.endSec - m.startSec < 0.045) continue;
    if (hasNearbySamePitch(fused, m.midiPitch, m.startSec, m.endSec)) continue;
    fused.push({
      startSec: m.startSec,
      endSec: m.endSec,
      midiPitch: m.midiPitch,
      confidence: clampConfidence(Math.min(m.confidence, rescueConf)),
    });
  }

  return sortAndTrimSamePitchOverlaps(fused, options.durationSec);
}

/**
 * Fuses 4-string / 5-string Bass specialist notes (`Okarina L`) with MuScriptor full-mix bass
 * detections and enforces monophonic bass de-clumping within active tuning bounds.
 */
export function fuseBassNotes(
  specialist: readonly RawNoteCandidate[],
  muscriptor: readonly RawNoteCandidate[],
  options: HybridFusionOptions,
): RawNoteCandidate[] {
  if (muscriptor.length === 0) return [...specialist];
  const minMidi = options.minMidi ?? (options.instrument === 'bass-5' ? 23 : 28);
  const maxMidi = options.maxMidi ?? 67;
  const consensusBoost = options.variant === 'medium' ? 0.15 : 0.11;
  const rescueConf = options.variant === 'medium' ? 0.62 : 0.56;

  const usedM = new Uint8Array(muscriptor.length);
  const fused: RawNoteCandidate[] = [];

  for (const spec of specialist) {
    const matchIdx = findBestConsensusMatchIndex(muscriptor, usedM, spec.midiPitch, spec.startSec);
    if (matchIdx >= 0) {
      usedM[matchIdx] = 1;
      fused.push({
        ...spec,
        confidence: clampConfidence(Math.max(spec.confidence, 0.54) + consensusBoost),
      });
    } else {
      fused.push({ ...spec });
    }
  }

  for (let i = 0; i < muscriptor.length; i += 1) {
    if (usedM[i]) continue;
    const m = muscriptor[i];
    if (m.midiPitch < minMidi || m.midiPitch > maxMidi) continue;
    if (m.endSec - m.startSec < 0.05) continue;
    if (hasNearbySamePitch(fused, m.midiPitch, m.startSec, m.endSec)) continue;
    fused.push({
      startSec: m.startSec,
      endSec: m.endSec,
      midiPitch: m.midiPitch,
      confidence: clampConfidence(Math.min(m.confidence, rescueConf)),
    });
  }

  const trimmed = sortAndTrimSamePitchOverlaps(fused, options.durationSec);
  return declumpMonophonicBassNotes(trimmed);
}

/**
 * Fuses Full-mix Piano `Transkun v2` notes with MuScriptor full-mix piano detections.
 * Strictly preserves `Transkun v2` velocity, `sustainedEndSec` (pedal), and sub-frame timing.
 * NOTE: Solo Piano MUST NEVER call this function (`Transkun v2 + PM2S` remains 100% primary).
 */
export function fuseFullMixPianoNotes(
  specialist: readonly RawNoteCandidate[],
  muscriptor: readonly RawNoteCandidate[],
  options: HybridFusionOptions,
): RawNoteCandidate[] {
  if (muscriptor.length === 0) return [...specialist];
  const minMidi = options.minMidi ?? 21;
  const maxMidi = options.maxMidi ?? 108;
  const consensusBoost = options.variant === 'medium' ? 0.14 : 0.1;
  const rescueConf = options.variant === 'medium' ? 0.62 : 0.56;

  const usedM = new Uint8Array(muscriptor.length);
  const fused: RawNoteCandidate[] = [];

  for (const spec of specialist) {
    const matchIdx = findBestConsensusMatchIndex(muscriptor, usedM, spec.midiPitch, spec.startSec);
    if (matchIdx >= 0) {
      usedM[matchIdx] = 1;
      fused.push({
        ...spec,
        confidence: clampConfidence(Math.max(spec.confidence, 0.55) + consensusBoost),
      });
    } else {
      fused.push({ ...spec });
    }
  }

  for (let i = 0; i < muscriptor.length; i += 1) {
    if (usedM[i]) continue;
    const m = muscriptor[i];
    if (m.midiPitch < minMidi || m.midiPitch > maxMidi) continue;
    if (m.endSec - m.startSec < 0.05) continue;
    if (hasNearbySamePitch(fused, m.midiPitch, m.startSec, m.endSec)) continue;
    fused.push({
      startSec: m.startSec,
      endSec: m.endSec,
      midiPitch: m.midiPitch,
      confidence: clampConfidence(Math.min(m.confidence, rescueConf)),
      velocity: 76,
    });
  }

  return sortAndTrimSamePitchOverlaps(fused, options.durationSec);
}

/**
 * T3 High-detail Full-mix Vocals pitch consensus verification:
 * Keeps `GAME 1.0 Small` strictly primary for vocal note onset/offset boundaries (never injects
 * extra backing-vocal polyphony), boosts pitch-confirmed notes, and repairs low-confidence
 * `±12` semitone octave flips when MuScriptor strongly predicts the matching octave span.
 */
export function fuseFullMixVocalNotes(
  specialist: readonly RawNoteCandidate[],
  muscriptor: readonly RawNoteCandidate[],
): RawNoteCandidate[] {
  if (specialist.length === 0 || muscriptor.length === 0) {
    return [...specialist];
  }

  return specialist.map((spec) => {
    const specDur = Math.max(0.02, spec.endSec - spec.startSec);
    let exactOverlap = 0;
    let octaveUpOverlap = 0;
    let octaveDownOverlap = 0;

    for (let i = 0; i < muscriptor.length; i += 1) {
      const m = muscriptor[i];
      const ov = intervalsOverlapSec(spec.startSec, spec.endSec, m.startSec, m.endSec);
      const nearOnset = Math.abs(spec.startSec - m.startSec) <= 0.07;
      if (ov <= 0 && !nearOnset) continue;
      const weight = Math.max(ov, nearOnset ? specDur * 0.45 : 0);

      if (m.midiPitch === spec.midiPitch) {
        exactOverlap += weight;
      } else if (m.midiPitch === spec.midiPitch + 12) {
        octaveUpOverlap += weight;
      } else if (m.midiPitch === spec.midiPitch - 12) {
        octaveDownOverlap += weight;
      }
    }

    if (exactOverlap >= specDur * 0.4) {
      return {
        ...spec,
        confidence: clampConfidence(spec.confidence + 0.1),
      };
    }

    if (spec.confidence < VOCAL_OCTAVE_CONFIDENCE_CEILING) {
      if (octaveUpOverlap >= specDur * 0.55 && octaveUpOverlap > octaveDownOverlap && spec.midiPitch + 12 <= 88) {
        return {
          ...spec,
          midiPitch: spec.midiPitch + 12,
          confidence: clampConfidence(spec.confidence + 0.06),
        };
      }
      if (octaveDownOverlap >= specDur * 0.55 && octaveDownOverlap > octaveUpOverlap && spec.midiPitch - 12 >= 36) {
        return {
          ...spec,
          midiPitch: spec.midiPitch - 12,
          confidence: clampConfidence(spec.confidence + 0.06),
        };
      }
    }

    return { ...spec };
  });
}

/**
 * Unified Hybrid Specialist Fusion dispatcher per `TranscribeInstrument`.
 */
export function fuseHybridSpecialistNotes(
  specialist: readonly RawNoteCandidate[],
  muscriptor: readonly RawNoteCandidate[],
  options: HybridFusionOptions,
): RawNoteCandidate[] {
  switch (options.instrument) {
    case 'guitar-6':
    case 'guitar-7':
    case 'ukulele':
      return fuseGuitarOrUkuleleNotes(specialist, muscriptor, options);
    case 'bass-4':
    case 'bass-5':
      return fuseBassNotes(specialist, muscriptor, options);
    case 'piano':
      return fuseFullMixPianoNotes(specialist, muscriptor, options);
    case 'vocals':
      return fuseFullMixVocalNotes(specialist, muscriptor);
    default:
      return [...specialist];
  }
}
