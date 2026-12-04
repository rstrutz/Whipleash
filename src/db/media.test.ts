import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from './index';
import {
  MediaQuotaError,
  normalizeMimeByExtension,
  saveMediaFile,
} from './media';

function mockStorageEstimate(estimate: StorageEstimate | undefined) {
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: estimate
      ? {
          estimate: vi.fn().mockResolvedValue(estimate),
        }
      : undefined,
  });
}

describe('V2 media MIME normalization & storage quota pre-check', () => {
  let testDb: WhipleashDB;
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');

  beforeEach(() => {
    testDb = new WhipleashDB(`whipleash-media-test-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    testDb.close();
    await testDb.delete();
    if (originalStorageDescriptor) {
      Object.defineProperty(navigator, 'storage', originalStorageDescriptor);
    } else {
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: undefined,
      });
    }
  });

  it('normalizes empty file.type and audio/x-m4a cleanly via extension and MIME aliases', () => {
    expect(normalizeMimeByExtension('voice-memo.m4a', '')).toEqual({
      ext: 'm4a',
      mimeType: 'audio/mp4',
    });
    expect(normalizeMimeByExtension('voice-memo.M4A', 'audio/x-m4a')).toEqual({
      ext: 'm4a',
      mimeType: 'audio/mp4',
    });
    expect(normalizeMimeByExtension('recording', 'audio/x-m4a')).toEqual({
      ext: '',
      mimeType: 'audio/mp4',
    });
    expect(normalizeMimeByExtension('riff.mp3', '')).toEqual({
      ext: 'mp3',
      mimeType: 'audio/mpeg',
    });
    expect(normalizeMimeByExtension('stem.wav', '')).toEqual({
      ext: 'wav',
      mimeType: 'audio/wav',
    });
    expect(normalizeMimeByExtension('loop.ogg', '')).toEqual({
      ext: 'ogg',
      mimeType: 'audio/ogg',
    });
    expect(normalizeMimeByExtension('chart.pdf', '')).toEqual({
      ext: 'pdf',
      mimeType: 'application/pdf',
    });
    expect(normalizeMimeByExtension('mystery.bin', '')).toEqual({
      ext: 'bin',
      mimeType: 'application/octet-stream',
    });
  });

  it('rejects oversized uploads with QuotaExceededError BEFORE calling file.arrayBuffer()', async () => {
    mockStorageEstimate({ usage: 950, quota: 1000 }); // Only 50 bytes remaining

    const payload = new Uint8Array(256).fill(7);
    const file = new File([payload], 'huge-rehearsal.wav', { type: '' });
    const arrayBufferSpy = vi.spyOn(file, 'arrayBuffer');

    await expect(saveMediaFile(file, testDb)).rejects.toSatisfy((err: unknown) => {
      return err instanceof MediaQuotaError && err.name === 'QuotaExceededError';
    });

    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(await testDb.mediaMeta.count()).toBe(0);
    expect(await testDb.mediaBlobs.count()).toBe(0);
  });

  it('persists V2 MediaMeta and MediaBlobRecord atomically when quota permits', async () => {
    mockStorageEstimate({ usage: 100, quota: 100_000 });

    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const file = new File([bytes], 'acoustic-take.m4a', { type: '' });

    // Ensure arrayBuffer works reliably in jsdom
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => bytes.buffer.slice(0),
      });
    }

    const meta = await saveMediaFile(file, testDb);

    expect(meta).toEqual({
      mediaId: meta.mediaId,
      name: 'acoustic-take.m4a',
      mimeType: 'audio/mp4',
      size: 8,
      syncStatus: 'local-only',
    });

    const storedMeta = await testDb.mediaMeta.get(meta.mediaId);
    const storedBlob = await testDb.mediaBlobs.get(meta.mediaId);
    expect(storedMeta).toEqual(meta);
    expect(storedBlob).toBeDefined();
    expect(storedBlob?.data.byteLength).toBe(8);
  });
});
