import { describe, expect, it } from 'vitest';
import {
  CLIP_CLIPBOARD_PREFIX,
  MAX_CLIP_PAYLOAD_BYTES,
  sanitizeClipPayload,
} from './clipSanitizer';

describe('clipSanitizer', () => {
  it('enforces the 200 KB max payload cap', () => {
    const huge = 'a'.repeat(MAX_CLIP_PAYLOAD_BYTES + 1024);
    const res = sanitizeClipPayload({ title: 'Huge', content: huge });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('200 KB');
    }
  });

  it('sanitizes Ultimate Guitar BBCode, strips clutter, and peels metadata', () => {
    const raw = {
      title: 'Wish You Were Here',
      artist: 'Pink Floyd',
      sourceUrl: 'https://tabs.ultimate-guitar.com/tab/pink-floyd/wish-you-were-here-chords',
      content: [
        'Difficulty: beginner',
        'Tuning: E A D G B E',
        'Capo: 2',
        '[ch]Em7[/ch]        [ch]G[/ch]',
        'So, so you think you can tell',
      ].join('\n'),
      unknownInjectedField: '<script>alert(1)</script>',
    };

    const res = sanitizeClipPayload(raw, 'intl');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload.kind).toBe('lyrics');
      expect(res.payload.title).toBe('Wish You Were Here');
      expect(res.payload.artist).toBe('Pink Floyd');
      expect(res.payload.content).toContain('[Em7]');
      expect(res.payload.content).not.toContain('Difficulty: beginner');
      expect(res.payload.metadata.capo).toBe(2);
    }
  });

  it('normalizes Czech Písničky-Akordy H/B and mi chords via Phase 2.1-2 pasteSanitizer', () => {
    const tagged =
      CLIP_CLIPBOARD_PREFIX +
      JSON.stringify({
        title: 'Bratříčku, zavírej vrátka',
        artist: 'Karel Kryl',
        sourceUrl: 'https://pisnicky-akordy.cz/karel-kryl/bratricku',
        content: [
          'pisnicky-akordy.cz',
          'Hmi          A',
          'Bratříčku nevzlykej, to nejsou bubáci',
        ].join('\n'),
      });

    const res = sanitizeClipPayload(tagged, 'intl');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload.kind).toBe('lyrics');
      expect(res.payload.content).toContain('[Bm]');
      expect(res.payload.content).not.toContain('pisnicky-akordy.cz');
    }
  });

  it('rejects javascript: source URLs and routes YouTube clips cleanly', () => {
    const jsProto = sanitizeClipPayload({
      title: 'Bad link',
      sourceUrl: 'javascript:alert(1)',
      content: 'Just some rehearsal notes',
    });
    expect(jsProto.ok).toBe(true);
    if (jsProto.ok) {
      expect(jsProto.payload.sourceUrl).toBeUndefined();
    }

    const yt = sanitizeClipPayload({
      title: '(2) Comfortably Numb Solo - YouTube',
      artist: 'David Gilmour',
      sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90',
      content: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90',
    });
    expect(yt.ok).toBe(true);
    if (yt.ok) {
      expect(yt.payload.kind).toBe('youtube');
      expect(yt.payload.title).toBe('Comfortably Numb Solo');
      expect(yt.payload.youtubeStartSeconds).toBe(90);
    }
  });
});
