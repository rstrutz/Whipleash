import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { applyCommittedCleanupToDraft, type CommittedCleanupState } from './cleanupEngine';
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
    expect(blocks[0]).toContain('Guitar | Standard (E A D G B E) | Capo 2 |');
    expect(blocks[0]).toContain('| 120 BPM | 4/4');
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

  it('splits fingerstyle guitar into true 2-voice alphaTex (Voice 1 treble+chords, Voice 2 sustained bass) that round-trips cleanly through alphaTab + Gp7Exporter', () => {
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
        // Bar 1: Sustained bass E2 (str 6) rings 1.8s underneath treble arpeggio G3-B3-E4-B3
        { startSec: 0.0, endSec: 1.8, midiPitch: 40, confidence: 0.94, detectedString: 6, detectedFret: 0 },
        { startSec: 0.25, endSec: 0.5, midiPitch: 55, confidence: 0.9, detectedString: 3, detectedFret: 0 },
        { startSec: 0.5, endSec: 0.75, midiPitch: 59, confidence: 0.9, detectedString: 2, detectedFret: 0 },
        { startSec: 0.75, endSec: 1.0, midiPitch: 64, confidence: 0.9, detectedString: 1, detectedFret: 0 },
        { startSec: 1.0, endSec: 1.5, midiPitch: 59, confidence: 0.9, detectedString: 2, detectedFret: 0 },
        // Bar 2: Sustained bass A2 (str 5) rings underneath C4-E4 treble notes
        { startSec: 2.0, endSec: 3.6, midiPitch: 45, confidence: 0.93, detectedString: 5, detectedFret: 0 },
        { startSec: 2.5, endSec: 3.0, midiPitch: 60, confidence: 0.9, detectedString: 2, detectedFret: 1 },
        { startSec: 3.0, endSec: 3.5, midiPitch: 64, confidence: 0.9, detectedString: 1, detectedFret: 0 },
      ],
      chords: [
        { startSec: 0.0, endSec: 2.0, label: 'Em' },
        { startSec: 2.0, endSec: 4.0, label: 'Am' },
      ],
    };

    const twoVoiceOut = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      timingGrid: '1/8',
      meter: '4/4',
      twoVoiceGuitar: true,
      showChords: true,
    });

    expect(twoVoiceOut.scoreNotation).toContain('\\voice');
    expect(twoVoiceOut.scoreNotation).toContain('\\staffDisplay tabs { restsVisibility false }');
    const score = assertAlphaTabRoundTrip(twoVoiceOut.scoreNotation, 2, 0);
    // Verify Gp7Exporter -> ScoreLoader binary round-trip preserves both voices and chords on Voice 1
    const gp7Bytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
    const reloaded = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      gp7Bytes,
      new alphaTab.Settings(),
    );
    expect(reloaded.masterBars.length).toBe(2);
    expect(reloaded.tracks[0].staves[0].bars[0].voices.length).toBe(2);
    const v1Chords = reloaded.tracks[0].staves[0].bars[0].voices[0].beats
      .map((b) => b.chord?.name)
      .filter(Boolean);
    const v2Chords = reloaded.tracks[0].staves[0].bars[0].voices[1].beats
      .map((b) => b.chord?.name)
      .filter(Boolean);
    expect(v1Chords).toEqual(['Em']);
    expect(v2Chords).toEqual([]);

    // Verify TAB-only rendering emits 0 colliding rest glyphs while Tab + Staff keeps Standard-staff rests
    const renderRestGlyphCount = (profile: alphaTab.StaveProfile) => {
      const st = new alphaTab.Settings();
      st.core.engine = 'svg';
      st.display.staveProfile = profile;
      const r = new alphaTab.rendering.ScoreRenderer(st);
      const svgs: string[] = [];
      r.partialLayoutFinished.on((e) => r.renderResult(e.id));
      r.partialRenderFinished.on((e) => {
        if (typeof e.renderResult === 'string') svgs.push(e.renderResult);
      });
      r.width = 900;
      r.renderScore(score, [0]);
      return (svgs.join('\n').match(/&#(?:5859[2-9]|5860[0-7]);/g) ?? []).length;
    };
    expect(renderRestGlyphCount(alphaTab.StaveProfile.Tab)).toBe(0);
    expect(renderRestGlyphCount(alphaTab.StaveProfile.ScoreTab)).toBeGreaterThan(0);

    // Toggling Split bass voice OFF reverts cleanly to 1-voice output
    const singleVoiceOut = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      timingGrid: '1/8',
      meter: '4/4',
      twoVoiceGuitar: false,
      showChords: true,
    });
    expect(singleVoiceOut.scoreNotation).not.toContain('\\voice');
    assertAlphaTabRoundTrip(singleVoiceOut.scoreNotation, 2, 0);
  });

  it('keeps solo bars, block chords, non-overlapping beats, and tied-only slots in Voice 1 with empty Voice 2 bars and CleanUpNotes/ASCII parity', () => {
    const raw: RawTranscriptionResult = {
      engineId: 'guitab_e25+beat_this_final0',
      backendUsed: 'wasm',
      durationSec: 6.0,
      elapsedMs: 10,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5],
        downbeatsSec: [0, 2.0, 4.0],
        estimatedBpm: 120,
        confidence: 0.94,
      },
      notes: [
        // Bar 1 (solo bass + block chord, zero distinct overlap) -> must stay single-voice (Voice 2 empty)
        { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.95, detectedString: 6, detectedFret: 0 },
        { startSec: 0.5, endSec: 1.0, midiPitch: 45, confidence: 0.95, detectedString: 5, detectedFret: 0 },
        { startSec: 0.5, endSec: 1.0, midiPitch: 64, confidence: 0.95, detectedString: 1, detectedFret: 0 },
        // Bass note at end of Bar 1 tied into Bar 2
        { startSec: 1.5, endSec: 2.8, midiPitch: 40, confidence: 0.94, detectedString: 6, detectedFret: 0 },
        // Bar 2: beat 1-2 has genuine overlap (sustained bass under treble arpeggio); beat 3-4 is solo bass -> solo bass stays in Voice 1
        { startSec: 2.25, endSec: 2.5, midiPitch: 59, confidence: 0.92, detectedString: 2, detectedFret: 0 },
        { startSec: 2.5, endSec: 2.75, midiPitch: 64, confidence: 0.92, detectedString: 1, detectedFret: 0 },
        { startSec: 3.0, endSec: 3.5, midiPitch: 43, confidence: 0.94, detectedString: 6, detectedFret: 3 },
        // Bar 3: bass-only bar (zero treble notes) -> must stay single-voice (Voice 2 empty)
        { startSec: 4.0, endSec: 4.5, midiPitch: 45, confidence: 0.94, detectedString: 5, detectedFret: 0 },
        { startSec: 4.5, endSec: 5.0, midiPitch: 47, confidence: 0.94, detectedString: 5, detectedFret: 2 },
      ],
    };

    const out = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      timingGrid: '1/8',
      meter: '4/4',
      twoVoiceGuitar: true,
      letNotesRing: true,
      useDetectedFingerings: true,
    });

    const score = assertAlphaTabRoundTrip(out.scoreNotation, 3, 0);
    const gp7Bytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
    const reloaded = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      gp7Bytes,
      new alphaTab.Settings(),
    );

    // Bar 1 & Bar 3 have zero distinct 2-voice overlap -> Voice 2 is strictly empty (never r.1)
    expect(reloaded.tracks[0].staves[0].bars[0].isMultiVoice).toBe(false);
    expect(reloaded.tracks[0].staves[0].bars[0].voices[1].isEmpty).toBe(true);
    expect(reloaded.tracks[0].staves[0].bars[2].isMultiVoice).toBe(false);
    expect(reloaded.tracks[0].staves[0].bars[2].voices[1].isEmpty).toBe(true);

    // Bar 2 has genuine overlap on beat 1-2 (Voice 2), while solo bass G2 (fret 3 low E = alphaTab string 1) stays in Voice 1
    const bar2 = reloaded.tracks[0].staves[0].bars[1];
    expect(bar2.isMultiVoice).toBe(true);
    const bar2V1Frets = bar2.voices[0].beats.flatMap((b) =>
      b.notes.map((n) => `${n.fret}.${n.string}`),
    );
    expect(bar2V1Frets).toContain('3.1');

    // CleanUpNotesSheet + emitAsciiTab compatibility preserved after cleanup edits
    const cleanup: CommittedCleanupState = {
      bars: out.draft.bars,
      editCount: 1,
      revision: 1,
      barEditCounts: {},
      perBarGridOverrides: {},
    };
    const cleanedDraft = applyCommittedCleanupToDraft(out.draft, cleanup);
    const cleanedTex = emitAlphaTex(cleanedDraft);
    const cleanedAscii = emitAsciiTab(cleanedDraft);
    expect(cleanedTex).toBe(out.scoreNotation);
    expect(cleanedAscii).toBe(out.asciiTab);
  });

  it('emits guitar bends and legato slides in alphaTex (lossless Gp7 round-trip) and aligned ASCII Tab while suppressing cross-string slides', () => {
    const raw: RawTranscriptionResult = {
      engineId: 'guitab_e25+beat_this_final0+chord_model',
      backendUsed: 'wasm',
      durationSec: 4.0,
      elapsedMs: 10,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        // Half-step bend on G3 string 3 fret 7 (D4 = 62)
        {
          startSec: 0.0,
          endSec: 0.45,
          midiPitch: 62,
          confidence: 0.92,
          detectedString: 3,
          detectedFret: 7,
          articulation: { bendSemitones: 1 },
        },
        // Whole-step bend + release on G3 string 3 fret 7
        {
          startSec: 0.5,
          endSec: 0.95,
          midiPitch: 62,
          confidence: 0.92,
          detectedString: 3,
          detectedFret: 7,
          articulation: { bendSemitones: 2, bendRelease: true },
        },
        // Same-string slide UP from fret 5 -> fret 7 on string 3
        {
          startSec: 1.0,
          endSec: 1.48,
          midiPitch: 60,
          confidence: 0.92,
          detectedString: 3,
          detectedFret: 5,
          articulation: { slideOut: 'up' },
        },
        // Same-string slide DOWN from fret 7 -> fret 5 on string 3
        {
          startSec: 1.5,
          endSec: 1.98,
          midiPitch: 62,
          confidence: 0.92,
          detectedString: 3,
          detectedFret: 7,
          articulation: { slideOut: 'down' },
        },
        // Target of slide down + cross-string slide candidate (string 3 -> string 1 must be suppressed!)
        {
          startSec: 2.0,
          endSec: 2.48,
          midiPitch: 60,
          confidence: 0.92,
          detectedString: 3,
          detectedFret: 5,
          articulation: { slideOut: 'up' },
        },
        {
          startSec: 2.5,
          endSec: 2.98,
          midiPitch: 67,
          confidence: 0.92,
          detectedString: 1,
          detectedFret: 3,
        },
      ],
    };

    const out = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      timingGrid: '1/8',
      meter: '4/4',
      twoVoiceGuitar: false,
      useDetectedFingerings: true,
    });

    expect(out.scoreNotation).toContain('7.3{b (0 2)}');
    expect(out.scoreNotation).toContain('7.3{b (0 4 0)}');
    expect(out.scoreNotation).toContain('5.3{sl}');
    expect(out.scoreNotation).toContain('7.3{sl}');
    // Cross-string slide from Bar 2 step 0 (str 3) -> step 2 (str 1) must be stripped
    expect(out.draft.bars[1].events[0].notes[0].articulation?.slideOut).toBeUndefined();

    // Lossless alphaTab + Gp7Exporter + ScoreLoader round-trip
    const score = assertAlphaTabRoundTrip(out.scoreNotation, 2, 0);
    const gp7Bytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
    const reloaded = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      gp7Bytes,
      new alphaTab.Settings(),
    );
    expect(reloaded.masterBars.length).toBe(2);

    // ASCII Tab renders bend & slide tokens while maintaining exact equal line lengths across all 6 strings
    expect(out.asciiTab).toContain('7b8');
    expect(out.asciiTab).toContain('7b9r7');
    expect(out.asciiTab).toContain('5/');
    expect(out.asciiTab).toContain('7\\');
    const staffLines = out.asciiTab.split('\n\n')[1].split('\n');
    expect(staffLines).toHaveLength(6);
    expect(new Set(staffLines.map((l) => l.length)).size).toBe(1);
  });

  it('round-trips 7-String Guitar, 5-String Bass, and re-entrant High-G Ukulele with \\ks through alphaTab 1.9 + Gp7Exporter and aligned ASCII Tab', () => {
    const steadyBeats = {
      beatsSec: [0, 0.5, 1.0, 1.5],
      downbeatsSec: [0],
      estimatedBpm: 120,
      confidence: 0.9,
    };

    // 1. 7-String Guitar in B Standard with E minor chords (1 sharp -> \ks Eminor)
    const g7Out = buildDraftTabFromRaw(
      {
        engineId: 'okarina_l+beat_this_final0+chords_lvc',
        backendUsed: 'wasm',
        durationSec: 2.0,
        elapsedMs: 12,
        beats: steadyBeats,
        notes: [
          { startSec: 0.0, endSec: 0.45, midiPitch: 35, confidence: 0.95 }, // B1 open 7th string
          { startSec: 0.5, endSec: 0.95, midiPitch: 40, confidence: 0.92 }, // E2
          { startSec: 1.0, endSec: 1.45, midiPitch: 43, confidence: 0.9 }, // G2
          { startSec: 1.5, endSec: 1.95, midiPitch: 47, confidence: 0.9 }, // B2
        ],
        chords: [{ startSec: 0.0, endSec: 2.0, label: 'Em' }],
      },
      {
        ...DEFAULT_MUSICAL_SETTINGS,
        instrument: 'guitar-7',
        tuningId: 'guitar7-standard',
        capo: 0,
        bpm: 120,
        timingGrid: '1/8',
      },
    );
    expect(g7Out.scoreNotation).toContain('\\track "Guitar (7)"');
    expect(g7Out.scoreNotation).toContain('\\tuning (E4 B3 G3 D3 A2 E2 B1)');
    expect(g7Out.scoreNotation).toContain('\\ks Eminor');
    const g7Score = assertAlphaTabRoundTrip(g7Out.scoreNotation, g7Out.draft.bars.length, 0);
    expect(g7Score.masterBars[0].keySignature).toBe(1);
    const g7AsciiLines = g7Out.asciiTab.split('\n\n')[1].split('\n');
    expect(g7AsciiLines).toHaveLength(8); // 1 chord header + 7 strings
    expect(new Set(g7AsciiLines.slice(1).map((l) => l.length)).size).toBe(1);
    expect(g7AsciiLines[7].startsWith('B|')).toBe(true);

    // 2. 5-String Bass in B Standard with Bb major progression (2 flats -> \ks Bb)
    const b5Out = buildDraftTabFromRaw(
      {
        engineId: 'okarina_l+beat_this_final0+chords_lvc',
        backendUsed: 'wasm',
        durationSec: 2.0,
        elapsedMs: 12,
        beats: steadyBeats,
        notes: [
          { startSec: 0.0, endSec: 0.45, midiPitch: 23, confidence: 0.95 }, // B0 open 5th string
          { startSec: 0.5, endSec: 0.95, midiPitch: 34, confidence: 0.92 }, // Bb1
          { startSec: 1.0, endSec: 1.45, midiPitch: 39, confidence: 0.92 }, // Eb2
          { startSec: 1.5, endSec: 1.95, midiPitch: 41, confidence: 0.92 }, // F2
        ],
        chords: [
          { startSec: 0.0, endSec: 1.0, label: 'Bb' },
          { startSec: 1.0, endSec: 1.5, label: 'Eb' },
          { startSec: 1.5, endSec: 2.0, label: 'F7' },
        ],
      },
      {
        ...DEFAULT_MUSICAL_SETTINGS,
        instrument: 'bass-5',
        tuningId: 'bass5-standard',
        capo: 0,
        bpm: 120,
        timingGrid: '1/8',
      },
    );
    expect(b5Out.scoreNotation).toContain('\\track "Bass (5)"');
    expect(b5Out.scoreNotation).toContain('\\tuning (G2 D2 A1 E1 B0)');
    expect(b5Out.scoreNotation).toContain('\\ks Bb');
    const b5Score = assertAlphaTabRoundTrip(b5Out.scoreNotation, b5Out.draft.bars.length, 0);
    expect(b5Score.masterBars[0].keySignature).toBe(-2);
    const b5AsciiLines = b5Out.asciiTab.split('\n\n')[1].split('\n');
    expect(b5AsciiLines).toHaveLength(6); // 1 chord header + 5 strings
    expect(new Set(b5AsciiLines.slice(1).map((l) => l.length)).size).toBe(1);

    // 3. Re-entrant High-G Ukulele (`A E C G`) + Capo 2 + C major chords
    const ukeOut = buildDraftTabFromRaw(
      {
        engineId: 'okarina_l+beat_this_final0+chords_lvc',
        backendUsed: 'wasm',
        durationSec: 2.0,
        elapsedMs: 12,
        beats: steadyBeats,
        notes: [
          { startSec: 0.0, endSec: 0.5, midiPitch: 62, confidence: 0.95 }, // C4 + capo 2
          { startSec: 0.0, endSec: 0.5, midiPitch: 66, confidence: 0.93 }, // E4 + capo 2
          { startSec: 0.0, endSec: 0.5, midiPitch: 69, confidence: 0.93 }, // G4 + capo 2
          { startSec: 0.5, endSec: 1.0, midiPitch: 74, confidence: 0.9 },
        ],
        chords: [{ startSec: 0.0, endSec: 2.0, label: 'D' }],
      },
      {
        ...DEFAULT_MUSICAL_SETTINGS,
        instrument: 'ukulele',
        tuningId: 'ukulele-high-g',
        capo: 2,
        bpm: 120,
        timingGrid: '1/8',
      },
    );
    expect(ukeOut.scoreNotation).toContain('\\track "Ukulele"');
    expect(ukeOut.scoreNotation).toContain('\\tuning (A4 E4 C4 G4)');
    expect(ukeOut.scoreNotation).toContain('\\capo 2');
    assertAlphaTabRoundTrip(ukeOut.scoreNotation, ukeOut.draft.bars.length, 2);
    const ukeAscii = ukeOut.asciiTab.split('\n\n');
    expect(ukeAscii[0]).toContain('Ukulele | High-G (G C E A) | Capo 2 |');
    const ukeStaff = ukeAscii[1].split('\n').slice(1); // skip chord header
    expect(ukeStaff).toHaveLength(4);
    expect(ukeStaff.map((l) => l.slice(0, 2))).toEqual(['A|', 'E|', 'C|', 'G|']);
    expect(new Set(ukeStaff.map((l) => l.length)).size).toBe(1);
  });

  it('round-trips Vocal Staff (Treble & Treble 8vb, \\ks, ties, chords) through alphaTab 1.9 + Gp7Exporter + ScoreLoader', () => {
    const rawVocals: RawTranscriptionResult = {
      engineId: 'game_small+beat_this_final0+chords_lvc',
      backendUsed: 'wasm',
      durationSec: 4.0,
      elapsedMs: 14,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0.0, endSec: 0.5, midiPitch: 60, confidence: 0.9 }, // C4
        { startSec: 0.5, endSec: 1.0, midiPitch: 64, confidence: 0.9 }, // E4
        { startSec: 1.0, endSec: 1.5, midiPitch: 67, confidence: 0.9 }, // G4
        { startSec: 1.5, endSec: 2.5, midiPitch: 69, confidence: 0.9 }, // A4 tied across barline
        { startSec: 2.5, endSec: 3.5, midiPitch: 72, confidence: 0.9 }, // C5
      ],
      chords: [
        { startSec: 0.0, endSec: 2.0, label: 'C' },
        { startSec: 2.0, endSec: 4.0, label: 'Am' },
      ],
    };

    const trebleOut = buildDraftTabFromRaw(rawVocals, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'vocals',
      vocalClef: 'treble',
      bpm: 120,
      timingGrid: '1/8',
      letNotesRing: true,
      showChords: true,
    });

    expect(trebleOut.asciiTab).toBe('');
    expect(trebleOut.scoreNotation).toContain('\\staff {score}');
    expect(trebleOut.scoreNotation).toContain('\\instrument 52');
    expect(trebleOut.scoreNotation).toContain('\\tuning none');
    expect(trebleOut.scoreNotation).toContain('\\clef G2');
    expect(trebleOut.scoreNotation).not.toContain('\\ottava 8vb');
    expect(trebleOut.scoreNotation).toContain('{t}');
    expect(trebleOut.scoreNotation).toContain('ch "C"');
    const trebleScore = assertAlphaTabRoundTrip(trebleOut.scoreNotation, trebleOut.draft.bars.length, 0);
    const trebleGp7 = new alphaTab.exporter.Gp7Exporter().export(trebleScore, new alphaTab.Settings());
    const reloadedTreble = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      trebleGp7,
      new alphaTab.Settings(),
    );
    expect(reloadedTreble.masterBars.length).toBe(2);

    const clef8vbOut = buildDraftTabFromRaw(rawVocals, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'vocals',
      vocalClef: 'treble-8vb',
      bpm: 120,
      timingGrid: '1/8',
      showChords: true,
    });
    expect(clef8vbOut.scoreNotation).toContain('\\clef G2 \\ottava 8vb');
    const score8vb = assertAlphaTabRoundTrip(clef8vbOut.scoreNotation, clef8vbOut.draft.bars.length, 0);
    const gp78vb = new alphaTab.exporter.Gp7Exporter().export(score8vb, new alphaTab.Settings());
    const reloaded8vb = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      gp78vb,
      new alphaTab.Settings(),
    );
    expect(reloaded8vb.tracks[0].staves[0].bars[0].clefOttava).toBe(alphaTab.model.Ottavia._8vb);
  });

  it('round-trips Drum Staff (\\instrument percussion) through alphaTab 1.9 + Gp7Exporter and emits aligned 5-row ASCII Drum Tab (CC | HH | SN | T1 | BD)', () => {
    const rawDrums: RawTranscriptionResult = {
      engineId: 'adtof_drums+beat_this_final0',
      backendUsed: 'wasm',
      durationSec: 2.0,
      elapsedMs: 12,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5],
        downbeatsSec: [0],
        estimatedBpm: 120,
        confidence: 0.94,
      },
      notes: [
        // Beat 1: Crash + Kick + High Tom (48 = Kick 36 + 12: must NOT be dropped by overtone ghost filter!)
        { startSec: 0.0, endSec: 0.1, midiPitch: 49, confidence: 0.9, drumPiece: 'cymbal' },
        { startSec: 0.0, endSec: 0.1, midiPitch: 36, confidence: 0.95, drumPiece: 'kick' },
        { startSec: 0.0, endSec: 0.1, midiPitch: 48, confidence: 0.85, drumPiece: 'tom' },
        // Beat 1.5: Closed Hi-Hat
        { startSec: 0.25, endSec: 0.35, midiPitch: 42, confidence: 0.88, drumPiece: 'hihat-closed' },
        // Beat 2: Snare + Closed Hi-Hat
        { startSec: 0.5, endSec: 0.6, midiPitch: 38, confidence: 0.92, drumPiece: 'snare' },
        { startSec: 0.5, endSec: 0.6, midiPitch: 42, confidence: 0.86, drumPiece: 'hihat-closed' },
        // Beat 3.5: Open Hi-Hat
        { startSec: 1.25, endSec: 1.45, midiPitch: 46, confidence: 0.87, drumPiece: 'hihat-open' },
      ],
    };

    const drumOut = buildDraftTabFromRaw(rawDrums, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'drums',
      bpm: 120,
      timingGrid: '1/8',
      showChords: false,
    });

    expect(drumOut.draft.keySignature).toBeUndefined();
    expect(drumOut.scoreNotation).toContain('\\instrument percussion');
    expect(drumOut.scoreNotation).toContain('\\articulation defaults');
    expect(drumOut.scoreNotation).toContain('\\clef neutral');
    expect(drumOut.scoreNotation).toContain('"Kick (Hit)"');
    expect(drumOut.scoreNotation).toContain('"High Tom (Hit)"');
    expect(drumOut.scoreNotation).toContain('"Hi-Hat (Closed)"');
    expect(drumOut.scoreNotation).toContain('"Hi-Hat (Open)"');
    expect(drumOut.scoreNotation).toContain('"Crash High (Hit)"');

    const drumScore = assertAlphaTabRoundTrip(drumOut.scoreNotation, drumOut.draft.bars.length, 0);
    const drumGp7 = new alphaTab.exporter.Gp7Exporter().export(drumScore, new alphaTab.Settings());
    const reloadedDrums = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      drumGp7,
      new alphaTab.Settings(),
    );
    expect(reloadedDrums.tracks[0].staves[0].isPercussion).toBe(true);
    expect(reloadedDrums.tracks[0].staves[0].bars[0].clef).toBe(alphaTab.model.Clef.Neutral);

    const blocks = drumOut.asciiTab.split('\n\n');
    expect(blocks[0]).toBe('Drums | 120 BPM | 4/4');
    const lines = blocks[1].split('\n');
    expect(lines).toHaveLength(5);
    expect(lines.map((l) => l.slice(0, 3))).toEqual(['CC|', 'HH|', 'SN|', 'T1|', 'BD|']);
    expect(new Set(lines.map((l) => l.length)).size).toBe(1);
    expect(lines[0]).toContain('X'); // Crash
    expect(lines[1]).toContain('x'); // Closed hi-hat
    expect(lines[1]).toContain('o'); // Open hi-hat
    expect(lines[2]).toContain('o'); // Snare
    expect(lines[3]).toContain('o'); // Tom (survived +12 over Kick!)
    expect(lines[4]).toContain('o'); // Kick
  });

  it('engraves odd & compound meters (5/4, 7/8, 12/8) and dynamic \\tempo updates cleanly across all 8 instruments through alphaTab 1.9 + Gp7Exporter', () => {
    const instruments = [
      { instrument: 'guitar-6' as const, tuningId: 'guitar-standard' as const, midi: 52 },
      { instrument: 'guitar-7' as const, tuningId: 'guitar7-standard' as const, midi: 47 },
      { instrument: 'bass-4' as const, tuningId: 'bass-standard' as const, midi: 33 },
      { instrument: 'bass-5' as const, tuningId: 'bass5-standard' as const, midi: 28 },
      { instrument: 'ukulele' as const, tuningId: 'ukulele-high-g' as const, midi: 60 },
      { instrument: 'piano' as const, tuningId: 'guitar-standard' as const, midi: 64 },
      { instrument: 'drums' as const, tuningId: 'guitar-standard' as const, midi: 38, drumPiece: 'snare' as const },
      { instrument: 'vocals' as const, tuningId: 'guitar-standard' as const, midi: 64 },
    ];

    for (const meter of ['5/4', '7/8', '12/8'] as const) {
      const [num, den] = meter.split('/').map(Number);
      for (const spec of instruments) {
        const raw: RawTranscriptionResult = {
          engineId: 'test',
          backendUsed: 'wasm',
          durationSec: 5.0,
          elapsedMs: 5,
          beats: {
            beatsSec: Array.from({ length: 12 }, (_, i) => i * 0.45),
            downbeatsSec: [0, 2.25],
            estimatedBpm: 120,
            confidence: 0.9,
          },
          notes: [
            {
              startSec: 0.0,
              endSec: 0.35,
              midiPitch: spec.midi,
              confidence: 0.92,
              ...(spec.drumPiece ? { drumPiece: spec.drumPiece } : {}),
            },
            {
              startSec: 2.5,
              endSec: 2.85,
              midiPitch: spec.midi,
              confidence: 0.9,
              ...(spec.drumPiece ? { drumPiece: spec.drumPiece } : {}),
            },
          ],
        };

        const out = buildDraftTabFromRaw(raw, {
          ...DEFAULT_MUSICAL_SETTINGS,
          instrument: spec.instrument,
          tuningId: spec.tuningId,
          meter,
          bpm: 120,
          timingGrid: '1/8',
          showChords: false,
        });
        // Inject a mid-score bar tempo shift to verify parenthesized \tempo (<bpm>) round-trips on every instrument (including Drums!)
        if (out.draft.bars.length >= 2) {
          out.draft.bars[1].tempoBpm = 136;
        }
        const tex = emitAlphaTex(out.draft);
        expect(tex).toContain(`\\ts (${num} ${den})`);
        if (out.draft.bars.length >= 2) {
          expect(tex).toContain('\\tempo (136)');
        }
        assertAlphaTabRoundTrip(tex, out.draft.bars.length, 0);
        if (spec.instrument !== 'piano' && spec.instrument !== 'vocals') {
          expect(emitAsciiTab(out.draft)).toContain(meter);
        }
      }
    }
  });
});
