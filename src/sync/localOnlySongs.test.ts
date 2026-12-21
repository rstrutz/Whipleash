import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import { BIN_MAX_ITEMS, emptyBin, enforceBinCap, purgeSongForever } from '../db/mutations/bin';
import type { MediaMeta, Setlist, Song } from '../db/schema';
import { getSyncKV, setSyncKV } from '../db/syncKV';
import { switchClearLocalData, switchKeepLocalData } from './accountSwitch';
import { buildLocalBackupZip, inspectBackupZip, restoreBackupZip } from './backupZip';
import {
  collectMediaIdsBySyncScope,
  getLocalOnlySongIdSet,
  normalizeLocalOnlySongIds,
  setSongLocalOnlyLocalState,
} from './localOnlySongs';
import { mergeSingleSong } from './mergeSongs';
import type {
  ConnectLaunchResult,
  RemoteFileMeta,
  SyncAccountInfo,
  SyncProvider,
  SyncProviderId,
} from './providers/types';
import { buildShareBundleZip } from './shareBundle';
import {
  countPendingDirtyRecords,
  removeSongFromCloudAndMarkLocalOnly,
  runSync,
} from './syncRunner';
import {
  parseJsonArrayBuffer,
  serializeSongEnvelope,
  validateSetlistsEnvelope,
  validateSongEnvelope,
} from './validators';

interface MockCloudEntry {
  data: ArrayBuffer;
  meta: RemoteFileMeta;
}

class InMemorySyncProvider implements SyncProvider {
  readonly id: SyncProviderId;
  readonly supportsManualDrops: boolean;

  files = new Map<string, MockCloudEntry>();
  readCalls: string[] = [];
  writeCalls: string[] = [];
  deleteCalls: string[] = [];
  authenticated = true;

  private revSeq = 1;

  constructor(id: SyncProviderId = 'dropbox') {
    this.id = id;
    this.supportsManualDrops = id === 'dropbox';
  }

  seedJson(path: string, payload: unknown, rev?: string): RemoteFileMeta {
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    const buf = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
    return this.seedBinary(path, buf, rev);
  }

  seedBinary(path: string, data: ArrayBuffer, rev?: string): RemoteFileMeta {
    const clean = path.replace(/^\/+/, '');
    const name = clean.slice(clean.indexOf('/') + 1);
    const meta: RemoteFileMeta = {
      path: clean,
      name,
      size: data.byteLength,
      modifiedTime: '2026-12-01T12:00:00.000Z',
      rev: rev ?? `rev-${this.revSeq++}`,
    };
    this.files.set(clean, { data, meta });
    return meta;
  }

  async isAuthenticated(): Promise<boolean> {
    return this.authenticated;
  }

  async getAccountInfo(): Promise<SyncAccountInfo> {
    return {
      provider: this.id,
      accountId: `acc-${this.id}`,
      email: `musician@${this.id}.test`,
      displayName: 'Test Musician',
    };
  }

  async startAuth(): Promise<ConnectLaunchResult> {
    return { status: 'connected', account: await this.getAccountInfo() };
  }

  async disconnect(): Promise<void> {
    this.authenticated = false;
  }

  async listFiles(dir: 'meta' | 'songs' | 'media'): Promise<RemoteFileMeta[]> {
    const prefix = `${dir}/`;
    const out: RemoteFileMeta[] = [];
    for (const [p, entry] of this.files.entries()) {
      if (p.startsWith(prefix)) {
        out.push({ ...entry.meta });
      }
    }
    return out;
  }

  async readFile(path: string): Promise<{ data: ArrayBuffer; rev: string }> {
    this.readCalls.push(path);
    const entry = this.files.get(path);
    if (!entry) {
      throw new Error(`404 Not Found: ${path}`);
    }
    return { data: entry.data.slice(0), rev: entry.meta.rev };
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
  ): Promise<RemoteFileMeta> {
    this.writeCalls.push(path);
    const buf =
      typeof data === 'string'
        ? (() => {
            const bytes = new TextEncoder().encode(data);
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          })()
        : data.slice(0);
    return this.seedBinary(path, buf);
  }

  async deleteFile(path: string): Promise<void> {
    this.deleteCalls.push(path);
    if (!this.files.has(path)) {
      throw new Error(`404 Not Found: ${path}`);
    }
    this.files.delete(path);
  }
}

