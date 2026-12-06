import { describe, expect, it } from 'vitest';
import {
  convertTwoLinePasteToChordPro,
  parseChordPro,
  renderChordProToTwoLinePlainText,
  transposeChordPro,
} from './chordPro';

describe('ChordPro pure-TS parser, transposer, 2-line paste converter & exporter', () => {
  it('parses headings, inline chords, bold/italic formatting, and chord-only lines', () => {
    const src = [
      '### Verse 1',
      '[Dm]Streetlights [Bb]humming in the **pouring** *rain*',
      '[Chorus]',
      '[Dm]  [F]  [C]  [A7]',
    ].join('\n');

    const lines = parseChordPro(src);
    expect(lines[0]).toEqual({ kind: 'heading', text: 'Verse 1' });
    expect(lines[1].kind).toBe('lyric');
    if (lines[1].kind === 'lyric') {
      expect(lines[1].hasChords).toBe(true);
      expect(lines[1].runs[0].chord).toEqual({ root: 'D', suffix: 'm' });
      expect(lines[1].runs[1].chord).toEqual({ root: 'Bb', suffix: '' });
      expect(lines[1].runs[1].segments).toEqual([
        { text: 'humming in the ' },
        { text: 'pouring', bold: true },
        { text: ' ' },
        { text: 'rain', italic: true },
      ]);
    }
    expect(lines[2]).toEqual({ kind: 'heading', text: 'Chorus' });
    expect(lines[3].kind).toBe('chords-only');
    if (lines[3].kind === 'chords-only') {
      expect(lines[3].chords).toHaveLength(4);
      expect(lines[3].chords[3].chord).toEqual({ root: 'A', suffix: '7' });
    }
  });

  it('transposes inline chords canonically without corrupting headings or markdown markers', () => {
    const src = '[Verse 1]\n[Dm7]Hold the **line** [Bb/F]tonight [A7]';
    const shifted = transposeChordPro(src, 2, false);
    expect(shifted).toBe('[Verse 1]\n[Em7]Hold the **line** [C/G]tonight [B7]');
  });

  it('converts pasted 2-line chords-above-lyrics into canonical ChordPro', () => {
    const pasted = [
      'Am          F',
      'Hello from the other side',
      'C           G/B',
      'We play all night',
    ].join('\n');

    const { converted, didConvert } = convertTwoLinePasteToChordPro(pasted, 'intl');
    expect(didConvert).toBe(true);
    expect(converted).toBe(
      '[Am]Hello from t[F]he other side\n[C]We play all [G/B]night',
    );
  });

  it('converts European H/B chords in 2-line paste into canonical B/Bb storage', () => {
    const pasted = [
      'Hm7      B        F#7',
      'Midnight train is rolling',
    ].join('\n');

    const { converted, didConvert } = convertTwoLinePasteToChordPro(pasted, 'euro');
    expect(didConvert).toBe(true);
    expect(converted).toBe('[Bm7]Midnight [Bb]train is [F#7]rolling');
  });

  it('does not falsely convert ordinary English lyrics starting with A or Am', () => {
    const pasted = ['Am I ready for the show', 'A quiet night begins'].join('\n');
    const { converted, didConvert } = convertTwoLinePasteToChordPro(pasted, 'intl');
    expect(didConvert).toBe(false);
    expect(converted).toBe(pasted);
  });

  it('renders clean 2-line chord-over-lyric plain text honoring transpose and euro notation', () => {
    const src = '### Verse\n[Am]Streetlights [B7]glowing **bright**';
    const intlOut = renderChordProToTwoLinePlainText(src, {
      semitones: 0,
      notation: 'intl',
    });
    expect(intlOut).toBe('[Verse]\nAm           B7\nStreetlights glowing bright');

    const euroOut = renderChordProToTwoLinePlainText(src, {
      semitones: 0,
      notation: 'euro',
    });
    expect(euroOut).toBe('[Verse]\nAm           H7\nStreetlights glowing bright');

    const noChords = renderChordProToTwoLinePlainText(src, {
      showChords: false,
    });
    expect(noChords).toBe('[Verse]\nStreetlights glowing bright');
  });
});
