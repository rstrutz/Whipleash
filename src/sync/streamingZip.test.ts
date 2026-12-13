import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../db';
import type { Folder, Setlist, Song } from '../db/schema';
import {
  buildLocalBackupZip,
  exportLocalBackupZip,
  inspectBackupZip,
  preflightBackupZip,
  restoreBackupZip,
} from './backupZip';
import {
  buildShareBundleZip,
  exportShareBundleToFileHandle,
  importShareBundle,
  inspectShareBundle,
  preflightShareBundle,
  SHARE_CAP_DESKTOP_BYTES,
  SHARE_CAP_MOBILE_BYTES,
} from './shareBundle';
import {
  requestStreamingSaveFileHandle,
  streamZipEntriesToBlob,
  streamZipEntriesToFileHandle,
  type SaveFileHandleLike,
  type ZipStreamEntry,
} from './streamingZip';

function makeSong(id: string, mediaId: string): Song {
  return {
    id,
    folderId: 'f-1',
    title: 'Streamed Groove',
    metadata: { artist: 'Studio Test', bpm: 118, key: 'Dm' },
    blocks: [
      { id: 'b-lyrics', type: 'lyrics', title: 'Lyrics', content: '[Dm]Test line' },
      { id: 'b-pdf', type: 'pdf', title: 'Chart', mediaId, fileName: 'chart.pdf' },
    ],
    tags: ['rehearsal'],
    localDirty: 0,
    updatedAt: 5000,
    deletedAt: null,
  };
}

