import type {
  DraftTabBar,
  DraftTabDocument,
  DraftTabEvent,
  DraftTabNote,
  HandPosition,
  MusicalTranscribeSettings,
  NoteArticulation,
} from './draftDocument';
import type { QuantizationResult, QuantizedPitchNote } from './quantizer';
import {
  getMaxFretForInstrument,
  resolveTuning,
  type ResolvedTuning,
} from './tunings';

export const MAX_NECK_FRET = 24;
const MAX_CANDIDATES_PER_SLOT = 24;

interface NoteAssignment {
  midiPitch: number;
  string: number; // 1-based (1 = highest string, N = lowest string)
  fret: number; // 0..(MAX_NECK_FRET - capo)
  confidence: number;
  tieFromPrev?: boolean;
  tieToNext?: boolean;
  ringEndStep?: number;
  articulation?: NoteArticulation;
  /** True when this assignment matches Guitab's audio-detected `(string, fret)`. */
  matchedDetected?: boolean;
}

interface SlotCandidate {
  assignments: NoteAssignment[];
  emissionCost: number;
  anchorFret: number;
  meanString: number;
}

function getHandPositionTarget(pos: HandPosition): {
  targetFret: number;
  openStringBonus: number;
  highFretSlope: number;
} {
  switch (pos) {
    case 'open':
      return { targetFret: 1.5, openStringBonus: -2.4, highFretSlope: 0.75 };
    case 'low':
      return { targetFret: 3.0, openStringBonus: -0.6, highFretSlope: 0.65 };
    case 'mid':
      return { targetFret: 7.0, openStringBonus: 1.2, highFretSlope: 0.55 };
    case 'high':
      return { targetFret: 12.0, openStringBonus: 2.2, highFretSlope: 0.45 };
  }
}

function getPlayablePositionsForPitch(
  midiPitch: number,
  tuning: ResolvedTuning,
): Array<{ string: number; fret: number }> {
  const maxFret = Math.max(0, getMaxFretForInstrument(tuning.instrument) - tuning.capo);
  const positions: Array<{ string: number; fret: number }> = [];

  for (let sIdx = 0; sIdx < tuning.midiHighToLow.length; sIdx += 1) {
    const openPitch = tuning.midiHighToLow[sIdx] + tuning.capo;
    const fret = midiPitch - openPitch;
    if (fret >= 0 && fret <= maxFret) {
      positions.push({ string: sIdx + 1, fret });
    }
  }
  return positions;
}

