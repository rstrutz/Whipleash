import { describe, expect, it } from 'vitest';
import {
  buildBrowserClipperHref,
  CLIP_MSG_ACK,
  CLIP_MSG_PAYLOAD,
  CLIP_MSG_READY,
} from './clipperScript';
import { CLIP_CLIPBOARD_PREFIX } from './clipSanitizer';

describe('clipperScript', () => {
  it('generates a valid javascript: IIFE bound to target origin with all 4 site extractors & clipboard fallback', () => {
    const href = buildBrowserClipperHref('https://whipleash.app/');
    expect(href.startsWith('javascript:(function(){')).toBe(true);
    expect(href).toContain('"https://whipleash.app"');
    expect(href).toContain('ultimate-guitar.com');
    expect(href).toContain('pisnicky-akordy.cz');
    expect(href).toContain('songsterr.com');
    expect(href).toContain('youtube.com');
    expect(href).toContain(CLIP_MSG_READY);
    expect(href).toContain(CLIP_MSG_PAYLOAD);
    expect(href).toContain(CLIP_MSG_ACK);
    expect(href).toContain(CLIP_CLIPBOARD_PREFIX);

    // Ensure generated JS parses cleanly with zero syntax errors
    const code = href.slice('javascript:'.length);
    expect(() => new Function(code)).not.toThrow();
  });
});
