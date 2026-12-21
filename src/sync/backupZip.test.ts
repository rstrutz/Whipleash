import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../db';
import type { Folder, Setlist, Song } from '../db/schema';
import { getSyncKV, setSyncKV } from '../db/syncKV';
import {
  buildLocalBackupZip,
  inspectBackupZip,
  restoreBackupZip,
} from './backupZip';
import type {
  ConnectLaunchResult,
  SyncAccountInfo,
  SyncProvider,
} from './providers/types';
import { buildShareBundleZip } from './shareBundle';
import { SYNC_CHANNEL_NAME } from './syncRunner';

function makeFolder(overrides: Partial<Folder> & { id: string }): Folder {
  return {
    name: 'Band',
    sortOrder: 0,
    icon: 'guitar',
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

function makeSong(overrides: Partial<Song> & { id: string }): Song {
  return {
    folderId: null,
    title: 'Midnight Static',
    metadata: { bpm: 132 },
    blocks: [{ id: 'b1', type: 'lyrics', title: 'Verse', content: 'Hello' }],
    tags: ['opener'],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

function makeSetlist(overrides: Partial<Setlist> & { id: string }): Setlist {
  return {
    name: 'Friday Gig',
    items: [{ type: 'song', id: 'it-1', songId: 's1' }],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

describe('Phase 3: Pure V2 Full .zip Backup Export & Dual-Mode Restore', () => {
  let sourceDb: WhipleashDB;
  let targetDb: WhipleashDB;

  beforeEach(async () => {
    sourceDb = new WhipleashDB(`whipleash-backup-src-${crypto.randomUUID()}`);
    targetDb = new WhipleashDB(`whipleash-backup-dst-${crypto.randomUUID()}`);
    await Promise.all([sourceDb.open(), targetDb.open()]);
  });

  afterEach(async () => {
    await Promise.all([sourceDb.delete(), targetDb.delete()]);
  });

  it('exports pure V2 backup including meta/mediaMeta.json and excluding purgedAt stubs, deleted setlists, and orphan media', async () => {
    await sourceDb.folders.bulkAdd([
      makeFolder({ id: 'f-live', name: 'Band' }),
      makeFolder({ id: 'f-binned', name: 'Old Folder', deletedAt: 2000 }),
      makeFolder({ id: 'f-purged', name: '', deletedAt: 1000, purgedAt: 1500 }),
    ]);

    await sourceDb.songs.bulkAdd([
      makeSong({
        id: 's-live',
        folderId: 'f-live',
        coverMediaId: 'm-cover',
        blocks: [
          { id: 'b-pdf', type: 'pdf', title: 'Chart', mediaId: 'm-pdf', fileName: 'chart.pdf' },
          { id: 'b-aud', type: 'audio', title: 'Track', mediaId: 'm-audio', fileName: 't.mp3', mimeType: 'audio/mpeg' },
        ],
      }),
      makeSong({
        id: 's-purged',
        title: '',
        blocks: [],
        tags: [],
        metadata: {},
        deletedAt: 1000,
        purgedAt: 1500,
      }),
    ]);

    await sourceDb.setlists.bulkAdd([
      makeSetlist({ id: 'sl-live', name: 'Gig Set' }),
      makeSetlist({ id: 'sl-deleted', name: 'Old Set', deletedAt: 2000 }),
    ]);

    for (const [mediaId, name, mime] of [
      ['m-cover', 'cover.jpg', 'image/jpeg'],
      ['m-pdf', 'chart.pdf', 'application/pdf'],
      ['m-audio', 't.mp3', 'audio/mpeg'],
      ['m-orphan', 'orphan.wav', 'audio/wav'],
    ]) {
      await sourceDb.mediaMeta.add({
        mediaId,
        name,
        mimeType: mime,
        size: 32,
        syncStatus: 'synced',
      });
      await sourceDb.mediaBlobs.add({
        mediaId,
        data: new Uint8Array(32).buffer,
      });
    }

    const built = await buildLocalBackupZip({ database: sourceDb });
    expect(built.manifest.format).toBe('whipleash-backup');
    expect(built.manifest.schemaVersion).toBe(2);
    expect(built.manifest.includesAudio).toBe(true);
    expect(built.folderCount).toBe(2); // live + binned (purged excluded!)
    expect(built.songCount).toBe(1); // live only (purged excluded!)
    expect(built.setlistCount).toBe(1); // live only (deleted setlist excluded!)
    expect(built.mediaCount).toBe(3); // cover + pdf + audio (orphan excluded!)

    const parsedZip = await JSZip.loadAsync(await built.blob.arrayBuffer());
    expect(parsedZip.file('manifest.json')).not.toBeNull();
    expect(parsedZip.file('meta/mediaMeta.json')).not.toBeNull();
    expect(parsedZip.file('songs/s-purged.json')).toBeNull();
    expect(parsedZip.file('media/m-orphan.wav')).toBeNull();

    // Verify skipLargeAudio omits audio while retaining cover + pdf
    const builtNoAudio = await buildLocalBackupZip({ database: sourceDb, skipLargeAudio: true });
    expect(builtNoAudio.manifest.includesAudio).toBe(false);
    expect(builtNoAudio.mediaCount).toBe(2);
    const parsedNoAudio = await JSZip.loadAsync(await builtNoAudio.blob.arrayBuffer());
    expect(parsedNoAudio.file('media/m-audio.mp3')).toBeNull();
    expect(parsedNoAudio.file('media/m-pdf.pdf')).not.toBeNull();
    expect(parsedNoAudio.file('media/m-cover.jpg')).not.toBeNull();
  });

  it('performs non-destructive Merge Restore: skips identical records and creates "(Restored)" copies for differing same-ID Folders, Songs, AND Setlists', async () => {
    // Source backup has:
    // - f-same (identical), f-diff (differs)
    // - s-same (identical), s-diff (differs), s-new (missing in target)
    // - sl-same (identical), sl-diff (differs)
    await sourceDb.folders.bulkAdd([
      makeFolder({ id: 'f-same', name: 'Identical Folder' }),
      makeFolder({ id: 'f-diff', name: 'Band (Backup Version)' }),
    ]);
    await sourceDb.songs.bulkAdd([
      makeSong({ id: 's-same', title: 'Identical Song' }),
      makeSong({ id: 's-diff', folderId: 'f-diff', title: 'Riff (Backup Version)' }),
      makeSong({ id: 's-new', folderId: 'f-same', title: 'Brand New Song' }),
    ]);
    await sourceDb.setlists.bulkAdd([
      makeSetlist({ id: 'sl-same', name: 'Identical Set', items: [] }),
      makeSetlist({
        id: 'sl-diff',
        name: 'Friday Gig',
        items: [{ type: 'song', id: 'item-backup', songId: 's-diff' }],
      }),
    ]);

    // Target has local versions of same-ID records
    await targetDb.folders.bulkAdd([
      makeFolder({ id: 'f-same', name: 'Identical Folder', updatedAt: 9999 }),
      makeFolder({ id: 'f-diff', name: 'Band (Current Local)', updatedAt: 9999 }),
    ]);
    await targetDb.songs.bulkAdd([
      makeSong({ id: 's-same', title: 'Identical Song', updatedAt: 9999 }),
      makeSong({ id: 's-diff', folderId: 'f-diff', title: 'Riff (Current Local)', updatedAt: 9999 }),
    ]);
    await targetDb.setlists.bulkAdd([
      makeSetlist({ id: 'sl-same', name: 'Identical Set', items: [], updatedAt: 9999 }),
      makeSetlist({ id: 'sl-diff', name: 'Friday Gig (Current Local)', items: [], updatedAt: 9999 }),
    ]);

    const built = await buildLocalBackupZip({ database: sourceDb });
    const zipFile = new File(
      [await built.blob.arrayBuffer()],
      'backup.zip',
      { type: 'application/zip' },
    );

    const inspected = await inspectBackupZip(zipFile);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) throw new Error('Expected valid backup');

    const res = await restoreBackupZip(inspected.backup, { mode: 'merge', database: targetDb });
    expect(res.mode).toBe('merge');
    expect(res.skippedIdentical).toBe(3); // f-same, s-same, sl-same
    expect(res.createdCopies).toBe(3); // f-diff, s-diff, sl-diff

    // Existing local records untouched
    expect((await targetDb.folders.get('f-diff'))?.name).toBe('Band (Current Local)');
    expect((await targetDb.songs.get('s-diff'))?.title).toBe('Riff (Current Local)');
    expect((await targetDb.setlists.get('sl-diff'))?.name).toBe('Friday Gig (Current Local)');

    // Restored copies created with "(Restored)" suffix + missing song restored
    const folders = await targetDb.folders.toArray();
    const restoredFolder = folders.find((f) => f.name === 'Band (Backup Version) (Restored)');
    expect(restoredFolder).toBeDefined();
    expect(restoredFolder?.id).not.toBe('f-diff');

    const songs = await targetDb.songs.toArray();
    const restoredSong = songs.find((s) => s.title === 'Riff (Backup Version) (Restored)');
    expect(restoredSong).toBeDefined();
    expect(restoredSong?.folderId).toBe(restoredFolder?.id); // child reference remapped!
    expect(songs.find((s) => s.id === 's-new')).toBeDefined();

    const setlists = await targetDb.setlists.toArray();
    const restoredSetlist = setlists.find((sl) => sl.name === 'Friday Gig (Restored)');
    expect(restoredSetlist).toBeDefined();
    expect(restoredSetlist?.items[0]).toMatchObject({
      type: 'song',
      songId: restoredSong?.id,
    });
  });

  it('performs Replace Restore with cloudAction: disconnect (wipes, disconnects, broadcasts ACCOUNT_RESET) and overwrite-cloud (purgedAt on Songs/Folders, deletedAt ONLY on Setlists)', async () => {
    const postedMessages: unknown[] = [];
    const OriginalBroadcastChannel = globalThis.BroadcastChannel;
    class MockBroadcastChannel {
      readonly name: string;
      constructor(name: string) {
        this.name = name;
      }
      postMessage(msg: unknown) {
        if (this.name === SYNC_CHANNEL_NAME) postedMessages.push(msg);
      }
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

    try {
      await sourceDb.folders.add(makeFolder({ id: 'f-keep', name: 'Restored Band' }));
      await sourceDb.songs.add(makeSong({ id: 's-keep', folderId: 'f-keep', title: 'Restored Song' }));
      await sourceDb.setlists.add(makeSetlist({ id: 'sl-keep', name: 'Restored Set', items: [] }));

      const built = await buildLocalBackupZip({ database: sourceDb });
      const zipFile = new File(
        [await built.blob.arrayBuffer()],
        'backup.zip',
        { type: 'application/zip' },
      );

      // A. Replace + Disconnect
      await targetDb.folders.add(makeFolder({ id: 'f-old', name: 'Old Local Folder' }));
      await targetDb.songs.add(makeSong({ id: 's-old', title: 'Old Local Song' }));
      await targetDb.setlists.add(makeSetlist({ id: 'sl-old', name: 'Old Local Set' }));
      await setSyncKV('activeConnection', { provider: 'dropbox', accountId: 'acc-1' }, targetDb);
      await setSyncKV('syncRemoteIndex', { folders: { 'f-old': 1000 }, setlists: {}, songs: {} }, targetDb);

      let providerDisconnected = false;
      const mockProvider: SyncProvider = {
        id: 'dropbox',
        supportsManualDrops: true,
        async isAuthenticated() { return true; },
        async getAccountInfo(): Promise<SyncAccountInfo> { return { provider: 'dropbox', accountId: 'acc-1' }; },
        async startAuth(): Promise<ConnectLaunchResult> { return { status: 'cancelled' }; },
        async disconnect() { providerDisconnected = true; },
        async listFiles() { return []; },
        async readFile() { return { data: new ArrayBuffer(0), rev: '' }; },
        async writeFile() { throw new Error('unused'); },
        async deleteFile() {},
      };

      const inspected1 = await inspectBackupZip(zipFile);
      expect(inspected1.ok).toBe(true);
      if (!inspected1.ok) throw new Error('Expected valid backup');

      const disconnectRes = await restoreBackupZip(inspected1.backup, {
        mode: 'replace',
        cloudAction: 'disconnect',
        database: targetDb,
        provider: mockProvider,
        now: 80_000,
      });

      expect(providerDisconnected).toBe(true);
      expect(disconnectRes.shouldTriggerSync).toBe(false);
      expect(await getSyncKV('activeConnection', targetDb)).toBeUndefined();
      expect(await getSyncKV('syncRemoteIndex', targetDb)).toBeUndefined();
      expect((await targetDb.songs.toArray()).map((s) => s.id)).toEqual(['s-keep']);
      expect(postedMessages.some((m) => (m as { type?: string }).type === 'ACCOUNT_RESET')).toBe(true);

      // B. Replace + Overwrite Cloud
      postedMessages.length = 0;
      await targetDb.folders.add(makeFolder({ id: 'f-absent', name: 'Absent Folder' }));
      await targetDb.songs.add(makeSong({ id: 's-absent', title: 'Absent Song' }));
      await targetDb.setlists.add(makeSetlist({ id: 'sl-absent', name: 'Absent Set' }));
      await setSyncKV('activeConnection', { provider: 'dropbox', accountId: 'acc-1' }, targetDb);

      const inspected2 = await inspectBackupZip(zipFile);
      expect(inspected2.ok).toBe(true);
      if (!inspected2.ok) throw new Error('Expected valid backup');

      const overwriteRes = await restoreBackupZip(inspected2.backup, {
        mode: 'replace',
        cloudAction: 'overwrite-cloud',
        database: targetDb,
        now: 90_000,
      });

      expect(overwriteRes.shouldTriggerSync).toBe(true);
      expect(await getSyncKV('activeConnection', targetDb)).toBeDefined();

      // Absent Song & Folder -> purgedAt = 90_000, localDirty = 1
      const absentSong = await targetDb.songs.get('s-absent');
      expect(absentSong?.purgedAt).toBe(90_000);
      expect(absentSong?.localDirty).toBe(1);
      expect(absentSong?.blocks).toEqual([]);

      const absentFolder = await targetDb.folders.get('f-absent');
      expect(absentFolder?.purgedAt).toBe(90_000);
      expect(absentFolder?.localDirty).toBe(1);

      // Absent Setlist -> deletedAt = 90_000, localDirty = 1, and ZERO purgedAt!
      const absentSetlist = await targetDb.setlists.get('sl-absent');
      expect(absentSetlist?.deletedAt).toBe(90_000);
      expect(absentSetlist?.localDirty).toBe(1);
      expect(absentSetlist).not.toHaveProperty('purgedAt');

      // Restored items marked updatedAt = 90_000, localDirty = 1
      const restoredSong = await targetDb.songs.get('s-keep');
      expect(restoredSong?.updatedAt).toBe(90_000);
      expect(restoredSong?.localDirty).toBe(1);
      expect(postedMessages.some((m) => (m as { type?: string }).type === 'ACCOUNT_RESET')).toBe(true);
    } finally {
      vi.stubGlobal('BroadcastChannel', OriginalBroadcastChannel);
    }
  });

  it('detects a whipleash-share ZIP passed to inspectBackupZip for smart handoff', async () => {
    await sourceDb.songs.add(makeSong({ id: 's-share', title: 'Share Me' }));
    const shareBuilt = await buildShareBundleZip(
      { kind: 'song', songId: 's-share' },
      { skipAudio: false, database: sourceDb },
    );
    const shareFile = new File(
      [await shareBuilt.blob.arrayBuffer()],
      shareBuilt.fileName,
      { type: 'application/zip' },
    );

    const inspected = await inspectBackupZip(shareFile);
    expect(inspected.ok).toBe(false);
    if (!inspected.ok) {
      expect(inspected.reason).toBe('is-share-bundle');
    }
  });

  it('preserves Setlist.startTime and divider breakMinutes across full backup export and Merge/Replace restore', async () => {
    await sourceDb.setlists.add(
      makeSetlist({
        id: 'sl-timed',
        name: 'Festival Stage',
        startTime: '20:30',
        items: [
          { type: 'divider', id: 'div-1', label: 'Set 1' },
          { type: 'divider', id: 'div-2', label: 'Set 2', breakMinutes: 20 },
        ],
      }),
    );
    // Same ID in target with different startTime -> Merge Restore must treat as differing & create (Restored) copy
    await targetDb.setlists.add(
      makeSetlist({
        id: 'sl-timed',
        name: 'Festival Stage',
        startTime: '21:00',
        items: [
          { type: 'divider', id: 'div-1', label: 'Set 1' },
          { type: 'divider', id: 'div-2', label: 'Set 2', breakMinutes: 20 },
        ],
        updatedAt: 5000,
      }),
    );

    const built = await buildLocalBackupZip({ database: sourceDb });
    const zipFile = new File(
      [await built.blob.arrayBuffer()],
      'backup-timed.zip',
      { type: 'application/zip' },
    );
    const inspected = await inspectBackupZip(zipFile);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    const mergeRes = await restoreBackupZip(inspected.backup, {
      mode: 'merge',
      database: targetDb,
    });
    expect(mergeRes.createdCopies).toBe(1);

    const allSetlists = await targetDb.setlists.toArray();
    const restoredCopy = allSetlists.find((s) => s.name === 'Festival Stage (Restored)');
    expect(restoredCopy?.startTime).toBe('20:30');
    expect(restoredCopy?.items[1]).toMatchObject({
      type: 'divider',
      label: 'Set 2',
      breakMinutes: 20,
    });
  });

  it('round-trips SongBlock.instruments across full .zip backup and restore', async () => {
    await sourceDb.songs.add(
      makeSong({
        id: 's-inst-backup',
        title: 'Tagged Backup Song',
        blocks: [
          {
            id: 'b-keys',
            type: 'chords',
            title: 'Piano Chords',
            sections: [],
            instruments: ['keys', 'vocals'],
          },
          {
            id: 'b-untagged',
            type: 'notes',
            title: 'Band Notes',
            content: 'Ending fermata',
          },
        ],
      }),
    );

    const built = await buildLocalBackupZip({ database: sourceDb });
    const zipFile = new File(
      [await built.blob.arrayBuffer()],
      'backup-instruments.zip',
      { type: 'application/zip' },
    );
    const inspected = await inspectBackupZip(zipFile);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    await restoreBackupZip(inspected.backup, {
      mode: 'merge',
      database: targetDb,
    });

    const restored = await targetDb.songs.get('s-inst-backup');
    expect(restored?.blocks[0].instruments).toEqual(['vocals', 'keys']);
    expect('instruments' in (restored?.blocks[1] ?? {})).toBe(false);
  });
});
