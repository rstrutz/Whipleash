import { describe, expect, it } from 'vitest';
import {
  getAppChangelogReleases,
  parseChangelog,
  parseInlineMarkdown,
} from './changelogParser';

describe('changelogParser (zero-dependency CHANGELOG.md parser)', () => {
  it('parses the real repository CHANGELOG.md accurately', () => {
    const releases = getAppChangelogReleases();
    expect(releases.length).toBeGreaterThanOrEqual(8);

    const latest = releases[0];
    expect(latest.version).toBe('2.4.1');
    expect(latest.date).toBe('2026-12-28');
    expect(latest.bullets.length).toBeGreaterThanOrEqual(5);
    expect(latest.bullets[0]).toContain('Studio-Recorded Sample Pack');

    const v240 = releases.find((r) => r.version === '2.4.0');
    expect(v240).toBeDefined();
    expect(v240?.date).toBe('2026-12-26');
    expect(v240?.bullets.length).toBeGreaterThanOrEqual(5);
    expect(v240?.bullets[0]).toContain('Song Info Template Search');

    const v230 = releases.find((r) => r.version === '2.3.0');
    expect(v230).toBeDefined();
    expect(v230?.date).toBe('2026-12-22');
    expect(v230?.bullets.length).toBeGreaterThanOrEqual(5);
    expect(v230?.bullets[0]).toContain('8-Instrument Audio to Tab');

    const v220 = releases.find((r) => r.version === '2.2.0');
    expect(v220).toBeDefined();
    expect(v220?.date).toBe('2026-12-19');
    expect(v220?.bullets.length).toBeGreaterThanOrEqual(5);
    expect(v220?.bullets[0]).toContain('Audio to Tab');

    const v210 = releases.find((r) => r.version === '2.1.0');
    expect(v210).toBeDefined();
    expect(v210?.date).toBe('2026-12-13');
    expect(v210?.bullets.length).toBeGreaterThanOrEqual(6);
    expect(v210?.bullets[0]).toContain('Library Cover Grid');

    const v202 = releases.find((r) => r.version === '2.0.2');
    expect(v202).toBeDefined();
    expect(v202?.date).toBe('2026-12-08');
    expect(v202?.bullets[0]).toContain('Smart Auto-Scroll');

    const v201 = releases.find((r) => r.version === '2.0.1');
    expect(v201).toBeDefined();
    expect(v201?.date).toBe('2026-12-07');
    expect(v201?.bullets[0]).toContain('Public-Domain Sample Pack');

    const v200 = releases.find((r) => r.version === '2.0.0');
    expect(v200).toBeDefined();
    expect(v200?.date).toBe('2026-12-05');
    // Indented sub-bullets under Interactive Scores & Practice Audio are folded into parent
    const scoreBullet = v200?.bullets.find((b) =>
      b.includes('Interactive Scores & Practice Audio'),
    );
    expect(scoreBullet).toContain('Guitar Pro');
    expect(scoreBullet).toContain('Saved A-B Loops');
    // No heading-only orphaned bullet left behind
    expect(v200?.bullets.some((b) => b.trim() === '**Interactive Scores & Practice Audio:**')).toBe(
      false,
    );

    // Every musician-visible release entry must remain free of dev jargon, buzzwords, and em dashes
    const allVisibleText = releases
      .flatMap((r) => [r.summary ?? '', ...r.bullets])
      .join('\n');
    for (const banned of [
      /schemaVersion/i,
      /\bDexie\b/i,
      /\bIndexedDB\b/i,
      /\bMediaBlobRecord\b/,
      /\bSyncKV\b/,
      /\bsessionStorage\b/i,
      /\bUnknownSongBlock\b/,
      /@coderline\/alphatab/i,
      /Bravura\.woff2/i,
      /sonivox\.sf2/i,
      /\bAudioCoordinator\b/,
      /\bPKCE\b/,
      /\bdrive\.file\b/i,
      /\bpurgedAt\b/,
      /\bWCAG\b/i,
      /og-banner\.png/i,
      /demo\.gif/i,
      /\bBlockReaderState\b/,
      /\bPWA\b/,
      /CHANGELOG\.md/i,
      /studio-grade|distraction-free|seamless|effortless|out of the box/i,
      /\bwhiplash\b/i,
      /\b(?:ID3|oEmbed|bookmarklet|SigV4|CORS|MediaRecorder|OfflineAudioContext|showDirectoryPicker|showSaveFilePicker|injectManifest|share_target|PROPFIND|Zip64)\b/i,
      /\b(?:ONNX|WASM|WebGPU|Viterbi|spectrogram|Basic Pitch|Beat This|alphaTex|Gp7Exporter|inference|logits|CQT|PCM|SharedArrayBuffer|COOP|COEP|A440|Guitab|Okarina|Harmonica|SCNet|HTDemucs|Demucs|BS-RoFormer|RoFormer|MuScriptor|unblend|STFT|iSTFT|Cloudflare R2|chords_lvc|Prisjam|Krumhansl|ISMIR|ADTOF|GAME|OpenVPI|SwiftF0|RMVPE|madmom|thebluescreen|D3PM|Transkun|Semi-CRF|pm2s|bulpara|MAESTRO|Kong|CRNN)\b/i,
      /\b(?:SCNet-XL|DrumSep|LarsNet|De-Reverb|Fretting-Transformer|OPFS|shader-f16|MatMulNBits|Graph Capture|IO Binding|Tier [0-3]|VRAM|KV-cache|iTunes|LRCLIB)\b/i,
      /—/,
      /!/,
    ]) {
      expect(allVisibleText).not.toMatch(banned);
    }
  });

  it('supports multiple release header formats, summaries, both - and * bullets, and ignores preamble/empty sections', () => {
    const sample = `# Changelog

All notable changes are documented here.

## [Unreleased]

## [2.1.0] - 2026-12-20
Quick holiday polish release.

### Added
* First star bullet
- Second dash bullet
  - Folded nested detail.

## v2.0.9 (2026-12-10)
- Minor fix

## 2.0.8
- Bare version heading
`;

    const releases = parseChangelog(sample);
    expect(releases).toEqual([
      {
        version: '2.1.0',
        date: '2026-12-20',
        summary: 'Quick holiday polish release.',
        bullets: ['First star bullet', 'Second dash bullet; Folded nested detail.'],
      },
      {
        version: '2.0.9',
        date: '2026-12-10',
        bullets: ['Minor fix'],
      },
      {
        version: '2.0.8',
        bullets: ['Bare version heading'],
      },
    ]);
  });

  it('handles empty and malformed markdown safely without throwing', () => {
    expect(parseChangelog('')).toEqual([]);
    expect(parseChangelog('   \n\n  ')).toEqual([]);
    expect(parseChangelog('# Only a title\nSome text without releases.')).toEqual([]);
    expect(parseChangelog('##   \n- Orphan bullet')).toEqual([]);
  });

  it('tokenizes inline bold, italic, and code safely (including code inside bold)', () => {
    expect(
      parseInlineMarkdown('**Core (`schemaVersion: 2`):** Updated *Wayfaring Stranger* with `Drop D`.'),
    ).toEqual([
      {
        kind: 'bold',
        text: 'Core (`schemaVersion: 2`):',
        children: [
          { kind: 'text', text: 'Core (' },
          { kind: 'code', text: 'schemaVersion: 2' },
          { kind: 'text', text: '):' },
        ],
      },
      { kind: 'text', text: ' Updated ' },
      { kind: 'italic', text: 'Wayfaring Stranger' },
      { kind: 'text', text: ' with ' },
      { kind: 'code', text: 'Drop D' },
      { kind: 'text', text: '.' },
    ]);

    expect(parseInlineMarkdown('')).toEqual([]);
    expect(parseInlineMarkdown('Plain text with *unclosed marker')).toEqual([
      { kind: 'text', text: 'Plain text with *unclosed marker' },
    ]);
  });
});
