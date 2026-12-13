import type * as AlphaTabTypes from '@coderline/alphatab/core';
import type { SongMetadata } from '../../db/schema';
import { formatMidiTuning } from '../../music/intakeInference';
import { loadAlphaTab, type AlphaTabModule } from '../alphaTabLoader';
import type { DefaultInstrument } from '../musicPreferences';
import { formatDurationSeconds } from './audioTags';

export interface ScoreHarvestResult {
  title?: string;
  metadata: Partial<SongMetadata>;
  defaultTrackIndex?: number;
  embeddedLyrics?: string;
}

const QUARTER_NOTE_TICKS = 960;
const MAX_PLAYED_BARS_GUARD = 4000;

function scoreTrackForInstrument(
  track: AlphaTabTypes.model.Track,
  instrument: DefaultInstrument,
): number {
  if (instrument === 'none') return 0;

  const name = (track.name || '').replace(/\u00a0/g, ' ').toLowerCase();
  const program = track.playbackInfo?.program ?? -1;
  const isPerc = Boolean(track.isPercussion || track.playbackInfo?.primaryChannel === 9);
  const firstStaff = track.staves[0];
  const tunings = firstStaff?.tuning ?? [];
  const stringCount = tunings.length;
  const lowestMidi = stringCount > 0 ? Math.min(...tunings) : -1;

  let score = 0;

  switch (instrument) {
    case 'drums': {
      if (isPerc) score += 100;
      if (/\b(drum|drums|percussion|kit|bater|bic[ií])\b/i.test(name)) score += 60;
      return score;
    }

    case 'bass': {
      if (isPerc) return 0;
      if (program >= 32 && program <= 39) score += 70;
      if (stringCount >= 4 && stringCount <= 5 && lowestMidi > 0 && lowestMidi <= 36) score += 65;
      if (/\b(bass|basa|baskytar|contrabass|upright)\b/i.test(name)) score += 60;
      if (/\bguitar\b/i.test(name) && !/\bbass\b/i.test(name)) score -= 40;
      return score;
    }

    case 'guitar': {
      if (isPerc) return 0;
      if (program >= 24 && program <= 31) score += 70;
      if (stringCount >= 6 && stringCount <= 8 && lowestMidi >= 30 && lowestMidi <= 52) score += 65;
      if (/\b(guitar|gtr|kytar|lead|rhythm|acoustic|electric|clean|distort|overdrive)\b/i.test(name)) {
        score += 55;
      }
      if (/\bbass\b/i.test(name)) score -= 60;
      return score;
    }

    case 'vocals': {
      if (isPerc) return 0;
      if ((program >= 52 && program <= 54) || program === 85 || program === 91) score += 70;
      if (/\b(vocal|vocals|voice|vox|sing|singer|melody|zp[eě]v|hlasy?)\b/i.test(name)) score += 75;
      if (trackHasEmbeddedLyrics(track)) score += 50;
      return score;
    }

    case 'piano': {
      if (isPerc) return 0;
      if ((program >= 0 && program <= 7) || (program >= 16 && program <= 23)) score += 70;
      if (/\b(piano|keys|keyboard|synth|organ|rhodes|klav[ií]r)\b/i.test(name)) score += 65;
      return score;
    }
  }
}