function makeSong(overrides: Partial<Song> & { id: string; title: string }): Song {
  return {
    folderId: null,
    metadata: {},
    blocks: [],
    tags: [],
    localDirty: 1,
    updatedAt: 1_700_000_000_000,
    deletedAt: null,
    ...overrides,
  };
}

function makeMedia(mediaId: string, name: string, syncStatus: MediaMeta['syncStatus'] = 'local-only') {
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const data = bytes.buffer.slice(0);
  const meta: MediaMeta = {
    mediaId,
    name,
    mimeType: name.endsWith('.jpg') ? 'image/jpeg' : 'audio/mpeg',
    size: data.byteLength,
    syncStatus,
  };
  return { mediaId, meta, data };
}

describe('Per-Song Cloud Sync Exclusion (Phase 2.3-2)', () => {
  let testDb: WhipleashDB;

  beforeEach(async () => {
    testDb = new WhipleashDB(`whipleash-local-only-${crypto.randomUUID()}`);
    await testDb.open();
  });

  afterEach(async () => {
    testDb.close();
    await testDb.delete();
  });

  it('defensively normalizes malformed or duplicate syncKV localOnlySongIds values', () => {
    expect(normalizeLocalOnlySongIds(undefined)).toEqual([]);
    expect(normalizeLocalOnlySongIds('not-an-array')).toEqual([]);
    expect(normalizeLocalOnlySongIds([null, 42, '', '  ', 'song-b', 'song-a', 'song-b'])).toEqual([
      'song-a',
      'song-b',
    ]);
  });

  it('skips local-only songs & exclusive media on push and excludes them from pendingDirtyCount while syncing shared media', async () => {
    const provider = new InMemorySyncProvider('dropbox');

    const exclusiveAudio = makeMedia('med-local-audio', 'sketch-take.mp3');
    const exclusiveCover = makeMedia('med-local-cover', 'sketch-cover.jpg');
    const sharedAudio = makeMedia('med-shared-audio', 'backing.mp3');

    const localOnlySong = makeSong({
      id: 'song-local-sketch',
      title: 'Private Sketch',
      coverMediaId: exclusiveCover.mediaId,
      blocks: [
        {
          id: 'blk-1',
          type: 'audio',
          title: 'Sketch Take',
          mediaId: exclusiveAudio.mediaId,
          fileName: exclusiveAudio.meta.name,
          mimeType: exclusiveAudio.meta.mimeType,
        },
        {
          id: 'blk-2',
          type: 'audio',
          title: 'Shared Backing',
          mediaId: sharedAudio.mediaId,
          fileName: sharedAudio.meta.name,
          mimeType: sharedAudio.meta.mimeType,
        },
      ],
    });

    const syncedSong = makeSong({
      id: 'song-band-ready',
      title: 'Band Opener',
      blocks: [
        {
          id: 'blk-3',
          type: 'audio',
          title: 'Shared Backing',
          mediaId: sharedAudio.mediaId,
          fileName: sharedAudio.meta.name,
          mimeType: sharedAudio.meta.mimeType,
        },
      ],
    });

    await testDb.songs.bulkPut([localOnlySong, syncedSong]);
    await testDb.mediaMeta.bulkPut([exclusiveAudio.meta, exclusiveCover.meta, sharedAudio.meta]);
    await testDb.mediaBlobs.bulkPut([
      { mediaId: exclusiveAudio.meta.mediaId, data: exclusiveAudio.data },
      { mediaId: exclusiveCover.meta.mediaId, data: exclusiveCover.data },
      { mediaId: sharedAudio.meta.mediaId, data: sharedAudio.data },
    ]);

    await setSongLocalOnlyLocalState(localOnlySong.id, true, testDb);

    // Scope split keeps sharedAudio synced and isolates exclusiveAudio + exclusiveCover
    const scope = collectMediaIdsBySyncScope(
      [localOnlySong, syncedSong],
      new Set([localOnlySong.id]),
    );
    expect(scope.syncedMediaIds.has(sharedAudio.meta.mediaId)).toBe(true);
    expect(scope.localOnlyExclusiveMediaIds.has(sharedAudio.meta.mediaId)).toBe(false);
    expect(scope.localOnlyExclusiveMediaIds.has(exclusiveAudio.meta.mediaId)).toBe(true);
    expect(scope.localOnlyExclusiveMediaIds.has(exclusiveCover.meta.mediaId)).toBe(true);

    // Pending dirty count counts ONLY syncedSong + sharedAudio (2), NOT localOnlySong or its 2 exclusive files
    expect(await countPendingDirtyRecords(testDb)).toBe(2);

    const res = await runSync({ database: testDb, provider, isOnline: () => true });
    expect(res.status).toBe('synced');

    // Cloud has syncedSong + sharedAudio ONLY; zero uploads for localOnlySong or its exclusive media
    expect(provider.files.has('songs/song-band-ready.json')).toBe(true);
    expect(provider.files.has('media/med-shared-audio.mp3')).toBe(true);
    expect(provider.files.has('songs/song-local-sketch.json')).toBe(false);
    expect(provider.files.has('media/med-local-audio.mp3')).toBe(false);
    expect(provider.files.has('media/med-local-cover.jpg')).toBe(false);

    // Local-only song media stays intact locally and pending dirty count drops to 0
    expect((await testDb.mediaMeta.get(exclusiveAudio.meta.mediaId))?.syncStatus).toBe('local-only');
    expect((await testDb.mediaMeta.get(sharedAudio.meta.mediaId))?.syncStatus).toBe('synced');
    expect(await countPendingDirtyRecords(testDb)).toBe(0);
  });

  it('prevents Auto-Pull overwrite and remote purgedAt resurrection for local-only songs', async () => {
    const provider = new InMemorySyncProvider('google-drive');

    const localSong = makeSong({
      id: 'song-protected',
      title: 'My Local Draft',
      localDirty: 0,
      updatedAt: 1_700_000_000_000,
    });
    await testDb.songs.put(localSong);
    await setSongLocalOnlyLocalState(localSong.id, true, testDb);

    // Remote has a newer edit AND another test tests a remote purgedAt tombstone
    provider.seedJson(
      'songs/song-protected.json',
      serializeSongEnvelope({
        id: localSong.id,
        folderId: null,
        title: 'Remote Overwrite Attempt',
        metadata: {},
        blocks: [],
        tags: [],
        updatedAt: 1_800_000_000_000,
        deletedAt: 1_800_000_000_000,
        purgedAt: 1_800_000_000_000,
      }),
    );

    // Pure mergeSingleSong also honors isLocalOnly directly
    const directDecision = mergeSingleSong(
      localSong,
      {
        id: localSong.id,
        folderId: null,
        title: 'Remote Overwrite Attempt',
        metadata: {},
        blocks: [],
        tags: [],
        updatedAt: 1_800_000_000_000,
        deletedAt: null,
      },
      null,
      { isLocalOnly: true },
    );
    expect(directDecision.localToPut).toEqual([]);
    expect(directDecision.uploadOriginal).toBeUndefined();

    // Full runSync skips reading or writing songs/song-protected.json
    const res = await runSync({ database: testDb, provider, isOnline: () => true });
    expect(res.status).toBe('synced');
    expect(provider.readCalls).not.toContain('songs/song-protected.json');
    expect(provider.writeCalls).not.toContain('songs/song-protected.json');

    const after = await testDb.songs.get(localSong.id);
    expect(after?.title).toBe('My Local Draft');
    expect(after?.purgedAt).toBeUndefined();
  });

  it('atomically detaches Option 2 onto a fresh UUID, re-points local Setlists, pushes purgedAt tombstone across all 5 adapters, prevents Device B resurrection, and re-enables sync cleanly', async () => {
    const adapterIds: SyncProviderId[] = ['dropbox', 'google-drive', 'onedrive', 'webdav', 's3'];

    for (const adapterId of adapterIds) {
      const dbDeviceA = new WhipleashDB(`whipleash-adapterA-${adapterId}-${crypto.randomUUID()}`);
      const dbDeviceB = new WhipleashDB(`whipleash-adapterB-${adapterId}-${crypto.randomUUID()}`);
      await Promise.all([dbDeviceA.open(), dbDeviceB.open()]);

      try {
        const provider = new InMemorySyncProvider(adapterId);
        const exclusiveMedia = makeMedia('med-excl', 'heavy-demo.mp3');
        const sharedMedia = makeMedia('med-shared', 'shared-click.mp3');

        const songA = makeSong({
          id: 'song-toggle',
          title: 'Toggle Test',
          updatedAt: 1_700_000_000_000,
          blocks: [
            {
              id: 'b1',
              type: 'audio',
              title: 'Heavy Demo',
              mediaId: exclusiveMedia.mediaId,
              fileName: exclusiveMedia.meta.name,
              mimeType: exclusiveMedia.meta.mimeType,
            },
            {
              id: 'b2',
              type: 'audio',
              title: 'Shared Click',
              mediaId: sharedMedia.mediaId,
              fileName: sharedMedia.meta.name,
              mimeType: sharedMedia.meta.mimeType,
            },
          ],
        });
        const songB = makeSong({
          id: 'song-other',
          title: 'Other Synced Song',
          updatedAt: 1_700_000_000_000,
          blocks: [
            {
              id: 'b3',
              type: 'audio',
              title: 'Shared Click',
              mediaId: sharedMedia.mediaId,
              fileName: sharedMedia.meta.name,
              mimeType: sharedMedia.meta.mimeType,
            },
          ],
        });
        const setlist: Setlist = {
          id: 'set-gig-1',
          name: 'Club Set',
          items: [
            { type: 'song', id: 'item-a', songId: songA.id },
            { type: 'song', id: 'item-b', songId: songB.id },
          ],
          localDirty: 1,
          updatedAt: 1_700_000_000_000,
          deletedAt: null,
        };

        await dbDeviceA.songs.bulkPut([songA, songB]);
        await dbDeviceA.setlists.put(setlist);
        await dbDeviceA.mediaMeta.bulkPut([exclusiveMedia.meta, sharedMedia.meta]);
        await dbDeviceA.mediaBlobs.bulkPut([
          { mediaId: exclusiveMedia.meta.mediaId, data: exclusiveMedia.data },
          { mediaId: sharedMedia.meta.mediaId, data: sharedMedia.data },
        ]);

        // Initial sync from Device A pushes both songs, setlist, & both media files
        const initialA = await runSync({
          database: dbDeviceA,
          provider,
          isOnline: () => true,
          now: () => 1_700_000_001_000,
        });
        expect(initialA.status).toBe('synced');
        expect(provider.files.has('songs/song-toggle.json')).toBe(true);
        expect(provider.files.has('media/med-excl.mp3')).toBe(true);
        expect(provider.files.has('media/med-shared.mp3')).toBe(true);

        // Device B pulls the synced library so it holds song-toggle locally
        const initialB = await runSync({
          database: dbDeviceB,
          provider,
          isOnline: () => true,
          now: () => 1_700_000_002_000,
        });
        expect(initialB.status).toBe('synced');
        expect((await dbDeviceB.songs.get(songA.id))?.title).toBe('Toggle Test');

        // User chooses Option 2 ("Remove from cloud, keep here only") on Device A
        const detachedId = `song-detached-${adapterId}`;
        const removed = await removeSongFromCloudAndMarkLocalOnly(songA.id, {
          database: dbDeviceA,
          provider,
          isOnline: () => true,
          now: () => 1_700_000_010_000,
          createId: () => detachedId,
        });
        expect(removed.status).toBe('removed');
        expect(removed.newSongId).toBe(detachedId);
        expect(removed.deletedRemoteMediaCount).toBe(1);
        expect(removed.repointedSetlistCount).toBe(1);

        // Remote songs/song-toggle.json is now a standard purgedAt tombstone; exclusive remote media deleted; shared untouched
        const remoteOldRaw = provider.files.get('songs/song-toggle.json');
        expect(remoteOldRaw).toBeDefined();
        const remoteOldEnv = validateSongEnvelope(
          parseJsonArrayBuffer(remoteOldRaw!.data, 'songs/song-toggle.json'),
          'songs/song-toggle.json',
        );
        expect(remoteOldEnv.song.purgedAt).toBe(1_700_000_010_000);
        expect(remoteOldEnv.song.blocks).toEqual([]);
        expect(provider.files.has('media/med-excl.mp3')).toBe(false);
        expect(provider.files.has('media/med-shared.mp3')).toBe(true);

        // Device A holds fresh-UUID local-only clone + intact local media + re-pointed Setlist + purged stub on old ID
        const clonedLocal = await dbDeviceA.songs.get(detachedId);
        expect(clonedLocal?.title).toBe('Toggle Test');
        expect(clonedLocal?.blocks).toHaveLength(2);
        expect(clonedLocal?.purgedAt).toBeUndefined();
        expect((await dbDeviceA.songs.get(songA.id))?.purgedAt).toBe(1_700_000_010_000);
        expect(await dbDeviceA.mediaBlobs.get(exclusiveMedia.meta.mediaId)).toBeDefined();
        expect((await getLocalOnlySongIdSet(dbDeviceA)).has(detachedId)).toBe(true);
        expect((await getLocalOnlySongIdSet(dbDeviceA)).has(songA.id)).toBe(false);
        expect((await getSyncKV('syncRemoteIndex', dbDeviceA))?.songs?.[songA.id]?.updatedAt).toBe(
          1_700_000_010_000,
        );

        const repointedSetlist = await dbDeviceA.setlists.get(setlist.id);
        const firstItem = repointedSetlist?.items[0];
        expect(firstItem?.type).toBe('song');
        if (firstItem?.type === 'song') {
          expect(firstItem.songId).toBe(detachedId);
          expect(firstItem.titleSnapshot).toBe('Toggle Test');
        }

        // Device B syncs: purgedAt tombstone propagates cleanly (ZERO resurrection!)
        const syncBAfter = await runSync({
          database: dbDeviceB,
          provider,
          isOnline: () => true,
          now: () => 1_700_000_020_000,
        });
        expect(syncBAfter.status).toBe('synced');
        expect((await dbDeviceB.songs.get(songA.id))?.purgedAt).toBe(1_700_000_010_000);
        expect(await dbDeviceB.songs.get(detachedId)).toBeUndefined();

        // Device A syncs again: detached local-only clone stays untouched and never uploads
        const syncAAfter = await runSync({
          database: dbDeviceA,
          provider,
          isOnline: () => true,
          now: () => 1_700_000_025_000,
        });
        expect(syncAAfter.status).toBe('synced');
        expect(provider.files.has(`songs/${detachedId}.json`)).toBe(false);
        expect((await dbDeviceA.songs.get(detachedId))?.title).toBe('Toggle Test');

        // User toggles Sync to cloud back ON for the detached clone -> uploads cleanly
        await setSongLocalOnlyLocalState(detachedId, false, dbDeviceA, 1_700_000_030_000);
        expect((await getLocalOnlySongIdSet(dbDeviceA)).has(detachedId)).toBe(false);
        expect((await dbDeviceA.songs.get(detachedId))?.localDirty).toBe(1);
        expect((await dbDeviceA.mediaMeta.get(exclusiveMedia.meta.mediaId))?.syncStatus).toBe(
          'local-only',
        );

        const resynced = await runSync({
          database: dbDeviceA,
          provider,
          isOnline: () => true,
          now: () => 1_700_000_035_000,
        });
        expect(resynced.status).toBe('synced');
        expect(provider.files.has(`songs/${detachedId}.json`)).toBe(true);
        expect(provider.files.has('media/med-excl.mp3')).toBe(true);
      } finally {
        dbDeviceA.close();
        dbDeviceB.close();
        await Promise.all([dbDeviceA.delete(), dbDeviceB.delete()]);
      }
    }
  });

  it('prunes localOnlySongIds on purgeSongForever, enforceBinCap, emptyBin, ACCOUNT_RESET, and Replace Restore while preserving on switchKeepLocalData', async () => {
    // 1. purgeSongForever
    const s1 = makeSong({ id: 'song-purge-1', title: 'Purge Me', deletedAt: 1000 });
    await testDb.songs.put(s1);
    await setSongLocalOnlyLocalState(s1.id, true, testDb);
    await purgeSongForever(s1.id, testDb, 2000);
    expect((await getLocalOnlySongIdSet(testDb)).has(s1.id)).toBe(false);

    // 2. emptyBin
    const s2 = makeSong({ id: 'song-bin-2', title: 'Bin Me', deletedAt: 1000 });
    await testDb.songs.put(s2);
    await setSongLocalOnlyLocalState(s2.id, true, testDb);
    await emptyBin(testDb, 2000);
    expect((await getLocalOnlySongIdSet(testDb)).has(s2.id)).toBe(false);

    // 3. enforceBinCap (31 binned songs -> oldest is purged & pruned)
    const binnedSongs: Song[] = [];
    for (let i = 0; i <= BIN_MAX_ITEMS; i += 1) {
      binnedSongs.push(
        makeSong({
          id: `song-cap-${String(i).padStart(2, '0')}`,
          title: `Cap ${i}`,
          deletedAt: 1000 + i,
        }),
      );
    }
    await testDb.songs.bulkPut(binnedSongs);
    await setSongLocalOnlyLocalState('song-cap-00', true, testDb);
    await enforceBinCap(testDb, 5000);
    expect((await getLocalOnlySongIdSet(testDb)).has('song-cap-00')).toBe(false);

    // 4. switchKeepLocalData PRESERVES localOnlySongIds
    const sKeep = makeSong({ id: 'song-keep-local', title: 'Keep Local' });
    await testDb.songs.put(sKeep);
    await setSongLocalOnlyLocalState(sKeep.id, true, testDb);
    const mockProvider = new InMemorySyncProvider('dropbox');
    await switchKeepLocalData({ database: testDb, provider: mockProvider });
    expect((await getLocalOnlySongIdSet(testDb)).has(sKeep.id)).toBe(true);

    // 5. Replace Restore clears stale localOnlySongIds
    const backup = await buildLocalBackupZip({ database: testDb });
    const inspected = await inspectBackupZip(
      new File([backup.blob], backup.fileName, { type: 'application/zip' }),
    );
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      await restoreBackupZip(inspected.backup, {
        mode: 'replace',
        cloudAction: 'disconnect',
        database: testDb,
        provider: mockProvider,
      });
    }
    expect((await getLocalOnlySongIdSet(testDb)).size).toBe(0);

    // 6. switchClearLocalData (ACCOUNT_RESET) clears localOnlySongIds
    await setSongLocalOnlyLocalState(sKeep.id, true, testDb);
    expect((await getLocalOnlySongIdSet(testDb)).has(sKeep.id)).toBe(true);
    await switchClearLocalData({ database: testDb, provider: mockProvider });
    expect((await getLocalOnlySongIdSet(testDb)).size).toBe(0);
  });

  it('populates Setlist titleSnapshot for local-only songs on sync and keeps .whipleash.zip & Full .zip exports 100% intact', async () => {
    const provider = new InMemorySyncProvider('dropbox');
    const localSong = makeSong({
      id: 'song-local-gig',
      title: 'Secret Encore Jam',
      blocks: [{ id: 'blk-l', type: 'lyrics', title: 'Lyrics', content: 'Jam on E minor' }],
    });
    const setlist: Setlist = {
      id: 'set-1',
      name: 'Friday Show',
      items: [
        {
          type: 'song',
          id: 'item-1',
          songId: localSong.id,
          // Deliberately omit titleSnapshot to verify sync enrichment populates it
        },
      ],
      localDirty: 1,
      updatedAt: 1_700_000_000_000,
      deletedAt: null,
    };

    await testDb.songs.put(localSong);
    await testDb.setlists.put(setlist);
    await setSongLocalOnlyLocalState(localSong.id, true, testDb);
    await setSyncKV('hasUserEdited', true, testDb);

    // Sync uploads Setlist with titleSnapshot populated while skipping songs/song-local-gig.json
    const res = await runSync({ database: testDb, provider, isOnline: () => true });
    expect(res.status).toBe('synced');
    expect(provider.files.has('songs/song-local-gig.json')).toBe(false);

    const remoteSetlistsRaw = provider.files.get('meta/setlists.json');
    expect(remoteSetlistsRaw).toBeDefined();
    const env = validateSetlistsEnvelope(
      parseJsonArrayBuffer(remoteSetlistsRaw!.data, 'meta/setlists.json'),
      'meta/setlists.json',
    );
    const uploadedItem = env.setlists[0]?.items[0];
    expect(uploadedItem?.type).toBe('song');
    if (uploadedItem?.type === 'song') {
      expect(uploadedItem.titleSnapshot).toBe('Secret Encore Jam');
    }

    // Both .whipleash.zip share bundle and Full .zip Backup include the local-only song intact
    const share = await buildShareBundleZip(
      { kind: 'song', songId: localSong.id },
      { skipAudio: false, database: testDb },
    );
    expect(share.manifest.counts.songs).toBe(1);
    expect(share.blob.size).toBeGreaterThan(0);

    const fullBackup = await buildLocalBackupZip({ database: testDb });
    expect(fullBackup.songCount).toBe(1);
    expect(fullBackup.setlistCount).toBe(1);
  });
});
