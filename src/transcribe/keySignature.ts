import { parseChordSymbol, pitchToSemitone } from '../music/pitch';
import type { RawChordSpan, RawNoteCandidate } from './engine/types';

// Krumhansl-Kessler (1990) major and minor pitch-class key profiles
const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
] as const;
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
] as const;

const MAJOR_SCALE_OFFSETS = new Set([0, 2, 4, 5, 7, 9, 11]);
const MINOR_SCALE_OFFSETS = new Set([0, 2, 3, 5, 7, 8, 10, 11]); // natural + harmonic leading tone

export interface DetectedKeySignature {
  /** Human musician label (e.g. `G`, `Bb`, `Em`, `F#m`). */
  label: string;
  /** `@coderline/alphatab@1.9.0`-verified `\ks` token (e.g. `G`, `Bb`, `Eminor`, `F#minor`). */
  alphaTexToken: string;
  /** Circle-of-fifths accidental count (`-5..+6`: negative = flats, positive = sharps). */
  fifths: number;
  mode: 'major' | 'minor';
  /** Pitch class `0..11` (`0 = C .. 11 = B`). */
  tonicPc: number;
  preferFlats: boolean;
  /** Normalized consensus score (`0..1`). */
  confidence: number;
}

interface KeyTableEntry {
  tonicPc: number;
  mode: 'major' | 'minor';
  label: string;
  alphaTexToken: string;
  fifths: number;
  preferFlats: boolean;
}

// Practical 24-key circle-of-fifths table (-5..+6) using verified alphaTex tokens
export const CANONICAL_KEY_SIGNATURES: readonly KeyTableEntry[] = [
  // Major keys (0..11)
  { tonicPc: 0, mode: 'major', label: 'C', alphaTexToken: 'C', fifths: 0, preferFlats: false },
  { tonicPc: 1, mode: 'major', label: 'Db', alphaTexToken: 'Db', fifths: -5, preferFlats: true },
  { tonicPc: 2, mode: 'major', label: 'D', alphaTexToken: 'D', fifths: 2, preferFlats: false },
  { tonicPc: 3, mode: 'major', label: 'Eb', alphaTexToken: 'Eb', fifths: -3, preferFlats: true },
  { tonicPc: 4, mode: 'major', label: 'E', alphaTexToken: 'E', fifths: 4, preferFlats: false },
  { tonicPc: 5, mode: 'major', label: 'F', alphaTexToken: 'F', fifths: -1, preferFlats: true },
  { tonicPc: 6, mode: 'major', label: 'F#', alphaTexToken: 'F#', fifths: 6, preferFlats: false },
  { tonicPc: 7, mode: 'major', label: 'G', alphaTexToken: 'G', fifths: 1, preferFlats: false },
  { tonicPc: 8, mode: 'major', label: 'Ab', alphaTexToken: 'Ab', fifths: -4, preferFlats: true },
  { tonicPc: 9, mode: 'major', label: 'A', alphaTexToken: 'A', fifths: 3, preferFlats: false },
  { tonicPc: 10, mode: 'major', label: 'Bb', alphaTexToken: 'Bb', fifths: -2, preferFlats: true },
  { tonicPc: 11, mode: 'major', label: 'B', alphaTexToken: 'B', fifths: 5, preferFlats: false },
  // Minor keys (0..11) — alphaTab 1.9 requires `Xminor` syntax (not `Xm`)
  { tonicPc: 0, mode: 'minor', label: 'Cm', alphaTexToken: 'Cminor', fifths: -3, preferFlats: true },
  { tonicPc: 1, mode: 'minor', label: 'C#m', alphaTexToken: 'C#minor', fifths: 4, preferFlats: false },
  { tonicPc: 2, mode: 'minor', label: 'Dm', alphaTexToken: 'Dminor', fifths: -1, preferFlats: true },
  { tonicPc: 3, mode: 'minor', label: 'Ebm', alphaTexToken: 'Ebminor', fifths: -6, preferFlats: true },
  { tonicPc: 4, mode: 'minor', label: 'Em', alphaTexToken: 'Eminor', fifths: 1, preferFlats: false },
  { tonicPc: 5, mode: 'minor', label: 'Fm', alphaTexToken: 'Fminor', fifths: -4, preferFlats: true },
  { tonicPc: 6, mode: 'minor', label: 'F#m', alphaTexToken: 'F#minor', fifths: 3, preferFlats: false },
  { tonicPc: 7, mode: 'minor', label: 'Gm', alphaTexToken: 'Gminor', fifths: -2, preferFlats: true },
  { tonicPc: 8, mode: 'minor', label: 'G#m', alphaTexToken: 'G#minor', fifths: 5, preferFlats: false },
  { tonicPc: 9, mode: 'minor', label: 'Am', alphaTexToken: 'Aminor', fifths: 0, preferFlats: false },
  { tonicPc: 10, mode: 'minor', label: 'Bbm', alphaTexToken: 'Bbminor', fifths: -5, preferFlats: true },
  { tonicPc: 11, mode: 'minor', label: 'Bm', alphaTexToken: 'Bminor', fifths: 2, preferFlats: false },
] as const;