function trackHasEmbeddedLyrics(track: AlphaTabTypes.model.Track): boolean {
  for (const staff of track.staves) {
    for (const bar of staff.bars) {
      for (const voice of bar.voices) {
        for (const beat of voice.beats) {
          if (beat.lyrics && beat.lyrics.some((s) => Boolean(s && s.trim()))) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * Reconstructs readable lyric lines from alphaTab beat.lyrics syllables.
 */
export function extractLyricsFromAlphaTabScore(score: AlphaTabTypes.model.Score): string | undefined {
  // Prefer tracks whose name mentions vocals, else first track with beat lyrics
  const candidates = score.tracks
    .slice()
    .sort((a, b) => {
      const aVox = /\b(vocal|voice|vox|sing|zp[eě]v)\b/i.test(a.name || '') ? 1 : 0;
      const bVox = /\b(vocal|voice|vox|sing|zp[eě]v)\b/i.test(b.name || '') ? 1 : 0;
      return bVox - aVox;
    });

  for (const track of candidates) {
    const lines: string[] = [];
    let currentLine = '';
    let joinWithoutSpace = false;

    const flushLine = () => {
      const cleaned = currentLine.replace(/\s+/g, ' ').trim();
      if (cleaned) lines.push(cleaned);
      currentLine = '';
      joinWithoutSpace = false;
    };

    for (const staff of track.staves) {
      for (let barIdx = 0; barIdx < staff.bars.length; barIdx += 1) {
        const bar = staff.bars[barIdx];
        const mb = score.masterBars[barIdx];
        if (mb?.section?.text && currentLine.trim()) {
          flushLine();
        }
        const voice = bar.voices[0];
        if (!voice) continue;
        for (const beat of voice.beats) {
          if (!beat.lyrics || beat.lyrics.length === 0) continue;
          const rawSyllable = beat.lyrics.find((s) => Boolean(s && s.trim()));
          if (!rawSyllable) continue;

          const parts = rawSyllable.replace(/\r\n?/g, '\n').split('\n');
          for (let p = 0; p < parts.length; p += 1) {
            if (p > 0) flushLine();
            const token = parts[p].trim();
            if (!token) continue;
            const continuesWord = token.endsWith('-');
            const displayToken = continuesWord ? token.slice(0, -1) : token;
            if (!displayToken) continue;

            if (currentLine.length === 0 || joinWithoutSpace) {
              currentLine += displayToken;
            } else {
              currentLine += ` ${displayToken}`;
            }
            joinWithoutSpace = continuesWord;
          }
        }
        // Gentle line break every 4 bars if no explicit line breaks exist
        if (currentLine.length >= 64) {
          flushLine();
        }
      }
    }
    flushLine();

    if (lines.length > 0) {
      return lines.join('\n');
    }
  }

  return undefined;
}

/**
 * Computes approximate playback duration in seconds by walking `score.masterBars`,
 * respecting tempo automations and repeat blocks (with a hard loop guard).
 */
export function computeScoreDurationSeconds(score: AlphaTabTypes.model.Score): number | undefined {
  const masterBars = score.masterBars;
  if (!masterBars || masterBars.length === 0) return undefined;

  let currentBpm =
    typeof score.tempo === 'number' && Number.isFinite(score.tempo) && score.tempo > 0
      ? score.tempo
      : 120;

  let totalSeconds = 0;
  let idx = 0;
  let repeatStartIdx = 0;
  const repeatCountsDone = new Map<number, number>();
  let steps = 0;

  while (idx < masterBars.length && steps < MAX_PLAYED_BARS_GUARD) {
    steps += 1;
    const mb = masterBars[idx];

    if (mb.isRepeatStart) {
      repeatStartIdx = idx;
    }

    if (mb.tempoAutomations && mb.tempoAutomations.length > 0) {
      const firstTempo = mb.tempoAutomations[0]?.value;
      if (typeof firstTempo === 'number' && Number.isFinite(firstTempo) && firstTempo >= 20) {
        currentBpm = firstTempo;
      }
    }

    const ticks =
      typeof mb.calculateDuration === 'function'
        ? mb.calculateDuration()
        : (mb.timeSignatureNumerator || 4) * (QUARTER_NOTE_TICKS * (4 / (mb.timeSignatureDenominator || 4)));

    if (Number.isFinite(ticks) && ticks > 0) {
      totalSeconds += (ticks / QUARTER_NOTE_TICKS) * (60 / currentBpm);
    }

    if (mb.isRepeatEnd && mb.repeatCount > 1) {
      const done = repeatCountsDone.get(idx) ?? 0;
      if (done + 1 < mb.repeatCount) {
        repeatCountsDone.set(idx, done + 1);
        idx = repeatStartIdx;
        continue;
      }
    }

    idx += 1;
  }

  return totalSeconds >= 1 ? totalSeconds : undefined;
}

/**
 * Headless lazy score harvester:
 * - Zero renderer mount, zero Worker spawn, zero `sonivox.sf2` fetch.
 * - Converts `.ptb` lazily via pure-TS PowerTab v1.7 converter before `ScoreLoader.loadScoreFromBytes`.
 * - Selects `defaultTrackIndex` matching `whipleash:defaultInstrument` and harvests tuning,
 *   capo, blank title, artist, BPM, time signature, computed duration, and embedded lyrics.
 */
export async function harvestScoreBytes(
  rawBytes: Uint8Array,
  fileName: string,
  defaultInstrument: DefaultInstrument = 'none',
  deps?: { loadAlphaTabFn?: () => Promise<AlphaTabModule> },
): Promise<ScoreHarvestResult> {
  try {
    let scoreBytes = rawBytes;
    let ptbHeaderLyrics: string | undefined;

    const isPtb =
      fileName.trim().toLowerCase().endsWith('.ptb') ||
      (rawBytes.byteLength >= 4 &&
        rawBytes[0] === 0x70 &&
        rawBytes[1] === 0x74 &&
        rawBytes[2] === 0x61 &&
        rawBytes[3] === 0x62);

    if (isPtb) {
      const { convertPowerTabToMusicXml } = await import('../../music/powertab');
      const converted = convertPowerTabToMusicXml(rawBytes);
      if (!converted.ok) {
        return { metadata: {} };
      }
      scoreBytes = converted.musicXmlBytes;
      if (converted.header.lyrics.trim()) {
        ptbHeaderLyrics = converted.header.lyrics.trim();
      }
    }

    const alphaTab = await (deps?.loadAlphaTabFn ?? loadAlphaTab)();
    const settings = new alphaTab.Settings();
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(scoreBytes, settings);

    const metadata: Partial<SongMetadata> = {};
    const cleanText = (v?: string): string | undefined => {
      const normalized = v?.replace(/\u00a0/g, ' ').trim();
      return normalized ? normalized : undefined;
    };
    const title = cleanText(score.title);
    const artist = cleanText(score.artist) ?? cleanText(score.music);
    if (artist) metadata.artist = artist;

    if (typeof score.tempo === 'number' && Number.isFinite(score.tempo)) {
      const rounded = Math.round(score.tempo);
      if (rounded >= 30 && rounded <= 300) {
        metadata.bpm = rounded;
      }
    }

    const firstBar = score.masterBars[0];
    if (
      firstBar &&
      firstBar.timeSignatureNumerator > 0 &&
      firstBar.timeSignatureDenominator > 0
    ) {
      metadata.timeSignature = `${firstBar.timeSignatureNumerator}/${firstBar.timeSignatureDenominator}`;
    }

    const durSec = computeScoreDurationSeconds(score);
    const durFormatted = durSec ? formatDurationSeconds(durSec) : undefined;
    if (durFormatted) {
      metadata.duration = durFormatted;
    }

    // Instrument-aware default track selection
    let defaultTrackIndex: number | undefined;
    let targetTrack: AlphaTabTypes.model.Track | undefined;

    if (defaultInstrument !== 'none' && score.tracks.length > 0) {
      let bestScore = 0;
      for (const track of score.tracks) {
        const s = scoreTrackForInstrument(track, defaultInstrument);
        if (s > bestScore) {
          bestScore = s;
          targetTrack = track;
          defaultTrackIndex = track.index;
        }
      }
    }

    // Harvest tuning & capo from selected track, or first stringed track if none matched
    const tuningTrack =
      targetTrack ??
      score.tracks.find((t) => !t.isPercussion && t.staves.some((st) => st.tuning.length >= 4)) ??
      score.tracks[0];

    if (tuningTrack) {
      const staff =
        tuningTrack.staves.find((st) => st.tuning.length >= 4) ?? tuningTrack.staves[0];
      if (staff) {
        if (staff.tuning.length >= 4) {
          const formatted = formatMidiTuning(staff.tuning);
          if (formatted) {
            metadata.tuning = formatted.tuning;
            if (defaultInstrument === 'none') {
              metadata.instrument = formatted.instrument;
            }
          }
        }
        if (typeof staff.capo === 'number' && staff.capo >= 1 && staff.capo <= 15) {
          metadata.capo = Math.round(staff.capo);
        }
      }
      if (defaultInstrument !== 'none') {
        const instLabelMap: Record<Exclude<DefaultInstrument, 'none'>, string> = {
          guitar: 'Guitar',
          bass: 'Bass',
          drums: 'Drums',
          vocals: 'Vocals',
          piano: 'Piano',
        };
        metadata.instrument = instLabelMap[defaultInstrument];
      }
    }

    const embeddedLyrics = extractLyricsFromAlphaTabScore(score) ?? ptbHeaderLyrics;

    return {
      title,
      metadata,
      ...(defaultTrackIndex !== undefined ? { defaultTrackIndex } : {}),
      ...(embeddedLyrics ? { embeddedLyrics } : {}),
    };
  } catch {
    return { metadata: {} };
  }
}
