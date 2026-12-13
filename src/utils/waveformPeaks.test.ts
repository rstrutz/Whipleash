// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../db';
import { cleanupUnusedLocalMedia } from '../db/media';
import { emptyBin, enforceBinCap, purgeSongForever } from '../db/mutations/bin';
import type { Song } from '../db/schema';
import {
  WAVEFORM_BAR_COUNT,
  WAVEFORM_DECODE_MAX_BYTES,
  WAVEFORM_PEAKS_MAX_ENTRIES,
  WAVEFORM_PEAKS_STORAGE_KEY,
  WaveformDecodeQueue,
  clearWaveformPeaks,
  computeQuantizedWaveformPeaks,
  pruneWaveformPeaks,
  readWaveformPeaks,
  writeWaveformPeaks,
} from './waveformPeaks';

function makeAudioSong(id: string, mediaId: string, deletedAt: number | null): Song {
  return {
    id,
    folderId: null,
    title: `Song ${id}`,
    metadata: {},
    blocks: [
      {
        id: `blk-${id}`,
        type: 'audio',
        title: 'Take 1',
        mediaId,
        fileName: 'take.m4a',
        mimeType: 'audio/mp4',
      },
    ],
    tags: [],
    updatedAt: 1000,
    deletedAt,
    localDirty: 1,
  };
}