function pearsonCorrelation(histogram: readonly number[], profile: readonly number[], shift: number): number {
  let meanH = 0;
  let meanP = 0;
  for (let i = 0; i < 12; i += 1) {
    meanH += histogram[i];
    meanP += profile[i];
  }
  meanH /= 12;
  meanP /= 12;

  let num = 0;
  let denH = 0;
  let denP = 0;
  for (let i = 0; i < 12; i += 1) {
    const dh = histogram[(i + shift) % 12] - meanH;
    const dp = profile[i] - meanP;
    num += dh * dp;
    denH += dh * dh;
    denP += dp * dp;
  }

  const denom = Math.sqrt(denH * denP);
  return denom > 1e-12 ? num / denom : 0;
}

interface ParsedChordEvidence {
  rootPc: number;
  isMinor: boolean;
  isMajorish: boolean;
  isDim: boolean;
  weight: number;
  isBoundary: boolean;
}

function extractChordEvidence(chords: readonly RawChordSpan[] | undefined): ParsedChordEvidence[] {
  if (!chords || chords.length === 0) return [];
  const list: ParsedChordEvidence[] = [];
  for (let i = 0; i < chords.length; i += 1) {
    const span = chords[i];
    const parsed = parseChordSymbol(span.label, 'intl');
    if (!parsed) continue;
    const dur = Math.max(0.15, span.endSec - span.startSec);
    const suffix = parsed.suffix;
    const isDim = /^(?:dim|m7b5)/i.test(suffix);
    const isMinor = !isDim && /^m(?!aj)/i.test(suffix);
    const isMajorish = !isMinor && !isDim;
    list.push({
      rootPc: pitchToSemitone(parsed.root),
      isMinor,
      isMajorish,
      isDim,
      weight: dur,
      isBoundary: i === 0 || i === chords.length - 1,
    });
  }
  return list;
}

/**
 * Scores how well a candidate `(tonicPc, mode)` explains a chord progression (`[-1..+1]` range):
 * rewards diatonic chord roots & qualities, tonic presence, dominant/subdominant harmony, and
 * opening/closing tonal-center anchors.
 */
