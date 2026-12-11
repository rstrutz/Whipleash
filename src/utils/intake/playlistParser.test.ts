import { describe, expect, it } from 'vitest';
import {
  parseCsvPlaylist,
  parsePlaylistFileContent,
  parseRfc4180Csv,
} from './playlistParser';

describe('playlistParser', () => {
  it('parses RFC-4180 CSV with BOM, quoted commas, escaped quotes, and embedded newlines', () => {
    const raw = `\uFEFFTitle,Artist,Notes\r\n"Hello, ""World""","Band, The","Line 1\nLine 2"\r\nPlain,Solo,ok`;
    const rows = parseRfc4180Csv(raw);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual(['Hello, "World"', 'Band, The', 'Line 1\nLine 2']);
  });

  it('auto-detects Spotify / Exportify CSV columns including numeric Key + Mode and Duration (ms)', () => {
    const csv = [
      'Track Name,Artist Name(s),Duration (ms),Tempo,Key,Mode,Time Signature',
      '"Nothing Else Matters","Metallica",388733,142.1,4,0,6',
      '"Let It Be","The Beatles; Billy Preston",243000,71.8,0,1,4',
    ].join('\n');

    const res = parseCsvPlaylist(csv);
    expect(res.detectedPreset).toBe('spotify');
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      title: 'Nothing Else Matters',
      artist: 'Metallica',
      metadata: {
        duration: '6:29',
        bpm: 142,
        key: 'Em',
        timeSignature: '6/4',
      },
    });
    expect(res.items[1]).toMatchObject({
      title: 'Let It Be',
      artist: 'The Beatles, Billy Preston',
      metadata: {
        duration: '4:03',
        bpm: 72,
        key: 'C',
        timeSignature: '4/4',
      },
    });
  });

  it('auto-detects Rekordbox CSV with Camelot keys and semicolon-delimited Mixxx/generic CSV', () => {
    const rekordbox = [
      'Track Title,Artist,BPM,Key,Time',
      'Everlong,Foo Fighters,158.0,10B,4:10',
      'Seven Nation Army,The White Stripes,124,9A,3:52',
    ].join('\n');

    const rb = parseCsvPlaylist(rekordbox);
    expect(rb.detectedPreset).toBe('rekordbox');
    expect(rb.items[0].metadata).toMatchObject({ bpm: 158, key: 'D', duration: '4:10' });
    expect(rb.items[1].metadata).toMatchObject({ bpm: 124, key: 'Em', duration: '3:52' });

    const mixxx = [
      'Title;Artist;BPM;Key;Duration;Tuning',
      'Killing In The Name;Rage Against The Machine;89;Dm;5:14;Drop D',
    ].join('\n');
    const mx = parseCsvPlaylist(mixxx);
    expect(mx.detectedPreset).toBe('mixxx');
    expect(mx.items[0]).toMatchObject({
      title: 'Killing In The Name',
      artist: 'Rage Against The Machine',
      metadata: { bpm: 89, key: 'Dm', duration: '5:14', tuning: 'Drop D' },
    });
  });

  it('parses .m3u / .m3u8 files with #EXTINF durations and filename fallbacks', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:225,Nirvana - Smells Like Teen Spirit (Standard)',
      'C:\\Music\\nirvana_teen_spirit.mp3',
      '/Users/gig/02 - Pink Floyd - Wish You Were Here.m4a',
    ].join('\n');

    const res = parsePlaylistFileContent('gig.m3u8', m3u);
    expect(res.format).toBe('m3u');
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      artist: 'Nirvana',
      title: 'Smells Like Teen Spirit',
      metadata: { duration: '3:45', tuning: 'E Std' },
    });
    expect(res.items[1]).toMatchObject({
      artist: 'Pink Floyd',
      title: 'Wish You Were Here',
    });
  });
});
