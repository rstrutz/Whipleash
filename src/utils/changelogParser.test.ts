import { describe, expect, it } from 'vitest';
import {
  getAppChangelogReleases,
  parseChangelog,
  parseInlineMarkdown,
} from './changelogParser';

describe('changelogParser (zero-dependency CHANGELOG.md parser)', () => {
  it('parses the real repository CHANGELOG.md accurately', () => {
    const releases = getAppChangelogReleases();
    expect(releases.length).toBeGreaterThanOrEqual(3);

    const latest = releases[0];
    expect(latest.version).toBe('2.0.2');
    expect(latest.date).toBe('2026-12-08');
    expect(latest.bullets.length).toBeGreaterThanOrEqual(4);
    expect(latest.bullets[0]).toContain('Smart Auto-Scroll');

    const v201 = releases.find((r) => r.version === '2.0.1');
    expect(v201).toBeDefined();
    expect(v201?.date).toBe('2026-12-07');
    expect(v201?.bullets[0]).toContain('Public-Domain Sample Pack');

    const v200 = releases.find((r) => r.version === '2.0.0');
    expect(v200).toBeDefined();
    expect(v200?.date).toBe('2026-12-05');
    // Indented sub-bullets under Interactive Score & Practice Audio Engine are folded cleanly
    const scoreBullet = v200?.bullets.find((b) =>
      b.includes('Interactive Score & Practice Audio Engine'),
    );
    expect(scoreBullet).toContain('@coderline/alphatab');
    expect(scoreBullet).toContain('Audio Pool');
    // No heading-only orphaned bullet left behind
    expect(v200?.bullets.some((b) => b.trim() === '**Interactive Score & Practice Audio Engine:**')).toBe(
      false,
    );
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
