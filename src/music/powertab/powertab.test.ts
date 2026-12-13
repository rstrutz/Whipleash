import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import {
  convertPowerTabToMusicXml,
  hasPowerTabMagic,
  parsePowerTabV17,
} from './index';

const FIXTURE_PATH = resolve(process.cwd(), 'tests/fixtures/sample-v17.ptb');

describe('PowerTab v1.7 (.ptb) parser and MusicXML converter', () => {
  it('parses a real PowerTab v1.7 binary fixture with Guitar + Bass sections', () => {
    const raw = new Uint8Array(readFileSync(FIXTURE_PATH));
    expect(hasPowerTabMagic(raw)).toBe(true);

    const parsed = parsePowerTabV17(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.document.version).toBe(4);
    expect(parsed.document.header.title).toBe('Iron Riff');
    expect(parsed.document.header.artist).toBe('Whipleash Test Band');
    expect(parsed.document.header.lyrics).toContain('Turn the amp up loud');

    expect(parsed.document.guitarScore.guitars).toHaveLength(1);
    expect(parsed.document.guitarScore.guitars[0].description).toBe('Lead Guitar');
    expect(parsed.document.guitarScore.guitars[0].capo).toBe(2);
    expect(parsed.document.guitarScore.guitars[0].tuning.notes).toEqual([64, 59, 55, 50, 45, 38]);
    expect(parsed.document.guitarScore.tempoMarkers[0]?.beatsPerMinute).toBe(128);

    expect(parsed.document.bassScore.guitars).toHaveLength(1);
    expect(parsed.document.bassScore.guitars[0].description).toBe('Electric Bass');
    expect(parsed.document.bassScore.guitars[0].tuning.notes).toEqual([43, 38, 33, 28]);
  });

  it('converts v1.7 fixture to multi-track MusicXML accepted cleanly by alphaTab ScoreLoader', () => {
    const raw = new Uint8Array(readFileSync(FIXTURE_PATH));
    const converted = convertPowerTabToMusicXml(raw);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;

    // Verify key MusicXML elements (merged parts, capo, repeats, endings, rehearsal mark, harmonies, techniques)
    expect(converted.musicXml).toContain('<part-name>Lead Guitar</part-name>');
    expect(converted.musicXml).toContain('<part-name>Electric Bass</part-name>');
    expect(converted.musicXml).toContain('<capo>2</capo>');
    expect(converted.musicXml).toContain('<rehearsal>A - Intro</rehearsal>');
    expect(converted.musicXml).toContain('<repeat direction="forward"/>');
    expect(converted.musicXml).toContain('<repeat direction="backward"');
    expect(converted.musicXml).toContain('<ending number="1"');
    expect(converted.musicXml).toContain('<ending number="2"');
    expect(converted.musicXml).toContain('<harmony>');
    expect(converted.musicXml).toContain('<kind text="m">minor</kind>');
    expect(converted.musicXml).toContain('<kind>major</kind>');
    expect(converted.musicXml).not.toContain('text="Dm"');
    expect(converted.musicXml).toContain('<hammer-on type="start">H</hammer-on>');
    expect(converted.musicXml).toContain('<bend-alter>2</bend-alter>');
    expect(converted.musicXml).toContain('<harmonic>');

    // Live verification through alphaTab's headless ScoreLoader (zero renderer/SoundFont)
    const settings = new alphaTab.Settings();
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      converted.musicXmlBytes,
      settings,
    );
    expect(score.title.replace(/\u00a0/g, ' ')).toBe('Iron Riff');
    expect(score.artist.replace(/\u00a0/g, ' ')).toBe('Whipleash Test Band');
    expect(score.tempo).toBe(128);
    expect(score.tracks).toHaveLength(2);
    expect(score.tracks[0].name.replace(/\u00a0/g, ' ')).toBe('Lead Guitar');
    expect(score.tracks[0].staves[0].capo).toBe(2);
    expect(score.tracks[0].staves[0].stringTuning.tunings).toEqual([64, 59, 55, 50, 45, 38]);
    expect(score.tracks[1].name.replace(/\u00a0/g, ' ')).toBe('Electric Bass');
    expect(score.tracks[1].staves[0].stringTuning.tunings).toEqual([43, 38, 33, 28]);
    expect(score.masterBars.length).toBeGreaterThanOrEqual(4);
    expect(score.masterBars[0].timeSignatureNumerator).toBe(4);
    expect(score.masterBars[0].timeSignatureDenominator).toBe(4);
  });

  it('rejects pre-1.7 PowerTab files with explicit pre-1.7 reason', () => {
    const pre17 = new Uint8Array([0x70, 0x74, 0x61, 0x62, 0x03, 0x00, 0x00, 0x00]);
    const res = convertPowerTabToMusicXml(pre17);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('pre-1.7');
    expect(res.message.toLowerCase()).toContain('1.7');
  });

  it('rejects non-ptb magic and truncated/corrupt payloads without throwing', () => {
    const wrongMagic = new TextEncoder().encode('not-a-powertab-file');
    const r1 = convertPowerTabToMusicXml(wrongMagic);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe('corrupt');

    const raw = new Uint8Array(readFileSync(FIXTURE_PATH));
    const truncated = raw.slice(0, 48);
    const r2 = convertPowerTabToMusicXml(truncated);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe('corrupt');
  });
});