function scoreCandidate(
  assignments: NoteAssignment[],
  handPosition: HandPosition,
  preferDetectedFingerings: boolean,
  tuning: ResolvedTuning,
): SlotCandidate {
  const { targetFret, openStringBonus, highFretSlope } = getHandPositionTarget(handPosition);

  let cost = 0;
  let frettedSum = 0;
  let frettedCount = 0;
  let minFretted = Infinity;
  let maxFretted = -Infinity;
  let stringSum = 0;

  for (const a of assignments) {
    stringSum += a.string;
    if (preferDetectedFingerings && a.matchedDetected) {
      // Strong emission reward locks onto audio-matched (string, fret) while preserving collision safety
      cost -= 25.0;
    }
    if (a.fret === 0) {
      cost += preferDetectedFingerings ? 0 : openStringBonus;
    } else {
      frettedSum += a.fret;
      frettedCount += 1;
      if (a.fret < minFretted) minFretted = a.fret;
      if (a.fret > maxFretted) maxFretted = a.fret;
      cost += Math.abs(a.fret - targetFret) * (preferDetectedFingerings ? 0.15 : highFretSlope);
      // Mild ergonomic penalty above 15th fret unless in high position
      if (a.fret > 15 && handPosition !== 'high' && !preferDetectedFingerings) {
        cost += (a.fret - 15) * 0.6;
      }
    }
  }

  // Multi-note chord ergonomics: fret span + natural low-to-high string ordering
  if (assignments.length > 1) {
    if (frettedCount >= 2) {
      const span = maxFretted - minFretted;
      if (span <= 3) {
        cost += span * 0.35;
      } else if (span <= 5) {
        cost += 1.05 + (span - 3) * 2.2;
      } else {
        // Hard penalty for physically uncomfortable >5-fret stretches
        cost += 5.5 + (span - 5) * 6.0;
      }
    }

    // Prefer lower pitches on lower-pitched open strings (safe for non-monotonic re-entrant tunings like High-G Ukulele)
    for (let i = 0; i < assignments.length - 1; i += 1) {
      for (let j = i + 1; j < assignments.length; j += 1) {
        const low = assignments[i];
        const high = assignments[j];
        const lowOpenMidi = tuning.midiHighToLow[low.string - 1] ?? 0;
        const highOpenMidi = tuning.midiHighToLow[high.string - 1] ?? 0;
        if (low.midiPitch < high.midiPitch && lowOpenMidi > highOpenMidi) {
          cost += 2.5;
        }
      }
    }

    // Mild preference for compact adjacent-string chord voicings
    let minStr = Infinity;
    let maxStr = -Infinity;
    for (const a of assignments) {
      if (a.string < minStr) minStr = a.string;
      if (a.string > maxStr) maxStr = a.string;
    }
    const skippedStrings = Math.max(0, maxStr - minStr + 1 - assignments.length);
    cost += skippedStrings * 0.4;
  }

  const anchorFret = frettedCount > 0 ? frettedSum / frettedCount : 0;
  const meanString = stringSum / Math.max(1, assignments.length);

  return {
    assignments,
    emissionCost: cost,
    anchorFret,
    meanString,
  };
}

/**
 * Enumerates valid, strictly collision-free fingerings for one simultaneous chord/note slot.
 * If a raw polyphonic cluster cannot fit simultaneously on distinct strings, prunes the lowest-
 * confidence note iteratively until a playable collision-free chord exists.
 */
function buildSlotCandidates(
  notes: readonly QuantizedPitchNote[],
  tuning: ResolvedTuning,
  handPosition: HandPosition,
  lockedTies: ReadonlyMap<number, { string: number; fret: number }>,
  preferDetectedFingerings: boolean,
): SlotCandidate[] {
  // Filter to playable notes within tuning + capo range
  const playable = notes
    .map((n) => ({
      note: n,
      positions: getPlayablePositionsForPitch(n.midiPitch, tuning),
    }))
    .filter((item) => item.positions.length > 0);

  if (playable.length === 0) return [];

  // Never allow more simultaneous notes than strings on the instrument
  let working = playable;
  if (working.length > tuning.stringCount) {
    working = [...working]
      .sort((a, b) => b.note.confidence - a.note.confidence)
      .slice(0, tuning.stringCount)
      .sort((a, b) => a.note.midiPitch - b.note.midiPitch);
  }

  while (working.length > 0) {
    const results: SlotCandidate[] = [];
    const usedStrings = new Set<number>();
    const chosen: NoteAssignment[] = [];

    // Order most constrained notes (fewest playable string options) first to prune DFS fast
    const ordered = [...working].sort((a, b) => a.positions.length - b.positions.length);

    const dfs = (idx: number) => {
      if (idx === ordered.length) {
        const sortedAssign = [...chosen].sort((a, b) => a.midiPitch - b.midiPitch);
        results.push(scoreCandidate(sortedAssign, handPosition, preferDetectedFingerings, tuning));
        return;
      }

      const item = ordered[idx];
      const tieLock = item.note.tieFromPrev ? lockedTies.get(item.note.midiPitch) : undefined;

      const candidatePositions = tieLock
        ? item.positions.filter((p) => p.string === tieLock.string && p.fret === tieLock.fret)
        : item.positions;

      const effectivePositions =
        candidatePositions.length > 0 ? candidatePositions : item.positions;

      for (const pos of effectivePositions) {
        if (usedStrings.has(pos.string)) continue;
        usedStrings.add(pos.string);
        const matchedDetected =
          preferDetectedFingerings &&
          item.note.detectedString === pos.string &&
          item.note.detectedFret === pos.fret;
        chosen.push({
          midiPitch: item.note.midiPitch,
          string: pos.string,
          fret: pos.fret,
          confidence: item.note.confidence,
          ...(item.note.tieFromPrev ? { tieFromPrev: true } : {}),
          ...(item.note.tieToNext ? { tieToNext: true } : {}),
          ...(item.note.ringEndStep !== undefined ? { ringEndStep: item.note.ringEndStep } : {}),
          ...(item.note.articulation ? { articulation: { ...item.note.articulation } } : {}),
          ...(matchedDetected ? { matchedDetected: true } : {}),
        });
        dfs(idx + 1);
        chosen.pop();
        usedStrings.delete(pos.string);
      }
    };

    dfs(0);

    if (results.length > 0) {
      results.sort((a, b) => a.emissionCost - b.emissionCost);
      return results.slice(0, MAX_CANDIDATES_PER_SLOT);
    }

    // No collision-free fingering existed for this chord size: drop lowest-confidence non-tied note
    let dropIdx = 0;
    let lowestScore = Infinity;
    for (let i = 0; i < working.length; i += 1) {
      const score = working[i].note.confidence + (working[i].note.tieFromPrev ? 2 : 0);
      if (score < lowestScore) {
        lowestScore = score;
        dropIdx = i;
      }
    }
    working = working.filter((_, i) => i !== dropIdx);
  }

  return [];
}

