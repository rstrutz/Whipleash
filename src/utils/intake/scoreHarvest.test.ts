import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import type { AlphaTabModule } from '../alphaTabLoader';
import { harvestScoreBytes } from './scoreHarvest';

const PTB_FIXTURE = resolve(process.cwd(), 'tests/fixtures/sample-v17.ptb');
const loadAlphaTabForTest = async () => alphaTab as unknown as AlphaTabModule;

describe('harvestScoreBytes (instrument-aware headless score harvest)', () => {
  it('selects guitar track (index 0) and harvests tuning, capo, BPM, timeSig, duration, and lyrics from .ptb', async () => {
    const bytes = new Uint8Array(readFileSync(PTB_FIXTURE));
    const res = await harvestScoreBytes(bytes, 'iron-riff.ptb', 'guitar', {
      loadAlphaTabFn: loadAlphaTabForTest,
    });

    expect(res.defaultTrackIndex).toBe(0);
    expect(res.title).toBe('Iron Riff');
    expect(res.metadata.artist).toBe('Whipleash Test Band');
    expect(res.metadata.bpm).toBe(128);
    expect(res.metadata.timeSignature).toBe('4/4');
    expect(res.metadata.tuning).toBe('Drop D');
    expect(res.metadata.capo).toBe(2);
    expect(res.metadata.duration).toMatch(/^\d+:\d{2}$/);
    expect(res.embeddedLyrics).toContain('Turn the amp up loud');
  });

  it('auto-selects bass track (index 1) and harvests bass tuning when defaultInstrument is bass', async () => {
    const bytes = new Uint8Array(readFileSync(PTB_FIXTURE));
    const res = await harvestScoreBytes(bytes, 'iron-riff.ptb', 'bass', {
      loadAlphaTabFn: loadAlphaTabForTest,
    });

    expect(res.defaultTrackIndex).toBe(1);
    expect(res.metadata.tuning).toBe('E Std');
    expect(res.metadata.capo).toBeUndefined();
  });

  it('defaults to track 0 when defaultInstrument is none or unmatched', async () => {
    const bytes = new Uint8Array(readFileSync(PTB_FIXTURE));
    const resNone = await harvestScoreBytes(bytes, 'iron-riff.ptb', 'none', {
      loadAlphaTabFn: loadAlphaTabForTest,
    });
    expect(resNone.defaultTrackIndex).toBeUndefined();
    expect(resNone.metadata.tuning).toBe('Drop D');

    const resDrums = await harvestScoreBytes(bytes, 'iron-riff.ptb', 'drums', {
      loadAlphaTabFn: loadAlphaTabForTest,
    });
    expect(resDrums.defaultTrackIndex).toBeUndefined();
  });
});
