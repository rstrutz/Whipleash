import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_KEY_SIGNATURES,
  estimateKeySignature,
} from './keySignature';
import type { RawChordSpan, RawNoteCandidate } from './engine/types';

function makeScaleNotes(pitches: readonly number[]): RawNoteCandidate[] {
  return pitches.map((midiPitch, i) => ({
    startSec: i * 0.4,
    endSec: i * 0.4 + 0.35,
    midiPitch,
    confidence: 0.9,
  }));
}

describe('keySignature estimator & alphaTex \\ks round-trip', () => {
  it('infers sharp and flat major/minor keys from notes + chords_lvc consensus', () => {
    // G major progression: G -> C -> D -> G
    const gNotes = makeScaleNotes([55, 59, 62, 60, 64, 62, 66, 67, 55]);
    const gChords: RawChordSpan[] = [
      { startSec: 0, endSec: 2, label: 'G' },
      { startSec: 2, endSec: 4, label: 'C' },
      { startSec: 4, endSec: 6, label: 'D7' },
      { startSec: 6, endSec: 8, label: 'G' },
    ];
    const gKey = estimateKeySignature(gNotes, gChords);
    expect(gKey?.label).toBe('G');
    expect(gKey?.alphaTexToken).toBe('G');
    expect(gKey?.fifths).toBe(1);

    // Bb major progression: Bb -> Eb -> F -> Bb
    const bbNotes = makeScaleNotes([58, 62, 65, 63, 67, 65, 69, 70, 58]);
    const bbChords: RawChordSpan[] = [
      { startSec: 0, endSec: 2, label: 'Bb' },
      { startSec: 2, endSec: 4, label: 'Eb' },
      { startSec: 4, endSec: 6, label: 'F7' },
      { startSec: 6, endSec: 8, label: 'Bb' },
    ];
    const bbKey = estimateKeySignature(bbNotes, bbChords);
    expect(bbKey?.label).toBe('Bb');
    expect(bbKey?.alphaTexToken).toBe('Bb');
    expect(bbKey?.fifths).toBe(-2);
    expect(bbKey?.preferFlats).toBe(true);

    // E minor progression: Em -> C -> D -> Em
    const emNotes = makeScaleNotes([52, 55, 59, 60, 62, 54, 59, 52]);
    const emChords: RawChordSpan[] = [
      { startSec: 0, endSec: 2, label: 'Em' },
      { startSec: 2, endSec: 4, label: 'C' },
      { startSec: 4, endSec: 6, label: 'D' },
      { startSec: 6, endSec: 8, label: 'Em' },
    ];
    const emKey = estimateKeySignature(emNotes, emChords);
    expect(emKey?.label).toBe('Em');
    expect(emKey?.alphaTexToken).toBe('Eminor');

    // D minor progression: Dm -> Bb -> C -> Dm
    const dmNotes = makeScaleNotes([50, 53, 57, 58, 60, 57, 50]);
    const dmChords: RawChordSpan[] = [
      { startSec: 0, endSec: 2, label: 'Dm' },
      { startSec: 2, endSec: 4, label: 'Bb' },
      { startSec: 4, endSec: 6, label: 'C' },
      { startSec: 6, endSec: 8, label: 'Dm' },
    ];
    const dmKey = estimateKeySignature(dmNotes, dmChords);
    expect(dmKey?.label).toBe('Dm');
    expect(dmKey?.alphaTexToken).toBe('Dminor');
  });

  it('returns null on empty or overly sparse (< 3 distinct pitch classes, 0 chords) inputs', () => {
    expect(estimateKeySignature([])).toBeNull();
    expect(estimateKeySignature(makeScaleNotes([45, 52]))).toBeNull();
  });

  it('emits alphaTab 1.9 + Gp7Exporter verified \\ks tokens across all 24 canonical keys', () => {
    expect(CANONICAL_KEY_SIGNATURES).toHaveLength(24);
    for (const entry of CANONICAL_KEY_SIGNATURES) {
      const tex = [
        '\\title "Key Check"',
        '\\tempo 120',
        '\\track "Guitar"',
        '\\staff {score tabs}',
        '\\instrument 25',
        '\\tuning (E4 B3 G3 D3 A2 E2)',
        `\\ts (4 4) \\ks ${entry.alphaTexToken} 0.6.4 2.5.4 2.4.4 0.3.4 |`,
      ].join('\n');

      const importer = new alphaTab.importer.AlphaTexImporter();
      importer.initFromString(tex, new alphaTab.Settings());
      const score = importer.readScore();
      expect(score.masterBars[0].keySignature).toBe(entry.fifths);

      const gp7 = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
      expect(gp7.byteLength).toBeGreaterThan(500);
    }
  });
});
