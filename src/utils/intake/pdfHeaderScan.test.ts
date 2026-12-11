import { describe, expect, it } from 'vitest';
import { extractPdfHeaderMetadataFromItems } from './pdfHeaderScan';

describe('pdfHeaderScan page-1 text-only header extraction', () => {
  it('extracts Key, Capo, BPM/Tempo, Tuning, and Time Signature from page-1 text items with zero canvas', () => {
    const items = [
      { str: 'Midnight Train', transform: [1, 0, 0, 1, 72, 740] },
      { str: 'Key: Am', transform: [1, 0, 0, 1, 72, 710] },
      { str: 'Capo: 3', transform: [1, 0, 0, 1, 180, 710] },
      { str: 'Tempo: 112 BPM', transform: [1, 0, 0, 1, 290, 710] },
      { str: 'Tuning: Drop D', transform: [1, 0, 0, 1, 72, 690] },
      { str: 'Time: 6/8', transform: [1, 0, 0, 1, 210, 690] },
      { str: 'Verse 1 lyrics start below', transform: [1, 0, 0, 1, 72, 620] },
    ];

    const meta = extractPdfHeaderMetadataFromItems(items, 'intl');
    expect(meta).toEqual({
      key: 'Am',
      capo: 3,
      bpm: 112,
      tuning: 'Drop D',
      timeSignature: '6/8',
    });
  });

  it('normalizes German/Czech H/B key notation to canonical B/Bb storage', () => {
    const items = [
      { str: 'Tónina: Hmi', transform: [1, 0, 0, 1, 50, 720] },
      { str: 'Kapodastr: 2', transform: [1, 0, 0, 1, 160, 720] },
    ];
    const meta = extractPdfHeaderMetadataFromItems(items, 'euro');
    expect(meta.key).toBe('Bm');
    expect(meta.capo).toBe(2);
  });

  it('returns empty object when page-1 items contain no recognizable header fields', () => {
    const meta = extractPdfHeaderMetadataFromItems([
      { str: 'Just a scanned chart title', transform: [1, 0, 0, 1, 50, 720] },
    ]);
    expect(meta).toEqual({});
  });
});