function scoreChordConsensus(
  evidence: readonly ParsedChordEvidence[],
  tonicPc: number,
  mode: 'major' | 'minor',
): number {
  if (evidence.length === 0) return 0;

  let totalWeight = 0;
  let scoreSum = 0;
  const scaleOffsets = mode === 'major' ? MAJOR_SCALE_OFFSETS : MINOR_SCALE_OFFSETS;

  for (const ev of evidence) {
    const w = ev.weight * (ev.isBoundary ? 1.35 : 1.0);
    totalWeight += w;
    const rel = ((ev.rootPc - tonicPc) % 12 + 12) % 12;

    if (!scaleOffsets.has(rel)) {
      scoreSum -= 0.45 * w;
      continue;
    }

    if (mode === 'major') {
      // I (0), IV (5), V (7) major; ii (2), iii (4), vi (9) minor; vii° (11) dim
      if (rel === 0 && ev.isMajorish) scoreSum += 1.45 * w;
      else if ((rel === 5 || rel === 7) && ev.isMajorish) scoreSum += 1.0 * w;
      else if ((rel === 2 || rel === 4 || rel === 9) && ev.isMinor) scoreSum += 0.85 * w;
      else if (rel === 11 && ev.isDim) scoreSum += 0.65 * w;
      else scoreSum += 0.15 * w;
    } else {
      // i (0), iv (5) minor; v (7) minor or V (7) major; bIII (3), bVI (8), bVII (10) major; ii° (2) dim
      if (rel === 0 && ev.isMinor) scoreSum += 1.45 * w;
      else if (rel === 5 && ev.isMinor) scoreSum += 1.0 * w;
      else if (rel === 7 && (ev.isMajorish || ev.isMinor)) scoreSum += 0.95 * w;
      else if ((rel === 3 || rel === 8 || rel === 10) && ev.isMajorish) scoreSum += 0.85 * w;
      else if (rel === 2 && ev.isDim) scoreSum += 0.65 * w;
      else scoreSum += 0.15 * w;
    }
  }

  return totalWeight > 0 ? Math.max(-1, Math.min(1, scoreSum / (totalWeight * 1.25))) : 0;
}

/**
 * Deterministic pure-TS key-signature estimator combining Krumhansl-Schmuckler pitch-class
 * profiling with `chords_lvc` tonal-center consensus.
 * Returns `null` only when there are zero usable notes and zero usable chords.
 */
export function estimateKeySignature(
  notes: readonly RawNoteCandidate[],
  chords?: readonly RawChordSpan[],
): DetectedKeySignature | null {
  const histogram = new Array<number>(12).fill(0);
  let totalNoteWeight = 0;
  let distinctPitchClasses = 0;

  for (const n of notes) {
    if (!Number.isFinite(n.midiPitch) || !Number.isFinite(n.startSec) || !Number.isFinite(n.endSec)) {
      continue;
    }
    const dur = Math.max(0.05, Math.min(4.0, n.endSec - n.startSec));
    const conf = Math.max(0.15, Math.min(1.0, Number.isFinite(n.confidence) ? n.confidence : 0.5));
    const w = dur * conf;
    const pc = ((Math.round(n.midiPitch) % 12) + 12) % 12;
    if (histogram[pc] === 0) distinctPitchClasses += 1;
    histogram[pc] += w;
    totalNoteWeight += w;
  }

  const chordEvidence = extractChordEvidence(chords);
  const hasNotes = totalNoteWeight > 0;
  const hasChords = chordEvidence.length > 0;

  // Require either chord evidence or >= 3 distinct pitch classes to infer a reliable key signature
  if (!hasChords && (!hasNotes || distinctPitchClasses < 3)) {
    return null;
  }

  let bestEntry = CANONICAL_KEY_SIGNATURES[0];
  let bestScore = -Infinity;

  for (const entry of CANONICAL_KEY_SIGNATURES) {
    const profile = entry.mode === 'major' ? MAJOR_PROFILE : MINOR_PROFILE;
    const noteCorr = hasNotes ? pearsonCorrelation(histogram, profile, entry.tonicPc) : 0;
    const chordScore = hasChords ? scoreChordConsensus(chordEvidence, entry.tonicPc, entry.mode) : 0;

    let combined: number;
    if (hasNotes && hasChords) {
      combined = 0.55 * noteCorr + 0.45 * chordScore;
    } else if (hasNotes) {
      combined = noteCorr;
    } else {
      combined = chordScore;
    }

    if (combined > bestScore + 1e-9) {
      bestScore = combined;
      bestEntry = entry;
    }
  }

  // Fallback to C major cleanly if correlation is weak/atonal
  if (bestScore < 0.2) {
    const cMaj = CANONICAL_KEY_SIGNATURES[0];
    return {
      ...cMaj,
      confidence: Math.max(0, Math.round(bestScore * 1000) / 1000),
    };
  }

  return {
    ...bestEntry,
    confidence: Math.round(Math.max(0, Math.min(1, bestScore)) * 1000) / 1000,
  };
}

