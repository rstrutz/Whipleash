import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MUSICAL_SETTINGS } from './draftDocument';
import {
  DEFAULT_ALPHATAB_MAX_TITLE_CHARS,
  MOBILE_ALPHATAB_MAX_TITLE_CHARS,
  clampAlphaTabTitle,
  emitAlphaTex,
} from './emitAlphaTex';
import { emitAsciiTab } from './emitAsciiTab';
import { buildDraftExportBaseName, cleanSongTitleFromFileName } from './exportDraft';
import type { RawTranscriptionResult } from './engine/types';
import { buildDraftTabFromRaw } from './pipeline';

function assertAlphaTabRoundTrip(tex: string, expectedBars: number, expectedCapo = 0) {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  const score = importer.readScore();
  expect(score.masterBars.length).toBe(expectedBars);
  expect(score.tracks[0].staves[0].capo).toBe(expectedCapo);

  const gp7Bytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
  expect(gp7Bytes.byteLength).toBeGreaterThan(500);
  return score;
}

describe('deterministic alphaTex & ASCII Tab emitters', () => {
  it('emits valid alphaTex (round-tripped through alphaTab 1.9 + Gp7Exporter) and aligned ASCII Tab for 6-string Guitar with chords, ties, and Capo', () => {
    const raw: RawTranscriptionResult = {
      engineId: 'test',
      backendUsed: 'wasm',
      durationSec: 4.0,
      elapsedMs: 10,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.9,
      },
      notes: [
        // Bar 1: chord + barline-crossing sustain into Bar 2 + double-digit high note
        { startSec: 0.0, endSec: 0.5, midiPitch: 42, confidence: 0.95 }, // open string w/ capo 2
        { startSec: 0.0, endSec: 0.5, midiPitch: 49, confidence: 0.92 },
        { startSec: 0.75, endSec: 1.25, midiPitch: 54, confidence: 0.88 },
        { startSec: 1.5, endSec: 2.5, midiPitch: 57, confidence: 0.9 }, // ties across barline
        { startSec: 2.75, endSec: 3.5, midiPitch: 78, confidence: 0.9 }, // fret 12 relative to capo 2
      ],
    };

    const out = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Capo Riff',
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      capo: 2,
      timingGrid: '1/16',
      meter: '4/4',
      bpm: 120,
    });

    // Determinism check
    expect(emitAlphaTex(out.draft)).toBe(out.scoreNotation);
    expect(emitAsciiTab(out.draft)).toBe(out.asciiTab);

    expect(out.scoreNotation).toContain('\\tuning (E4 B3 G3 D3 A2 E2)');
    expect(out.scoreNotation).toContain('\\capo 2');
    expect(out.scoreNotation).toContain('\\ts (4 4)');

    assertAlphaTabRoundTrip(out.scoreNotation, out.draft.bars.length, 2);

    // Verify ASCII Tab header & exact equal string line lengths (even with fret 12)
    const blocks = out.asciiTab.split('\n\n');
    expect(blocks[0]).toContain('Guitar | Standard (E A D G B E) | Capo 2 | 120 BPM | 4/4');
    const staffLines = blocks[1].split('\n');
    expect(staffLines).toHaveLength(6);
    const widths = new Set(staffLines.map((l) => l.length));
    expect(widths.size).toBe(1);
    expect(staffLines[0].startsWith('e|')).toBe(true);
    expect(staffLines[5].startsWith('E|')).toBe(true);
  });

  it('round-trips 3/4 triplets and 6/8 4-string Bass Eb Standard cleanly through alphaTab 1.9 + Gp7Exporter', () => {
    const raw34: RawTranscriptionResult = {
      engineId: 'test',
      backendUsed: 'wasm',
      durationSec: 3.0,
      elapsedMs: 10,
      beats: { beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5], downbeatsSec: [0, 1.5], estimatedBpm: 120, confidence: 0.9 },
      notes: [
        { startSec: 0.0, endSec: 0.16, midiPitch: 40, confidence: 0.9 },
        { startSec: 0.17, endSec: 0.33, midiPitch: 43, confidence: 0.9 },
        { startSec: 0.34, endSec: 0.5, midiPitch: 45, confidence: 0.9 },
        { startSec: 1.5, endSec: 2.25, midiPitch: 52, confidence: 0.9 },
      ],
    };

    const out34 = buildDraftTabFromRaw(raw34, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'guitar-6',
      tuningId: 'guitar-drop-d',
      meter: '3/4',
      timingGrid: 'triplets',
      bpm: 120,
    });
    expect(out34.scoreNotation).toContain('{tu 3}');
    assertAlphaTabRoundTrip(out34.scoreNotation, out34.draft.bars.length, 0);

    const rawBass68: RawTranscriptionResult = {
      engineId: 'test',
      backendUsed: 'wasm',
      durationSec: 3.0,
      elapsedMs: 10,
      beats: { beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5], downbeatsSec: [0, 1.5], estimatedBpm: 120, confidence: 0.9 },
      notes: [
        { startSec: 0.0, endSec: 0.75, midiPitch: 27, confidence: 0.95 }, // Eb1 open
        { startSec: 0.75, endSec: 1.0, midiPitch: 32, confidence: 0.9 }, // Ab1 open
        { startSec: 1.5, endSec: 2.0, midiPitch: 39, confidence: 0.9 }, // Eb2
      ],
    };

    const outBass = buildDraftTabFromRaw(rawBass68, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'bass-4',
      tuningId: 'bass-eb-standard',
      meter: '6/8',
      timingGrid: '1/8',
      bpm: 120,
      perBarGridOverrides: { 1: 'triplets' },
    });
    expect(outBass.scoreNotation).toContain('\\track "Bass"');
    expect(outBass.scoreNotation).toContain('\\tuning (Gb2 Db2 Ab1 Eb1)');
    expect(outBass.scoreNotation).toContain('\\ts (6 8)');
    assertAlphaTabRoundTrip(outBass.scoreNotation, outBass.draft.bars.length, 0);

    // 4-string ASCII Tab with 2-character flat labels aligned cleanly
    const bassLines = outBass.asciiTab.split('\n\n')[1].split('\n');
    expect(bassLines).toHaveLength(4);
    expect(new Set(bassLines.map((l) => l.length)).size).toBe(1);
    expect(bassLines[0].startsWith('Gb|')).toBe(true);
    expect(bassLines[3].startsWith('Eb|')).toBe(true);
  });

  it('clamps long alphaTab score titles cleanly while keeping full filenames intact for downloads and Create new song', () => {
    const longFileName =
      '2025-11-14_Acoustic_Fingerstyle_Classical_Guitar_Etude_Take_04_Final_Master_Mix.m4a';
    const rawTitle = longFileName.replace(/\.[^.]+$/, '');
    expect(rawTitle.length).toBeGreaterThan(70);

    const clampedDefault = clampAlphaTabTitle(rawTitle);
    const clampedMobile = clampAlphaTabTitle(rawTitle, MOBILE_ALPHATAB_MAX_TITLE_CHARS);
    expect(clampedDefault.length).toBeLessThanOrEqual(DEFAULT_ALPHATAB_MAX_TITLE_CHARS);
    expect(clampedDefault.endsWith('...')).toBe(true);
    expect(clampedMobile.length).toBeLessThanOrEqual(MOBILE_ALPHATAB_MAX_TITLE_CHARS);
    expect(clampedMobile.endsWith('...')).toBe(true);

    // Full cleaned filename remains intact for downloads and Create new song defaults
    expect(buildDraftExportBaseName(longFileName)).toBe(
      '2025-11-14_acoustic_fingerstyle_classical_guitar_etude_take_04_final_master_mix-draft',
    );
    expect(cleanSongTitleFromFileName(longFileName)).toBe(
      '2025 11 14 Acoustic Fingerstyle Classical Guitar Etude Take 04 Final Master Mix',
    );

    const raw: RawTranscriptionResult = {
      engineId: 'test',
      backendUsed: 'wasm',
      durationSec: 2.0,
      elapsedMs: 10,
      beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
      notes: [{ startSec: 0.0, endSec: 0.5, midiPitch: 52, confidence: 0.9 }],
    };

    const out = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: rawTitle,
      bpm: 120,
    });

    const titleLine = out.scoreNotation.split('\n')[0];
    expect(titleLine).toBe(`\\title "${clampedDefault}"`);
    assertAlphaTabRoundTrip(out.scoreNotation, out.draft.bars.length, 0);
  });

  it('emits detected chord labels in alphaTab/.gp and ASCII Tab and hides them cleanly when showChords is false', () => {
    const raw: RawTranscriptionResult = {
      engineId: 'guitab_e25+beat_this_final0+chord_model',
      backendUsed: 'wasm',
      durationSec: 4.0,
      elapsedMs: 12,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0.0, endSec: 0.9, midiPitch: 40, confidence: 0.92, detectedString: 6, detectedFret: 0 },
        { startSec: 0.0, endSec: 0.9, midiPitch: 47, confidence: 0.9, detectedString: 5, detectedFret: 2 },
        { startSec: 1.0, endSec: 1.9, midiPitch: 43, confidence: 0.9, detectedString: 6, detectedFret: 3 },
        { startSec: 2.0, endSec: 3.0, midiPitch: 45, confidence: 0.9, detectedString: 5, detectedFret: 0 },
      ],
      chords: [
        { startSec: 0.0, endSec: 1.0, label: 'Em' },
        { startSec: 1.0, endSec: 2.0, label: 'G' },
        { startSec: 2.0, endSec: 4.0, label: 'Am7' },
      ],
    };

    const withChords = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      timingGrid: '1/8',
      showChords: true,
    });

    expect(withChords.scoreNotation).toContain('ch "Em"');
    expect(withChords.scoreNotation).toContain('ch "G"');
    expect(withChords.scoreNotation).toContain('ch "Am7"');
    const parsedScore = assertAlphaTabRoundTrip(
      withChords.scoreNotation,
      withChords.draft.bars.length,
      0,
    );
    const bar0Chords = parsedScore.tracks[0].staves[0].bars[0].voices[0].beats
      .map((b) => b.chord?.name)
      .filter(Boolean);
    expect(bar0Chords).toEqual(['Em', 'G']);

    // ASCII Tab includes aligned chord header above top string line
    const asciiLines = withChords.asciiTab.split('\n\n')[1].split('\n');
    expect(asciiLines).toHaveLength(7); // 1 chord header + 6 strings
    expect(asciiLines[0]).toContain('Em');
    expect(asciiLines[0]).toContain('G');
    expect(asciiLines[0]).toContain('Am7');

    // Toggling Show chords OFF omits all chord marks cleanly with 0 worker re-runs
    const withoutChords = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      timingGrid: '1/8',
      showChords: false,
    });
    expect(withoutChords.scoreNotation).not.toContain('ch "');
    const asciiLinesOff = withoutChords.asciiTab.split('\n\n')[1].split('\n');
    expect(asciiLinesOff).toHaveLength(6); // zero extra chord header line
  });
});