function transitionCost(
  prev: SlotCandidate,
  curr: SlotCandidate,
  deltaSec: number,
  prevTieLookup: ReadonlyMap<number, { string: number; fret: number }>,
): number {
  let cost = 0;

  // Hard penalty if a tied continuation note jumps strings/frets
  for (const a of curr.assignments) {
    if (a.tieFromPrev) {
      const prevPos = prevTieLookup.get(a.midiPitch);
      if (prevPos && (prevPos.string !== a.string || prevPos.fret !== a.fret)) {
        cost += 1000;
      }
    }
  }

  // Hand shift distance weighted by how fast the transition occurs
  const speedWeight = deltaSec <= 0.18 ? 1.5 : deltaSec <= 0.4 ? 1.0 : deltaSec <= 1.0 ? 0.6 : 0.25;
  const fretJump = Math.abs(curr.anchorFret - prev.anchorFret);
  if (curr.anchorFret > 0 && prev.anchorFret > 0) {
    cost += fretJump * 0.9 * speedWeight;
    if (fretJump > 4) {
      cost += (fretJump - 4) * 1.4 * speedWeight;
    }
  } else {
    // Open-string transition still mildly prefers nearby hand region
    cost += fretJump * 0.2 * speedWeight;
  }

  // Smooth string transitions for melodic lines
  const stringJump = Math.abs(curr.meanString - prev.meanString);
  cost += stringJump * 0.28 * speedWeight;

  return cost;
}

/**
 * Pure-TS Viterbi / DP Fretboard Solver (`< 5 ms`, zero DOM, zero ML coupling).
 *
 * Maps quantized bars onto playable `(string, fret)` positions for 6-String Guitar
 * or 4-String Bass, honoring tuning presets/custom, capo `0..12`, hand-position preference,
 * tie continuity, and strictly guaranteeing zero simultaneous same-string collisions.
 */
