import { describe, expect, it } from 'vitest';
import { isTypingTarget } from '../../config/shortcuts';
import { sanitizeAndClassifyWorkspacePaste } from './pasteSanitizer';

describe('pasteSanitizer (site-aware SongPage paste + guards)', () => {
  it('routes YouTube URLs cleanly with start timestamp', () => {
    const res = sanitizeAndClassifyWorkspacePaste('https://youtu.be/dQw4w9WgXcQ?t=42');
    expect(res?.kind).toBe('youtube');
    if (res?.kind === 'youtube') {
      expect(res.startSeconds).toBe(42);
    }
  });

  it('strips Ultimate Guitar clutter, peels header lines, and converts 2-line chords-above-lyrics to ChordPro', () => {
    const ugPaste = [
      'Tuning: Drop D',
      'Capo: 2nd fret',
      'Key: Am',
      'BPM: 118',
      'Difficulty: intermediate',
      'Author: tabhero99 [pro] 4,210',
      'Add to favorites',
      '[Verse 1]',
      'Am          G',
      'Walking down the avenue',
      'F           E',
      'Underneath the evening blue',
    ].join('\n');

    const res = sanitizeAndClassifyWorkspacePaste(ugPaste, 'intl');
    expect(res?.kind).toBe('lyrics');
    expect(res?.peeledMetadata).toEqual({
      tuning: 'Drop D',
      capo: 2,
      key: 'Am',
      bpm: 118,
    });
    if (res?.kind === 'lyrics') {
      expect(res.content).not.toContain('Difficulty:');
      expect(res.content).not.toContain('Add to favorites');
      expect(res.content).not.toContain('Tuning: Drop D');
      expect(res.content).toContain('[Am]Walking down');
      expect(res.content).toContain('[G]');
      expect(res.content).toContain('[F]Underneath');
    }
  });

  it('normalizes Czech Písničky-Akordy H/B and mi chords to canonical B/Bb ChordPro storage', () => {
    const czPaste = [
      'Písničky-Akordy.cz',
      'Transpozice: 0',
      'Kapodastr: 3',
      'Hmi          G',
      'Podzimní vítr fouká',
      'B            F#',
      'Přes starý dřevěný most',
    ].join('\n');

    const res = sanitizeAndClassifyWorkspacePaste(czPaste, 'intl');
    expect(res?.kind).toBe('lyrics');
    expect(res?.peeledMetadata.capo).toBe(3);
    if (res?.kind === 'lyrics') {
      expect(res.content).not.toContain('Transpozice');
      expect(res.content).toContain('[Bm]Podzimní');
      expect(res.content).toContain('[Bb]Přes');
    }
  });

  it('routes ASCII tabs (>= 4 staff lines) and strips Songsterr clutter', () => {
    const tabPaste = [
      'Songsterr',
      'Upgrade to Songsterr Plus',
      'Tuning: E Std',
      'e|---0---2---3---|',
      'B|---1---3---0---|',
      'G|---0---2---0---|',
      'D|---2---0---0---|',
      'A|---3-------2---|',
      'E|-----------3---|',
    ].join('\n');

    const res = sanitizeAndClassifyWorkspacePaste(tabPaste, 'intl');
    expect(res?.kind).toBe('tab');
    expect(res?.peeledMetadata.tuning).toBe('E Std');
    if (res?.kind === 'tab') {
      expect(res.content).not.toContain('Songsterr');
      expect(res.content).toContain('e|---0---2---3---|');
    }
  });

  it('routes pure chord progressions into a structured Chords block', () => {
    const chordsOnly = [
      'Intro: Am | F | C | G',
      'Chorus: F | G | Am | Em',
    ].join('\n');
    const res = sanitizeAndClassifyWorkspacePaste(chordsOnly, 'intl');
    expect(res?.kind).toBe('chords');
    if (res?.kind === 'chords') {
      expect(res.sections).toHaveLength(2);
      expect(res.sections[0].label).toBe('Intro');
      expect(res.sections[0].items.some((i) => i.kind === 'chord' && i.root === 'A')).toBe(true);
    }
  });

  it('respects typing target guard for input, textarea, and contenteditable elements', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const ce = document.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    const plainDiv = document.createElement('div');

    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(textarea)).toBe(true);
    expect(isTypingTarget(ce)).toBe(true);
    expect(isTypingTarget(plainDiv)).toBe(false);
  });
});