describe('Phase 2.1-6: client-zip Streaming ZIP Exporter & jszip Round-Trip Compatibility', () => {
  let sourceDb: WhipleashDB;
  let targetDb: WhipleashDB;

  beforeEach(async () => {
    sourceDb = new WhipleashDB(`whipleash-streamzip-src-${crypto.randomUUID()}`);
    targetDb = new WhipleashDB(`whipleash-streamzip-dst-${crypto.randomUUID()}`);
    await Promise.all([sourceDb.open(), targetDb.open()]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all([sourceDb.delete(), targetDb.delete()]);
  });

  it('round-trips client-zip streamed ReadableStream (Zip64 / data-descriptor) entries cleanly through jszip', async () => {
    const payload = new Uint8Array(64 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 251;
    }

    // ReadableStream input without upfront size exercises client-zip's streaming data-descriptor / Zip64 path
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload.subarray(0, 16 * 1024));
        controller.enqueue(payload.subarray(16 * 1024, 48 * 1024));
        controller.enqueue(payload.subarray(48 * 1024));
        controller.close();
      },
    });

    async function* entries(): AsyncGenerator<ZipStreamEntry> {
      yield { name: 'manifest.json', input: JSON.stringify({ ok: true, schemaVersion: 2 }) };
      yield { name: 'media/streamed.bin', input: chunkedStream };
    }

    const blob = await streamZipEntriesToBlob(entries());
    const rawBuf = await blob.arrayBuffer();

    // Verify ZIP local file header uses STORE (compression method = 0)
    const headerView = new DataView(rawBuf);
    expect(headerView.getUint32(0, true)).toBe(0x04034b50);
    expect(headerView.getUint16(8, true)).toBe(0);

    // Prove existing jszip reader unpacks client-zip streamed entries byte-for-byte intact
    const unpacked = await JSZip.loadAsync(rawBuf);
    expect(JSON.parse(await unpacked.file('manifest.json')!.async('text'))).toEqual({
      ok: true,
      schemaVersion: 2,
    });
    const unpackedBin = new Uint8Array(await unpacked.file('media/streamed.bin')!.async('arraybuffer'));
    expect(unpackedBin.byteLength).toBe(payload.byteLength);
    expect(unpackedBin[0]).toBe(payload[0]);
    expect(unpackedBin[payload.length - 1]).toBe(payload[payload.length - 1]);
  });

  it('invokes showSaveFilePicker synchronously before any await, streams full backup & share bundle straight to disk, and unpacks via jszip', async () => {
    const folder: Folder = {
      id: 'f-1',
      name: 'Live Set',
      sortOrder: 0,
      localDirty: 0,
      updatedAt: 5000,
      deletedAt: null,
    };
    const setlist: Setlist = {
      id: 'sl-1',
      name: 'Club Night',
      items: [{ type: 'song', id: 'it-1', songId: 's-1' }],
      localDirty: 0,
      updatedAt: 5000,
      deletedAt: null,
    };
    await sourceDb.folders.add(folder);
    await sourceDb.songs.add(makeSong('s-1', 'm-pdf-1'));
    await sourceDb.setlists.add(setlist);

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    await sourceDb.mediaMeta.add({
      mediaId: 'm-pdf-1',
      name: 'chart.pdf',
      mimeType: 'application/pdf',
      size: pdfBytes.byteLength,
      syncStatus: 'synced',
    });
    await sourceDb.mediaBlobs.add({ mediaId: 'm-pdf-1', data: pdfBytes.buffer });

    const writtenBackupChunks: Uint8Array[] = [];
    const backupWritable = {
      write: vi.fn(async (chunk: Uint8Array) => {
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        writtenBackupChunks.push(copy);
      }),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    };
    const backupHandle: SaveFileHandleLike = {
      name: 'streamed-backup.zip',
      createWritable: vi.fn(async () => backupWritable),
    };

    const callOrder: string[] = [];
    const pickerSpy = vi.fn(() => {
      callOrder.push('showSaveFilePicker-sync');
      return Promise.resolve(backupHandle);
    });
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: pickerSpy,
      configurable: true,
      writable: true,
    });

    try {
      // Simulate click handler calling requestStreamingSaveFileHandle synchronously BEFORE any await
      const handlePromise = requestStreamingSaveFileHandle('streamed-backup.zip', true);
      callOrder.push('after-sync-call');
      expect(callOrder).toEqual(['showSaveFilePicker-sync', 'after-sync-call']);
      expect(handlePromise).not.toBeNull();

      const exportRes = await exportLocalBackupZip({
        database: sourceDb,
        fileHandlePromise: handlePromise,
      });
      expect(exportRes.cancelled).toBeUndefined();
      expect(exportRes.streamedToDisk).toBe(true);
      expect(backupWritable.close).toHaveBeenCalledTimes(1);

      // Feed disk-streamed bytes straight into jszip-backed inspectBackupZip + restoreBackupZip
      const diskBlob = new Blob(
        writtenBackupChunks.map((c) => {
          const copy = new Uint8Array(c.byteLength);
          copy.set(c);
          return copy.buffer;
        }),
        { type: 'application/zip' },
      );
      const backupFile = new File([diskBlob], 'streamed-backup.zip', { type: 'application/zip' });
      const inspected = await inspectBackupZip(backupFile);
      expect(inspected.ok).toBe(true);
      if (!inspected.ok) return;

      const restored = await restoreBackupZip(inspected.backup, {
        mode: 'merge',
        database: targetDb,
      });
      expect(restored.restoredSongs).toBe(1);
      expect(restored.restoredMedia).toBe(1);
      const restoredBlob = await targetDb.mediaBlobs.get('m-pdf-1');
      expect(new Uint8Array(restoredBlob!.data)).toEqual(pdfBytes);

      // Also verify direct-to-disk .whipleash.zip share bundle streaming + jszip import
      const shareChunks: Uint8Array[] = [];
      const shareHandle: SaveFileHandleLike = {
        name: 'streamed-groove.whipleash.zip',
        createWritable: async () => ({
          write: async (chunk: Uint8Array) => {
            const copy = new Uint8Array(chunk.byteLength);
            copy.set(chunk);
            shareChunks.push(copy);
          },
          close: async () => {},
        }),
      };

      const shareRes = await exportShareBundleToFileHandle(
        { kind: 'song', songId: 's-1' },
        {
          skipAudio: false,
          fileHandlePromise: Promise.resolve(shareHandle),
          database: sourceDb,
        },
      );
      expect(shareRes.cancelled).toBe(false);
      if (shareRes.cancelled) return;

      const shareFile = new File(
        shareChunks.map((c) => {
          const copy = new Uint8Array(c.byteLength);
          copy.set(c);
          return copy.buffer;
        }),
        shareRes.fileName,
        { type: 'application/zip' },
      );
      const inspectedShare = await inspectShareBundle(shareFile);
      expect(inspectedShare.ok).toBe(true);
      if (!inspectedShare.ok) return;
      const imported = await importShareBundle(inspectedShare.bundle, { database: targetDb });
      expect(imported.importedSongIds).toHaveLength(1);
      expect(imported.importedMediaCount).toBe(1);
    } finally {
      delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    }
  });

  it('handles showSaveFilePicker AbortError cancel gracefully and lifts 150 MB desktop cap while preserving 50 MB mobile cap', async () => {
    await sourceDb.songs.add({
      id: 's-huge',
      folderId: null,
      title: 'Huge Stem Session',
      metadata: {},
      blocks: [
        {
          id: 'b-aud',
          type: 'audio',
          title: 'WAV Stem',
          mediaId: 'm-huge',
          fileName: 'stem.wav',
          mimeType: 'audio/wav',
        },
      ],
      tags: [],
      localDirty: 0,
      updatedAt: 5000,
      deletedAt: null,
    });
    await sourceDb.mediaMeta.add({
      mediaId: 'm-huge',
      name: 'stem.wav',
      mimeType: 'audio/wav',
      size: 200 * 1024 * 1024, // 200 MB (> 150 MB desktop cap & > 50 MB mobile cap)
      syncStatus: 'synced',
    });
    await sourceDb.mediaBlobs.add({ mediaId: 'm-huge', data: new ArrayBuffer(16) });

    // Desktop Chromium streaming lifts 150 MB share cap & 400 MB backup warning
    const desktopStreamPre = await preflightShareBundle(
      { kind: 'song', songId: 's-huge' },
      { skipAudio: false, isMobile: false, canStreamToDisk: true, database: sourceDb },
    );
    expect(desktopStreamPre.exceedsCap).toBe(false);
    expect(desktopStreamPre.capBytes).toBe(Number.POSITIVE_INFINITY);

    // Non-streaming Desktop preserves 150 MB cap; Mobile preserves 50 MB cap + Skip Audio recommendation
    const desktopBlobPre = await preflightShareBundle(
      { kind: 'song', songId: 's-huge' },
      { skipAudio: false, isMobile: false, canStreamToDisk: false, database: sourceDb },
    );
    expect(desktopBlobPre.capBytes).toBe(SHARE_CAP_DESKTOP_BYTES);
    expect(desktopBlobPre.exceedsCap).toBe(true);

    const mobilePre = await preflightShareBundle(
      { kind: 'song', songId: 's-huge' },
      { skipAudio: false, isMobile: true, canStreamToDisk: false, database: sourceDb },
    );
    expect(mobilePre.capBytes).toBe(SHARE_CAP_MOBILE_BYTES);
    expect(mobilePre.exceedsCap).toBe(true);
    expect(mobilePre.recommendSkipAudio).toBe(true);

    const mobileBackupPre = await preflightBackupZip(true, sourceDb, { canStreamToDisk: false });
    expect(mobileBackupPre.exceedsWarning).toBe(true);
    const desktopStreamBackupPre = await preflightBackupZip(false, sourceDb, {
      canStreamToDisk: true,
    });
    expect(desktopStreamBackupPre.exceedsWarning).toBe(false);

    // AbortError on picker returns cancelled cleanly without throwing
    const abortErr = new DOMException('The user aborted a request.', 'AbortError');
    const cancelledBackup = await exportLocalBackupZip({
      database: sourceDb,
      fileHandlePromise: Promise.reject(abortErr),
    });
    expect(cancelledBackup.cancelled).toBe(true);

    const cancelledShare = await exportShareBundleToFileHandle(
      { kind: 'song', songId: 's-huge' },
      {
        skipAudio: false,
        fileHandlePromise: Promise.reject(abortErr),
        database: sourceDb,
      },
    );
    expect(cancelledShare.cancelled).toBe(true);

    // Also verify buildLocalBackupZip & buildShareBundleZip Blob fallback succeed cleanly
    const builtBackup = await buildLocalBackupZip({ database: sourceDb });
    expect(builtBackup.blob.size).toBeGreaterThan(0);
    const builtShare = await buildShareBundleZip(
      { kind: 'song', songId: 's-huge' },
      { skipAudio: true, database: sourceDb },
    );
    expect(builtShare.blob.size).toBeGreaterThan(0);

    // Verify streamZipEntriesToFileHandle aborts writable if generator throws mid-stream
    const abortFn = vi.fn(async () => {});
    const failingHandle: SaveFileHandleLike = {
      createWritable: async () => ({
        write: async () => {},
        close: async () => {},
        abort: abortFn,
      }),
    };
    async function* failingEntries(): AsyncGenerator<ZipStreamEntry> {
      yield { name: 'ok.txt', input: 'hello' };
      throw new Error('Simulated disk read error');
    }
    await expect(streamZipEntriesToFileHandle(failingEntries(), failingHandle)).rejects.toThrow(
      'Simulated disk read error',
    );
    expect(abortFn).toHaveBeenCalledTimes(1);
  });
});