/**
 * Given an authoritative major key-signature accidental count (`fifths` from `-5..+6`, e.g. from
 * `pm2s-key.onnx`), chooses between the major key and its relative minor (sharing identical
 * accidentals and `preferFlats`) using Krumhansl-Kessler + `chords_lvc` tonic consensus.
 */
export function disambiguateRelativeMajorMinor(
  majorIndex0To11: number,
  notes: readonly RawNoteCandidate[],
  chords?: readonly RawChordSpan[],
  confidence = 0.85,
): DetectedKeySignature {
  const safeMajorIdx = ((Math.trunc(majorIndex0To11) % 12) + 12) % 12;
  const majorEntry = CANONICAL_KEY_SIGNATURES[safeMajorIdx];
  const minorTonicPc = (majorEntry.tonicPc + 9) % 12;
  const minorEntry = CANONICAL_KEY_SIGNATURES.find(
    (entry) => entry.mode === 'minor' && entry.tonicPc === minorTonicPc,
  );
  if (!minorEntry) {
    return {
      ...majorEntry,
      confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 1000) / 1000,
    };
  }

  const histogram = new Array<number>(12).fill(0);
  let totalNoteWeight = 0;
  for (const n of notes) {
    if (!Number.isFinite(n.midiPitch) || !Number.isFinite(n.startSec) || !Number.isFinite(n.endSec)) {
      continue;
    }
    const dur = Math.max(0.05, Math.min(4.0, n.endSec - n.startSec));
    const conf = Math.max(0.15, Math.min(1.0, Number.isFinite(n.confidence) ? n.confidence : 0.5));
    const pc = ((Math.round(n.midiPitch) % 12) + 12) % 12;
    histogram[pc] += dur * conf;
    totalNoteWeight += dur * conf;
  }

  const chordEvidence = extractChordEvidence(chords);
  const hasNotes = totalNoteWeight > 0;
  const hasChords = chordEvidence.length > 0;

  if (!hasNotes && !hasChords) {
    return {
      ...majorEntry,
      confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 1000) / 1000,
    };
  }

  const majorNoteScore = hasNotes ? pearsonCorrelation(histogram, MAJOR_PROFILE, majorEntry.tonicPc) : 0;
  const minorNoteScore = hasNotes ? pearsonCorrelation(histogram, MINOR_PROFILE, minorEntry.tonicPc) : 0;
  const majorChordScore = hasChords
    ? scoreChordConsensus(chordEvidence, majorEntry.tonicPc, 'major')
    : 0;
  const minorChordScore = hasChords
    ? scoreChordConsensus(chordEvidence, minorEntry.tonicPc, 'minor')
    : 0;

  const majorTotal =
    hasNotes && hasChords
      ? 0.55 * majorNoteScore + 0.45 * majorChordScore
      : hasNotes
        ? majorNoteScore
        : majorChordScore;
  const minorTotal =
    hasNotes && hasChords
      ? 0.55 * minorNoteScore + 0.45 * minorChordScore
      : hasNotes
        ? minorNoteScore
        : minorChordScore;

  // Require a clear margin to pick relative minor so ambiguous major pieces stay major
  const picked = minorTotal > majorTotal + 0.06 ? minorEntry : majorEntry;
  return {
    ...picked,
    preferFlats: majorEntry.preferFlats,
    fifths: majorEntry.fifths,
    confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 1000) / 1000,
  };
}
