import { describe, expect, it, vi } from 'vitest';
import {
  COVER_MAX_BYTES,
  COVER_PASS_1_SIZE,
  COVER_PASS_2_SIZE,
  processSongCoverImage,
  type DecodedCoverSource,
} from './coverImage';

function fakeDecoded(cleanup = vi.fn()): DecodedCoverSource {
  return {
    width: 1200,
    height: 800,
    source: {} as CanvasImageSource,
    cleanup,
  };
}

function makeBlobOfSize(size: number, type: string): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

describe('Phase 3: <= 30 KB Safari-safe Cover Art pipeline (coverImage.ts)', () => {
  it('enforces <= 30 KB ceiling by stepping down quality and dimensions (192 -> 144) and rejects if still over cap', async () => {
    const file = new File([new Uint8Array(100)], 'album.png', { type: 'image/png' });
    const cleanup = vi.fn();
    const calls: Array<{ size: number; mime: string; quality: number }> = [];

    const processed = await processSongCoverImage(file, {
      decodeImage: async () => fakeDecoded(cleanup),
      encodeAtSize: async (_decoded, targetSize, mime, quality) => {
        calls.push({ size: targetSize, mime, quality });
        // Stay over 30 KB on all 192px attempts, succeed on 144px q=0.50
        if (targetSize === COVER_PASS_2_SIZE && quality <= 0.5) {
          return makeBlobOfSize(24_500, 'image/webp');
        }
        return makeBlobOfSize(COVER_MAX_BYTES + 2048, 'image/webp');
      },
    });

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(processed.mimeType).toBe('image/webp');
    expect(processed.fileName).toBe('cover.webp');
    expect(processed.size).toBe(24_500);
    expect(processed.size).toBeLessThanOrEqual(COVER_MAX_BYTES);
    expect(calls).toEqual([
      { size: COVER_PASS_1_SIZE, mime: 'image/webp', quality: 0.8 },
      { size: COVER_PASS_1_SIZE, mime: 'image/webp', quality: 0.65 },
      { size: COVER_PASS_1_SIZE, mime: 'image/webp', quality: 0.5 },
      { size: COVER_PASS_1_SIZE, mime: 'image/webp', quality: 0.35 },
      { size: COVER_PASS_2_SIZE, mime: 'image/webp', quality: 0.65 },
      { size: COVER_PASS_2_SIZE, mime: 'image/webp', quality: 0.5 },
    ]);

    // If even 144px q=0.35 exceeds 30 KB, rejects cleanly
    await expect(
      processSongCoverImage(file, {
        decodeImage: async () => fakeDecoded(),
        encodeAtSize: async () => makeBlobOfSize(COVER_MAX_BYTES + 500, 'image/webp'),
      }),
    ).rejects.toThrow(/30 KB/i);
  });

  it('detects Safari silent PNG fallback when WebP is requested (blob.type !== "image/webp") and switches to JPEG', async () => {
    const file = new File([new Uint8Array(100)], 'photo.jpg', { type: 'image/jpeg' });
    const attemptedMimes: string[] = [];

    const processed = await processSongCoverImage(file, {
      decodeImage: async () => fakeDecoded(),
      encodeAtSize: async (_decoded, _targetSize, mime, quality) => {
        attemptedMimes.push(`${mime}@${quality}`);
        if (mime === 'image/webp') {
          // Simulate Safari returning image/png silently instead of image/webp!
          return makeBlobOfSize(12_000, 'image/png');
        }
        return makeBlobOfSize(18_400, 'image/jpeg');
      },
    });

    expect(processed.mimeType).toBe('image/jpeg');
    expect(processed.fileName).toBe('cover.jpg');
    expect(processed.size).toBe(18_400);
    expect(attemptedMimes).toEqual(['image/webp@0.8', 'image/jpeg@0.8']);
  });

  it('rejects unsupported MIME types (e.g. desktop HEIC, SVG, PDF) cleanly', async () => {
    const heic = new File([new Uint8Array(10)], 'iphone.heic', { type: 'image/heic' });
    const heicNoMime = new File([new Uint8Array(10)], 'iphone.heic', { type: '' });
    const svg = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    const pdf = new File(['%PDF'], 'sheet.pdf', { type: 'application/pdf' });

    await expect(processSongCoverImage(heic)).rejects.toThrow(/Unsupported cover image format/i);
    await expect(processSongCoverImage(heicNoMime)).rejects.toThrow(/Unsupported cover image format/i);
    await expect(processSongCoverImage(svg)).rejects.toThrow(/Unsupported cover image format/i);
    await expect(processSongCoverImage(pdf)).rejects.toThrow(/Unsupported cover image format/i);
  });
});