export function solveFretboard(
  quantized: QuantizationResult,
  settings: Pick<
    MusicalTranscribeSettings,
    | 'instrument'
    | 'tuningId'
    | 'customTuning'
    | 'capo'
    | 'handPosition'
    | 'title'
    | 'showChords'
    | 'twoVoiceGuitar'
    | 'useDetectedFingerings'
  >,
): DraftTabDocument {
  const tuning = resolveTuning({
    instrument: settings.instrument,
    tuningId: settings.tuningId,
    customTuning: settings.customTuning,
    capo: settings.capo,
  });

  const preferDetectedFingerings = Boolean(
    settings.useDetectedFingerings &&
      tuning.instrument === 'guitar-6' &&
      tuning.tuningId === 'guitar-standard' &&
      tuning.capo === 0,
  );

  // Flatten all quantized slots across bars for a global Viterbi pass
  interface FlatSlotRef {
    barIndex: number;
    step: number;
    durationSteps: number;
    onsetSec: number;
    notes: QuantizedPitchNote[];
  }

  const flatSlots: FlatSlotRef[] = [];
  for (const bar of quantized.bars) {
    for (const slot of bar.slots) {
      flatSlots.push({
        barIndex: bar.barIndex,
        step: slot.step,
        durationSteps: slot.durationSteps,
        onsetSec: slot.onsetSec,
        notes: slot.notes,
      });
    }
  }

  // Precompute candidates per slot (retaining slots that have at least one playable note)
  const solvedCandidates: Array<{ ref: FlatSlotRef; candidates: SlotCandidate[] }> = [];
  const emptyTieMap = new Map<number, { string: number; fret: number }>();

  for (const ref of flatSlots) {
    const candidates = buildSlotCandidates(
      ref.notes,
      tuning,
      settings.handPosition,
      emptyTieMap,
      preferDetectedFingerings,
    );
    if (candidates.length > 0) {
      solvedCandidates.push({ ref, candidates });
    }
  }

  // Run Viterbi DP across all playable slots
  const chosenPerSlot: SlotCandidate[] = new Array(solvedCandidates.length);

  if (solvedCandidates.length > 0) {
    const dpCosts: Float64Array[] = [];
    const backPtrs: Int32Array[] = [];

    const firstCands = solvedCandidates[0].candidates;
    const initCosts = new Float64Array(firstCands.length);
    for (let j = 0; j < firstCands.length; j += 1) {
      initCosts[j] = firstCands[j].emissionCost;
    }
    dpCosts.push(initCosts);
    backPtrs.push(new Int32Array(firstCands.length).fill(-1));

    for (let t = 1; t < solvedCandidates.length; t += 1) {
      const prevEntry = solvedCandidates[t - 1];
      const currEntry = solvedCandidates[t];
      const deltaSec = Math.max(0.02, currEntry.ref.onsetSec - prevEntry.ref.onsetSec);
      const prevCosts = dpCosts[t - 1];

      const curCosts = new Float64Array(currEntry.candidates.length);
      const curBack = new Int32Array(currEntry.candidates.length);

      // Build tie lookup per previous candidate once
      const prevTieMaps = prevEntry.candidates.map((cand) => {
        const m = new Map<number, { string: number; fret: number }>();
        for (const a of cand.assignments) {
          m.set(a.midiPitch, { string: a.string, fret: a.fret });
        }
        return m;
      });

      for (let j = 0; j < currEntry.candidates.length; j += 1) {
        const currCand = currEntry.candidates[j];
        let bestTotal = Infinity;
        let bestPrev = 0;

        for (let i = 0; i < prevEntry.candidates.length; i += 1) {
          const total =
            prevCosts[i] +
            transitionCost(prevEntry.candidates[i], currCand, deltaSec, prevTieMaps[i]);
          if (total < bestTotal) {
            bestTotal = total;
            bestPrev = i;
          }
        }

        curCosts[j] = bestTotal + currCand.emissionCost;
        curBack[j] = bestPrev;
      }

      dpCosts.push(curCosts);
      backPtrs.push(curBack);
    }

    // Backtrack optimal path
    const lastIdx = solvedCandidates.length - 1;
    const lastCosts = dpCosts[lastIdx];
    let bestState = 0;
    for (let j = 1; j < lastCosts.length; j += 1) {
      if (lastCosts[j] < lastCosts[bestState]) {
        bestState = j;
      }
    }

    for (let t = lastIdx; t >= 0; t -= 1) {
      chosenPerSlot[t] = solvedCandidates[t].candidates[bestState];
      bestState = backPtrs[t][bestState];
    }
  }

  // Re-assemble into DraftTabBar[] with deterministic note/event IDs and exact tie consistency
  const eventsByBar = new Map<number, DraftTabEvent[]>();
  let totalNoteCount = 0;

  for (let t = 0; t < solvedCandidates.length; t += 1) {
    const ref = solvedCandidates[t].ref;
    const chosen = chosenPerSlot[t];
    const barEvents = eventsByBar.get(ref.barIndex) ?? [];
    const eventIdx = barEvents.length;

    const draftNotes: DraftTabNote[] = chosen.assignments.map((a, nIdx) => {
      // Post-validate legato slide strictly against the next solved slot on the SAME string & direction
      let articulation: NoteArticulation | undefined = a.articulation ? { ...a.articulation } : undefined;
      if (articulation?.slideOut) {
        const nextChosen = t + 1 < solvedCandidates.length ? chosenPerSlot[t + 1] : null;
        const targetOnSameString = nextChosen?.assignments.find(
          (na) => !na.tieFromPrev && na.string === a.string,
        );
        const validSlide =
          Boolean(targetOnSameString) &&
          ((articulation.slideOut === 'up' && targetOnSameString!.fret > a.fret) ||
            (articulation.slideOut === 'down' && targetOnSameString!.fret < a.fret));
        if (!validSlide) {
          delete articulation.slideOut;
          if (!articulation.bendSemitones) {
            articulation = undefined;
          }
        }
      }

      return {
        id: `b${ref.barIndex}-e${eventIdx}-n${nIdx}-s${a.string}`,
        midiPitch: a.midiPitch,
        string: a.string,
        fret: a.fret,
        confidence: a.confidence,
        ...(a.tieFromPrev ? { tieFromPrev: true } : {}),
        ...(a.tieToNext ? { tieToNext: true } : {}),
        ...(a.ringEndStep !== undefined ? { ringEndStep: a.ringEndStep } : {}),
        ...(articulation ? { articulation } : {}),
      };
    });

    // Count fresh note attacks (exclude pure tie continuations so note count matches musical notes)
    for (const n of draftNotes) {
      if (!n.tieFromPrev) {
        totalNoteCount += 1;
      }
    }

    barEvents.push({
      id: `b${ref.barIndex}-e${eventIdx}`,
      step: ref.step,
      durationSteps: ref.durationSteps,
      notes: draftNotes,
    });
    eventsByBar.set(ref.barIndex, barEvents);
  }

  const bars: DraftTabBar[] = quantized.bars.map((qb) => ({
    barIndex: qb.barIndex,
    grid: qb.grid,
    stepsPerBar: qb.stepsPerBar,
    events: eventsByBar.get(qb.barIndex) ?? [],
    ...(qb.chords && qb.chords.length > 0 ? { chords: qb.chords.map((c) => ({ ...c })) } : {}),
    ...(typeof qb.tempoBpm === 'number' ? { tempoBpm: qb.tempoBpm } : {}),
  }));

  // Drop all bars if every single note was filtered out as out-of-range, and trim trailing empty bars
  let finalBars = totalNoteCount > 0 ? bars : [];
  while (finalBars.length > 1 && finalBars[finalBars.length - 1].events.length === 0) {
    finalBars = finalBars.slice(0, -1);
  }

  return {
    version: 1,
    title: settings.title?.trim() || 'Transcribed Draft',
    instrument: tuning.instrument,
    tuningId: tuning.tuningId,
    tuningLabel: tuning.label,
    shortTuningLowToHigh: tuning.shortNotesLowToHigh,
    stringCount: tuning.stringCount,
    stringNotesHighToLow: tuning.notesHighToLow,
    stringMidiHighToLow: tuning.midiHighToLow,
    asciiLabelsHighToLow: tuning.asciiLabelsHighToLow,
    capo: tuning.capo,
    bpm: quantized.bpm,
    meter: quantized.meter,
    timingGrid: quantized.timingGrid,
    usedTempoDrift: quantized.usedTempoDrift,
    showChords: settings.showChords !== false,
    twoVoiceGuitar: settings.twoVoiceGuitar !== false,
    bars: finalBars,
    totalNoteCount,
  };
}