describe('Phase 2.1-4: OOM-Guarded Canvas Audio Waveforms (Peaks, >25MB bypass, FIFO, LRU-100 & Pruning)', () => {
  let testDb: WhipleashDB;

  beforeEach(() => {
    window.localStorage.clear();
    testDb = new WhipleashDB(`whipleash-waveform-test-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('downsamples mono & stereo PCM into 96 normalized uint8 bars and returns zeros for silence', () => {
    const silent = computeQuantizedWaveformPeaks([new Float32Array(4096)], WAVEFORM_BAR_COUNT);
    expect(silent.length).toBe(WAVEFORM_BAR_COUNT);
    expect(Array.from(silent).every((v) => v === 0)).toBe(true);

    const ch0 = new Float32Array(9600);
    const ch1 = new Float32Array(9600);
    // First half quiet (0.25), second half loud (0.5) on ch1
    for (let i = 0; i < 4800; i += 1) ch0[i] = 0.25;
    for (let i = 4800; i < 9600; i += 1) ch1[i] = -0.5;

    const peaks = computeQuantizedWaveformPeaks([ch0, ch1], WAVEFORM_BAR_COUNT);
    expect(peaks.length).toBe(WAVEFORM_BAR_COUNT);
    expect(peaks[0]).toBe(128); // 0.25 / 0.5 -> ~128
    expect(peaks[WAVEFORM_BAR_COUNT - 1]).toBe(255); // normalized track peak
  });

  it('bypasses files > 25 MB silently without invoking blob loader or decoder', async () => {
    const loadBlob = vi.fn(async () => new ArrayBuffer(16));
    const decodeBuffer = vi.fn(async () => new Uint8Array(WAVEFORM_BAR_COUNT).fill(120));
    const queue = new WaveformDecodeQueue({ loadBlob, decodeBuffer });

    const oversized = await queue.enqueue('media-huge', WAVEFORM_DECODE_MAX_BYTES + 1);
    expect(oversized).toBeNull();
    expect(loadBlob).not.toHaveBeenCalled();
    expect(decodeBuffer).not.toHaveBeenCalled();

    // Also checks actual loaded byteLength when sizeBytes hint was omitted
    const loadOversized = vi.fn(async () => new ArrayBuffer(WAVEFORM_DECODE_MAX_BYTES + 16));
    const queue2 = new WaveformDecodeQueue({ loadBlob: loadOversized, decodeBuffer });
    const oversized2 = await queue2.enqueue('media-huge-2');
    expect(oversized2).toBeNull();
    expect(loadOversized).toHaveBeenCalledTimes(1);
    expect(decodeBuffer).not.toHaveBeenCalled();
  });

  it('strictly serializes decodes 1-at-a-time in FIFO order and deduplicates identical mediaIds', async () => {
    let activeCount = 0;
    let maxInFlight = 0;
    const decodeOrder: string[] = [];

    const loadBlob = vi.fn(async (mediaId: string) => {
      const buf = new ArrayBuffer(8);
      new DataView(buf).setUint32(0, Number(mediaId.replace('m-', '')));
      return buf;
    });

    const decodeBuffer = vi.fn(async (buffer: ArrayBuffer) => {
      activeCount += 1;
      maxInFlight = Math.max(maxInFlight, activeCount);
      const id = `m-${new DataView(buffer).getUint32(0)}`;
      decodeOrder.push(id);
      await new Promise((r) => setTimeout(r, 10));
      activeCount -= 1;
      return new Uint8Array(WAVEFORM_BAR_COUNT).fill(Number(id.replace('m-', '')));
    });

    const queue = new WaveformDecodeQueue({ loadBlob, decodeBuffer });

    const [p1, p1Dup, p2, p3] = await Promise.all([
      queue.enqueue('m-1', 1024),
      queue.enqueue('m-1', 1024),
      queue.enqueue('m-2', 1024),
      queue.enqueue('m-3', 1024),
    ]);

    expect(maxInFlight).toBe(1);
    expect(decodeOrder).toEqual(['m-1', 'm-2', 'm-3']);
    expect(decodeBuffer).toHaveBeenCalledTimes(3);
    expect(p1?.[0]).toBe(1);
    expect(p1Dup?.[0]).toBe(1);
    expect(p2?.[0]).toBe(2);
    expect(p3?.[0]).toBe(3);

    // Subsequent call hits localStorage cache directly with zero extra decodes
    const cached = await queue.enqueue('m-2', 1024);
    expect(cached?.[0]).toBe(2);
    expect(decodeBuffer).toHaveBeenCalledTimes(3);
  });

  it('enforces the 100-entry LRU cap on whipleash:waveformPeaks and supports clear/prune', () => {
    const sample = new Uint8Array(WAVEFORM_BAR_COUNT).fill(90);

    for (let i = 0; i < WAVEFORM_PEAKS_MAX_ENTRIES; i += 1) {
      writeWaveformPeaks(`id-${i}`, sample);
    }

    // Touch id-0 so it becomes most recently used before overflowing
    expect(readWaveformPeaks('id-0')?.[0]).toBe(90);

    // Adding 2 more entries should evict id-1 and id-2, keeping id-0
    writeWaveformPeaks('id-100', sample);
    writeWaveformPeaks('id-101', sample);

    const raw = JSON.parse(window.localStorage.getItem(WAVEFORM_PEAKS_STORAGE_KEY) || '{}') as Record<
      string,
      string
    >;
    expect(Object.keys(raw).length).toBe(WAVEFORM_PEAKS_MAX_ENTRIES);
    expect(readWaveformPeaks('id-0')).not.toBeNull();
    expect(readWaveformPeaks('id-1')).toBeNull();
    expect(readWaveformPeaks('id-2')).toBeNull();
    expect(readWaveformPeaks('id-101')).not.toBeNull();

    expect(pruneWaveformPeaks(['id-0', 'id-101', 'missing'])).toBe(2);
    expect(readWaveformPeaks('id-0')).toBeNull();
    expect(readWaveformPeaks('id-101')).toBeNull();

    clearWaveformPeaks();
    expect(window.localStorage.getItem(WAVEFORM_PEAKS_STORAGE_KEY)).toBeNull();
  });

  it('prunes whipleash:waveformPeaks during cleanupUnusedLocalMedia, purgeSongForever, emptyBin, and enforceBinCap', async () => {
    const sample = new Uint8Array(WAVEFORM_BAR_COUNT).fill(180);

    // 1. Orphan media cleanup
    await testDb.mediaMeta.add({
      mediaId: 'orphan-audio',
      name: 'orphan.m4a',
      mimeType: 'audio/mp4',
      size: 16,
      syncStatus: 'local-only',
    });
    await testDb.mediaBlobs.add({ mediaId: 'orphan-audio', data: new ArrayBuffer(16) });
    writeWaveformPeaks('orphan-audio', sample);

    await cleanupUnusedLocalMedia(testDb);
    expect(readWaveformPeaks('orphan-audio')).toBeNull();

    // 2. purgeSongForever
    await testDb.songs.add(makeAudioSong('song-purge', 'media-purge', 500));
    writeWaveformPeaks('media-purge', sample);
    await purgeSongForever('song-purge', testDb, 2000);
    expect(readWaveformPeaks('media-purge')).toBeNull();

    // 3. emptyBin
    await testDb.songs.add(makeAudioSong('song-empty', 'media-empty', 600));
    writeWaveformPeaks('media-empty', sample);
    await emptyBin(testDb, 3000);
    expect(readWaveformPeaks('media-empty')).toBeNull();

    // 4. enforceBinCap (31 binned songs -> oldest 1 purged)
    const binnedSongs: Song[] = [];
    for (let i = 0; i < 31; i += 1) {
      binnedSongs.push(makeAudioSong(`bin-${i}`, `media-bin-${i}`, 1000 + i));
    }
    await testDb.songs.bulkAdd(binnedSongs);
    writeWaveformPeaks('media-bin-0', sample);
    writeWaveformPeaks('media-bin-30', sample);

    await enforceBinCap(testDb, 4000);
    expect(readWaveformPeaks('media-bin-0')).toBeNull();
    expect(readWaveformPeaks('media-bin-30')).not.toBeNull();
  });
});
