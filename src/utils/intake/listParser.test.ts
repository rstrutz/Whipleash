import { describe, expect, it } from 'vitest';
import {
  extractInlineSongHints,
  parseSongListText,
  swapListTitleAndArtist,
} from './listParser';

describe('listParser', () => {
  it('parses Artist - Title, numbering, bullets, and inline hints while preserving non-hint parentheticals', () => {
    const input = `
      1. Metallica - Master of Puppets (Standard) [212 BPM] [Key Em] [8:35]
      - Tool - Schism (Drop D) [107 BPM] (5/4)
      • Oasis - Wonderwall [Capo 2, Key F#m] (Acoustic)
      ---
      04) Simple Song Only
    `;

    const items = parseSongListText(input, 'intl');
    expect(items).toHaveLength(4);

    expect(items[0]).toMatchObject({
      artist: 'Metallica',
      title: 'Master of Puppets',
      metadata: {
        tuning: 'E Std',
        bpm: 212,
        key: 'Em',
        duration: '8:35',
      },
    });

    expect(items[1]).toMatchObject({
      artist: 'Tool',
      title: 'Schism',
      metadata: {
        tuning: 'Drop D',
        bpm: 107,
        timeSignature: '5/4',
      },
    });

    expect(items[2]).toMatchObject({
      artist: 'Oasis',
      title: 'Wonderwall (Acoustic)',
      metadata: {
        capo: 2,
        key: 'F#m',
      },
    });

    expect(items[3]).toMatchObject({
      artist: '',
      title: 'Simple Song Only',
    });
  });

  it('normalizes European H/B key hints into canonical Anglo-American spelling', () => {
    const res = extractInlineSongHints('Karel Kryl - Bratříčku [Key Hm] [3:12]', 'euro');
    expect(res.cleaned).toBe('Karel Kryl - Bratříčku');
    expect(res.metadata).toMatchObject({
      key: 'Bm',
      duration: '3:12',
    });
  });

  it('swaps Title and Artist only on rows where Artist is populated', () => {
    const items = parseSongListText('Blackbird - The Beatles\nSolo Piece');
    const swapped = swapListTitleAndArtist(items);
    expect(swapped[0].artist).toBe('The Beatles');
    expect(swapped[0].title).toBe('Blackbird');
    expect(swapped[1].title).toBe('Solo Piece');
    expect(swapped[1].artist).toBe('');
  });
});
