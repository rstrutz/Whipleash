import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../db';
import {
  blockWalKey,
  hasPendingWalFlushes,
  stagePendingFlush,
} from '../db/mutations/wal';
import type { Folder, Setlist, Song } from '../db/schema';
import { getSyncKV, setSyncKV } from '../db/syncKV';
import { switchClearLocalData, switchKeepLocalData } from './accountSwitch';
import {
  createTimeoutSignal,
  SyncConflictError,
  SyncTimeoutError,
} from './errors';
import { mergeFolders } from './mergeFolders';
import { mergeSetlists } from './mergeSetlists';
import { mergeSingleSong } from './mergeSongs';
import {
  formatOAuthCallbackError,
  parseDropboxQueryCallback,
  parseGoogleHashCallback,
} from './oauthCallback';
import type {
  ConnectLaunchResult,
  RemoteFileMeta,
  SyncAccountInfo,
  SyncProvider,
  SyncProviderId,
} from './providers/types';
import { LARGE_MEDIA_THRESHOLD_BYTES } from './syncMedia';
import { runSync, SYNC_CHANNEL_NAME } from './syncRunner';
import {
  serializeFoldersEnvelope,
  serializeSetlistsEnvelope,
  serializeSongEnvelope,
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
  disconnected = false;
  authenticated = true;

  private revSeq = 1;
  private onBeforeWrite?: (
    path: string,
    opts?: { contentType: string; expectedRev?: string },
  ) => void;
  private onBeforeRead?: (path: string) => void;

  constructor(
    id: SyncProviderId = 'dropbox',
    hooks?: {
      onBeforeWrite?: (
        path: string,
        opts?: { contentType: string; expectedRev?: string },
      ) => void;
      onBeforeRead?: (path: string) => void;
    },
  ) {
    this.id = id;
    this.supportsManualDrops = id === 'dropbox';
    this.onBeforeWrite = hooks?.onBeforeWrite;
    this.onBeforeRead = hooks?.onBeforeRead;
  }

  seedJson(path: string, payload: unknown, opts?: { rev?: string; modifiedTime?: string }): RemoteFileMeta {
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    const buffer = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
    return this.seedBinary(path, buffer, opts);
  }

  seedBinary(
    path: string,
    data: ArrayBuffer,
    opts?: { rev?: string; modifiedTime?: string; reportedSize?: number },
  ): RemoteFileMeta {
    const clean = path.replace(/^\/+/, '');
    const name = clean.slice(clean.indexOf('/') + 1);
    const meta: RemoteFileMeta = {
      path: clean,
      name,
      size: opts?.reportedSize ?? data.byteLength,
      modifiedTime: opts?.modifiedTime ?? '2026-12-01T12:00:00.000Z',
      rev: opts?.rev ?? `rev-${this.revSeq++}`,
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
    this.disconnected = true;
    this.authenticated = false;
  }

  async listFiles(dir: 'meta' | 'songs' | 'media'): Promise<RemoteFileMeta[]> {
    const prefix = `${dir}/`;
    const result: RemoteFileMeta[] = [];
    for (const [path, entry] of this.files.entries()) {
      if (path.startsWith(prefix)) {
        result.push({ ...entry.meta });
      }
    }
    return result;
  }

  async readFile(path: string): Promise<{ data: ArrayBuffer; rev: string }> {
    this.readCalls.push(path);
    this.onBeforeRead?.(path);
    const entry = this.files.get(path);
    if (!entry) {
      throw new Error(`Mock 404: ${path}`);
    }
    return {
      data: entry.data.slice(0),
      rev: entry.meta.rev,
    };
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta> {
    this.writeCalls.push(path);
    this.onBeforeWrite?.(path, opts);

    const existing = this.files.get(path);
    if (opts?.expectedRev && existing && existing.meta.rev !== opts.expectedRev) {
      throw new SyncConflictError(`Conflict on ${path}`, {
        path,
        expectedRev: opts.expectedRev,
        actualRev: existing.meta.rev,
      });
    }

    const buffer =
      typeof data === 'string'
        ? (() => {
            const enc = new TextEncoder().encode(data);
            return enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength);
          })()
        : data.slice(0);

    return this.seedBinary(path, buffer, {
      modifiedTime: new Date().toISOString(),
    });
  }

  async deleteFile(path: string): Promise<void> {
    this.deleteCalls.push(path);
    this.files.delete(path);
  }
}

function makeSong(overrides: Partial<Song> & { id: string }): Song {
  return {
    folderId: null,
    title: 'Untitled',
    metadata: { bpm: 120 },
    blocks: [{ id: 'b1', type: 'lyrics', title: 'Verse', content: 'Line 1' }],
    tags: ['rock'],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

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

function makeSetlist(overrides: Partial<Setlist> & { id: string }): Setlist {
  return {
    name: 'Gig Set',
    items: [{ type: 'song', id: 'item-1', songId: 'song-1', titleSnapshot: 'Opener' }],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

describe('V2 Phase 2 Merge, Incremental Sync, Tombstones & Account Switcher', () => {
  let testDb: WhipleashDB;

  beforeEach(async () => {
    testDb = new WhipleashDB(`whipleash-sync-test-${crypto.randomUUID()}`);
    await testDb.open();
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('creates 3-way Conflict Copies for concurrent Song and Setlist edits', () => {
    // 1. Song 3-way conflict
    const localSong = makeSong({
      id: 's1',
      title: 'Riff Idea (Local Edit)',
      localDirty: 1,
      updatedAt: 3000,
    });
    const remoteSong = {
      id: 's1',
      folderId: null,
      title: 'Riff Idea (Remote Edit)',
      metadata: { bpm: 130 },
      blocks: [],
      tags: ['remote'],
      updatedAt: 2500,
      deletedAt: null,
    };

    const songDecision = mergeSingleSong(localSong, remoteSong, 1000, {
      now: 4000,
      createId: () => 'song-conflict-1',
    });

    expect(songDecision.conflict).toEqual({
      kind: 'song',
      originalId: 's1',
      conflictId: 'song-conflict-1',
      originalTitle: 'Riff Idea (Local Edit)',
      conflictTitle: 'Riff Idea (Local Edit) (Conflict Copy)',
    });
    expect(songDecision.uploadConflictCopy?.id).toBe('song-conflict-1');
    expect(songDecision.uploadConflictCopy?.title).toBe('Riff Idea (Local Edit) (Conflict Copy)');
    expect(songDecision.localToPut.find((s) => s.id === 's1')?.title).toBe('Riff Idea (Remote Edit)');

    // 2. Setlist 3-way conflict
    const localSetlist = makeSetlist({
      id: 'sl1',
      name: 'Friday Set',
      startTime: '21:15',
      items: [
        { type: 'divider', id: 'div-a', label: 'Set 2', breakMinutes: 15 },
      ],
      localDirty: 1,
      updatedAt: 3000,
    });
    const remoteSetlist = {
      id: 'sl1',
      name: 'Friday Set (Updated on Tablet)',
      items: [],
      updatedAt: 2500,
      deletedAt: null,
    };

    let seq = 1;
    const setlistRes = mergeSetlists(
      [localSetlist],
      [remoteSetlist],
      { sl1: 1000 },
      true,
      { now: 4000, createId: () => `sl-gen-${seq++}` },
    );

    expect(setlistRes.needsUpload).toBe(true);
    expect(setlistRes.conflicts).toHaveLength(1);
    expect(setlistRes.conflicts[0]).toMatchObject({
      kind: 'setlist',
      originalId: 'sl1',
      conflictId: 'sl-gen-1',
      conflictTitle: 'Friday Set (Conflict Copy)',
    });
    const copy = setlistRes.mergedLocal.find((s) => s.id === 'sl-gen-1');
    expect(copy?.items[0].id).toBe('sl-gen-2'); // Fresh item UUID
    expect(copy?.startTime).toBe('21:15');
    expect(copy?.items[0]).toMatchObject({ type: 'divider', label: 'Set 2', breakMinutes: 15 });
  });

  it('enforces purgedAt tombstone non-resurrection vs. post-delete local edit Conflict Copy protection', () => {
    // A. Song purged remotely & local NOT edited after deletedAt -> purged stub wins (zero resurrection)
    const staleLocal = makeSong({
      id: 's-purged',
      title: 'Old Song With Huge Payload',
      coverMediaId: 'cover-old',
      previousFolderId: 'f-prev',
      tags: ['heavy', 'riff'],
      localDirty: 1,
      updatedAt: 1500,
      deletedAt: null,
    });
    const remotePurged = {
      id: 's-purged',
      folderId: null,
      title: '',
      metadata: {},
      blocks: [],
      tags: [],
      updatedAt: 3000,
      deletedAt: 2000,
      purgedAt: 3000,
    };

    const nonResurrect = mergeSingleSong(staleLocal, remotePurged, 1000, { now: 4000 });
    expect(nonResurrect.conflict).toBeUndefined();
    expect(nonResurrect.uploadConflictCopy).toBeUndefined();
    expect(nonResurrect.localToPut).toHaveLength(1);
    expect(nonResurrect.localToPut[0]).toEqual({
      id: 's-purged',
      folderId: null,
      title: '',
      metadata: {},
      blocks: [],
      tags: [],
      updatedAt: 3000,
      deletedAt: 2000,
      purgedAt: 3000,
      localDirty: 0,
    });
    expect(nonResurrect.localToPut[0].coverMediaId).toBeUndefined();

    // B. Song purged remotely, BUT local was edited strictly AFTER remote.deletedAt -> Conflict Copy saved!
    const editedAfterDelete = makeSong({
      id: 's-purged',
      title: 'Rescued Riff',
      localDirty: 1,
      updatedAt: 2500, // > remote.deletedAt (2000)
      deletedAt: null,
    });

    const rescued = mergeSingleSong(editedAfterDelete, remotePurged, 1000, {
      now: 4000,
      createId: () => 'rescued-copy-id',
    });
    expect(rescued.conflict).toEqual({
      kind: 'song',
      originalId: 's-purged',
      conflictId: 'rescued-copy-id',
      originalTitle: 'Rescued Riff',
      conflictTitle: 'Rescued Riff (Conflict Copy)',
    });
    expect(rescued.localToPut.find((s) => s.id === 's-purged')?.purgedAt).toBe(3000);
    expect(rescued.uploadConflictCopy?.title).toBe('Rescued Riff (Conflict Copy)');

    // C. Folder purged remotely: non-resurrection vs. post-delete edit Conflict Copy
    const folderRes = mergeFolders(
      [
        makeFolder({ id: 'f-stale', name: 'Stale', updatedAt: 1500, deletedAt: null }),
        makeFolder({ id: 'f-edited', name: 'Edited After Delete', updatedAt: 2500, deletedAt: null }),
      ],
      [
        { id: 'f-stale', name: '', sortOrder: 0, icon: 'folder', updatedAt: 3000, deletedAt: 2000, purgedAt: 3000 },
        { id: 'f-edited', name: '', sortOrder: 0, icon: 'folder', updatedAt: 3000, deletedAt: 2000, purgedAt: 3000 },
      ],
      true,
      { now: 4000, createId: () => 'f-conflict-id' },
    );

    expect(folderRes.mergedLocal.find((f) => f.id === 'f-stale')?.purgedAt).toBe(3000);
    expect(folderRes.mergedLocal.find((f) => f.id === 'f-edited')?.purgedAt).toBe(3000);
    expect(folderRes.mergedLocal.find((f) => f.id === 'f-conflict-id')?.name).toBe(
      'Edited After Delete (Conflict Copy)',
    );
  });

  it.each<SyncProviderId>(['dropbox', 'google-drive'])(
    'replaces untouched isSample seed + sample-* media when connecting to a non-empty %s cloud (Audit A7)',
    async (providerId) => {
      // Seed local untouched sample records + sample-* media
      await testDb.folders.add(
        makeFolder({ id: 'sample-f1', name: 'Sample Band', isSample: true, localDirty: 0 }),
      );
      await testDb.songs.add(
        makeSong({
          id: 'sample-s1',
          folderId: 'sample-f1',
          title: 'Midnight Static',
          isSample: true,
          localDirty: 0,
        }),
      );
      await testDb.mediaMeta.add({
        mediaId: 'sample-audio-1',
        name: 'demo.m4a',
        mimeType: 'audio/mp4',
        size: 16,
        syncStatus: 'local-only',
      });
      await testDb.mediaBlobs.add({
        mediaId: 'sample-audio-1',
        data: new Uint8Array([1, 2, 3, 4]).buffer,
      });

      // Remote non-empty cloud with user's real songbook
      const provider = new InMemorySyncProvider(providerId);
      provider.seedJson(
        'meta/folders.json',
        serializeFoldersEnvelope([makeFolder({ id: 'real-f1', name: 'My Real Band' })], 5000),
      );
      provider.seedJson(
        'songs/real-s1.json',
        serializeSongEnvelope(makeSong({ id: 'real-s1', folderId: 'real-f1', title: 'Real Song' })),
      );

      const res = await runSync({ database: testDb, provider, isOnline: () => true });
      expect(res.status).toBe('synced');

      // Sample records and sample-* media were silently discarded and NEVER uploaded!
      expect(provider.files.has('songs/sample-s1.json')).toBe(false);
      expect(provider.writeCalls.filter((p) => p.includes('sample-'))).toHaveLength(0);

      const localSongs = await testDb.songs.toArray();
      expect(localSongs.map((s) => s.id)).toEqual(['real-s1']);

      const localFolders = await testDb.folders.toArray();
      expect(localFolders.map((f) => f.id)).toEqual(['real-f1']);

      expect(await testDb.mediaMeta.get('sample-audio-1')).toBeUndefined();
      expect(await testDb.mediaBlobs.get('sample-audio-1')).toBeUndefined();
    },
  );

  it('skips unchanged songs/<id>.json with ZERO readFile() calls via incremental syncRemoteIndex diff', async () => {
    const provider = new InMemorySyncProvider('dropbox');
    const unchangedSong = makeSong({ id: 's-unchanged', title: 'Unchanged Track', updatedAt: 2000 });
    const changedSong = makeSong({ id: 's-changed', title: 'Updated Track v2', updatedAt: 4000 });

    const unchangedMeta = provider.seedJson('songs/s-unchanged.json', serializeSongEnvelope(unchangedSong), {
      rev: 'rev-stable-1',
    });
    provider.seedJson('songs/s-changed.json', serializeSongEnvelope(changedSong), {
      rev: 'rev-bumped-2',
    });

    await testDb.songs.bulkAdd([
      { ...unchangedSong, localDirty: 0 },
      makeSong({ id: 's-changed', title: 'Updated Track v1', updatedAt: 2000, localDirty: 0 }),
    ]);

    await setSyncKV(
      'syncRemoteIndex',
      {
        folders: {},
        setlists: {},
        songs: {
          's-unchanged': {
            updatedAt: 2000,
            remoteRev: unchangedMeta.rev,
            remoteModifiedTime: unchangedMeta.modifiedTime,
          },
          's-changed': {
            updatedAt: 2000,
            remoteRev: 'rev-old-1',
          },
        },
      },
      testDb,
    );

    const res = await runSync({ database: testDb, provider, isOnline: () => true });
    expect(res.status).toBe('synced');

    // ZERO readFile calls for unchanged song, exactly ONE for changed song!
    expect(provider.readCalls).not.toContain('songs/s-unchanged.json');
    expect(provider.readCalls).toContain('songs/s-changed.json');

    const refreshed = await testDb.songs.get('s-changed');
    expect(refreshed?.title).toBe('Updated Track v2');
  });

  it('retries once on SyncConflictError for meta/folders.json and meta/setlists.json without clobbering concurrent remote items', async () => {
    let foldersConflictTriggered = false;
    let setlistsConflictTriggered = false;

    const provider = new InMemorySyncProvider('dropbox', {
      onBeforeWrite: (path) => {
        if (path === 'meta/folders.json' && !foldersConflictTriggered) {
          foldersConflictTriggered = true;
          // Another device wrote a concurrent folder right before our write!
          provider.seedJson(
            'meta/folders.json',
            serializeFoldersEnvelope(
              [makeFolder({ id: 'f-concurrent-remote', name: 'Remote Concurrent Folder', updatedAt: 6000 })],
              6000,
            ),
            { rev: 'rev-folders-bumped' },
          );
          throw new SyncConflictError('Simulated concurrent folders.json conflict', { path });
        }
        if (path === 'meta/setlists.json' && !setlistsConflictTriggered) {
          setlistsConflictTriggered = true;
          provider.seedJson(
            'meta/setlists.json',
            serializeSetlistsEnvelope(
              [makeSetlist({ id: 'sl-concurrent-remote', name: 'Remote Concurrent Set', updatedAt: 6000 })],
              6000,
            ),
            { rev: 'rev-setlists-bumped' },
          );
          throw new SyncConflictError('Simulated concurrent setlists.json conflict', { path });
        }
      },
    });

    provider.seedJson('meta/folders.json', serializeFoldersEnvelope([], 1000), { rev: 'rev-f-1' });
    provider.seedJson('meta/setlists.json', serializeSetlistsEnvelope([], 1000), { rev: 'rev-sl-1' });

    await testDb.folders.add(makeFolder({ id: 'f-local', name: 'Local Folder', localDirty: 1, updatedAt: 5000 }));
    await testDb.setlists.add(makeSetlist({ id: 'sl-local', name: 'Local Set', localDirty: 1, updatedAt: 5000 }));
    await setSyncKV('hasUserEdited', true, testDb);

    const res = await runSync({ database: testDb, provider, isOnline: () => true });
    expect(res.status).toBe('synced');
    expect(foldersConflictTriggered).toBe(true);
    expect(setlistsConflictTriggered).toBe(true);

    // Both local AND concurrent remote records survived the single retry merge!
    const folders = await testDb.folders.toArray();
    expect(folders.map((f) => f.id).sort()).toEqual(['f-concurrent-remote', 'f-local']);

    const setlists = await testDb.setlists.toArray();
    expect(setlists.map((s) => s.id).sort()).toEqual(['sl-concurrent-remote', 'sl-local']);
  });

  it('refuses to overwrite remote files when schemaVersion > 2 is encountered', async () => {
    const provider = new InMemorySyncProvider('dropbox');
    provider.seedJson('meta/folders.json', {
      schemaVersion: 3,
      updatedAt: 9999,
      folders: [],
    });
    await testDb.folders.add(makeFolder({ id: 'f-local', name: 'Local', localDirty: 1 }));
    await setSyncKV('hasUserEdited', true, testDb);

    const res = await runSync({ database: testDb, provider, isOnline: () => true });
    expect(res.status).toBe('schema-too-new');
    expect(res.schemaTooNewVersion).toBe(3);
    expect(provider.writeCalls).toHaveLength(0);
  });

  it('honors mediaCacheMode on-demand (still caching <=30KB cover art), isolates per-media errors while advancing lastSyncAt, and cleans 7-day remote orphans', async () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const provider = new InMemorySyncProvider('dropbox', {
      onBeforeRead: (path) => {
        if (path === 'media/m-broken.mp3') {
          throw new Error('Transient 503 media failure');
        }
      },
    });

    // 1. Test on-demand mode: caches <= 30KB cover art, skips regular audio
    await setSyncKV('mediaCacheMode', 'on-demand', testDb);
    const songWithMedia = makeSong({
      id: 's-media',
      title: 'Cover + Audio',
      coverMediaId: 'm-cover',
      blocks: [
        {
          id: 'b-aud',
          type: 'audio',
          title: 'Track',
          mediaId: 'm-track',
          fileName: 'track.mp3',
          mimeType: 'audio/mpeg',
        },
      ],
      updatedAt: 2000,
    });
    provider.seedJson('songs/s-media.json', serializeSongEnvelope(songWithMedia));
    provider.seedBinary('media/m-cover.jpg', new Uint8Array(1024).buffer, {
      modifiedTime: '2026-12-09T12:00:00.000Z',
    });
    provider.seedBinary('media/m-track.mp3', new Uint8Array(4096).buffer, {
      modifiedTime: '2026-12-09T12:00:00.000Z',
    });

    const onDemandRes = await runSync({
      database: testDb,
      provider,
      isOnline: () => true,
      now: () => now,
    });
    expect(onDemandRes.status).toBe('synced');
    expect(await testDb.mediaBlobs.get('m-cover')).toBeDefined(); // <=30KB cover cached!
    expect(await testDb.mediaBlobs.get('m-track')).toBeUndefined(); // skipped in on-demand mode
    expect((await testDb.mediaMeta.get('m-track'))?.syncStatus).toBe('remote-only');

    // 2. Test auto mode + >25MB skip + per-media non-401 error isolation + lastSyncAt advance
    await setSyncKV('mediaCacheMode', 'auto', testDb);
    const songBrokenAndLarge = makeSong({
      id: 's-media-2',
      title: 'Broken & Large',
      blocks: [
        {
          id: 'b-broken',
          type: 'audio',
          title: 'Broken',
          mediaId: 'm-broken',
          fileName: 'broken.mp3',
          mimeType: 'audio/mpeg',
        },
        {
          id: 'b-large',
          type: 'audio',
          title: 'Huge Stem',
          mediaId: 'm-large',
          fileName: 'huge.wav',
          mimeType: 'audio/wav',
        },
      ],
      updatedAt: 3000,
    });
    provider.seedJson('songs/s-media-2.json', serializeSongEnvelope(songBrokenAndLarge));
    provider.seedBinary('media/m-broken.mp3', new Uint8Array(100).buffer, {
      modifiedTime: '2026-12-09T12:00:00.000Z',
    });
    provider.seedBinary('media/m-large.wav', new Uint8Array(10).buffer, {
      modifiedTime: '2026-12-09T12:00:00.000Z',
      reportedSize: LARGE_MEDIA_THRESHOLD_BYTES + 1024,
    });

    // Old orphan (10 days old) + recent orphan (2 days old) + binned song media (10 days old)
    const binnedSong = makeSong({
      id: 's-binned',
      title: 'Binned Song',
      deletedAt: 1000,
      purgedAt: null,
      blocks: [
        {
          id: 'b-bin',
          type: 'pdf',
          title: 'Chart',
          mediaId: 'm-binned-pdf',
          fileName: 'chart.pdf',
        },
      ],
    });
    provider.seedJson('songs/s-binned.json', serializeSongEnvelope(binnedSong));
    provider.seedBinary('media/m-binned-pdf.pdf', new Uint8Array(50).buffer, {
      modifiedTime: '2026-11-25T12:00:00.000Z',
    });
    provider.seedBinary('media/m-old-orphan.mp3', new Uint8Array(50).buffer, {
      modifiedTime: '2026-11-25T12:00:00.000Z',
    });
    provider.seedBinary('media/m-young-orphan.mp3', new Uint8Array(50).buffer, {
      modifiedTime: '2026-12-09T12:00:00.000Z',
    });

    const errRes = await runSync({
      database: testDb,
      provider,
      isOnline: () => true,
      now: () => now + 1000,
    });
    expect(errRes.status).toBe('synced');
    expect(errRes.mediaErrors).toHaveLength(1);
    expect(errRes.mediaErrors[0].mediaId).toBe('m-broken');
    expect((await testDb.mediaMeta.get('m-broken'))?.syncStatus).toBe('error');
    expect((await testDb.mediaMeta.get('m-track'))?.syncStatus).toBe('synced'); // remaining item succeeded
    expect((await testDb.mediaMeta.get('m-large'))?.syncStatus).toBe('remote-only');
    expect(errRes.skippedLargeMedia).toBe(1);
    expect(await getSyncKV('lastSyncAt', testDb)).toBe(now + 1000);
    // Orphan cleanup did NOT run while a media error occurred!
    expect(provider.deleteCalls).toHaveLength(0);

    // 3. Once m-broken is removed (clean error-free sync), 7-day orphan GC deletes ONLY m-old-orphan.mp3
    await testDb.songs.update('s-media-2', {
      blocks: [
        {
          id: 'b-large',
          type: 'audio',
          title: 'Huge Stem',
          mediaId: 'm-large',
          fileName: 'huge.wav',
          mimeType: 'audio/wav',
        },
      ],
      updatedAt: 5000,
      localDirty: 1,
    });
    const cleanRes = await runSync({
      database: testDb,
      provider,
      isOnline: () => true,
      now: () => now + 2000,
    });
    expect(cleanRes.status).toBe('synced');
    expect(cleanRes.mediaErrors).toHaveLength(0);
    expect(provider.deleteCalls).toEqual(['media/m-old-orphan.mp3']);
    expect(provider.files.has('media/m-binned-pdf.pdf')).toBe(true); // binned song protected!
    expect(provider.files.has('media/m-young-orphan.mp3')).toBe(true); // <7 days grace protected!
  });

  it('accountSwitch Option 1 keeps local data, clears sync KV, marks localDirty=1, flips cached media to local-only, and drops uncached remote-only rows', async () => {
    const provider = new InMemorySyncProvider('dropbox');

    await testDb.folders.add(makeFolder({ id: 'f1', localDirty: 0 }));
    await testDb.songs.add(makeSong({ id: 's1', folderId: 'f1', localDirty: 0 }));
    await testDb.setlists.add(makeSetlist({ id: 'sl1', localDirty: 0 }));
    await testDb.mediaMeta.bulkAdd([
      { mediaId: 'm-cached', name: 'a.mp3', mimeType: 'audio/mpeg', size: 10, syncStatus: 'synced' },
      { mediaId: 'm-remote', name: 'b.mp3', mimeType: 'audio/mpeg', size: 20, syncStatus: 'remote-only' },
    ]);
    await testDb.mediaBlobs.add({ mediaId: 'm-cached', data: new Uint8Array([1, 2]).buffer });

    await setSyncKV('activeConnection', { provider: 'dropbox', accountId: 'acc-1' }, testDb);
    await setSyncKV('syncRemoteIndex', { folders: { f1: 1000 }, setlists: {}, songs: {} }, testDb);
    await setSyncKV('adapterState', { dropbox: { accessToken: 'tok', expiresAt: 999999999999 } }, testDb);
    await setSyncKV('lastSyncAt', 5000, testDb);

    await switchKeepLocalData({ database: testDb, provider });

    expect(provider.disconnected).toBe(true);
    expect(await getSyncKV('activeConnection', testDb)).toBeUndefined();
    expect(await getSyncKV('syncRemoteIndex', testDb)).toBeUndefined();
    expect(await getSyncKV('adapterState', testDb)).toBeUndefined();
    expect(await getSyncKV('lastSyncAt', testDb)).toBeUndefined();

    expect((await testDb.folders.get('f1'))?.localDirty).toBe(1);
    expect((await testDb.songs.get('s1'))?.localDirty).toBe(1);
    expect((await testDb.setlists.get('sl1'))?.localDirty).toBe(1);
    expect((await testDb.mediaMeta.get('m-cached'))?.syncStatus).toBe('local-only');
    expect(await testDb.mediaMeta.get('m-remote')).toBeUndefined();
  });

  it('accountSwitch Option 2 wipes Dexie tables, clears WAL, and broadcasts ACCOUNT_RESET', async () => {
    const provider = new InMemorySyncProvider('google-drive');

    const postedMessages: unknown[] = [];
    const OriginalBroadcastChannel = globalThis.BroadcastChannel;
    class MockBroadcastChannel {
      readonly name: string;
      constructor(name: string) {
        this.name = name;
      }
      postMessage(msg: unknown) {
        if (this.name === SYNC_CHANNEL_NAME) {
          postedMessages.push(msg);
        }
      }
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

    try {
      await testDb.folders.add(makeFolder({ id: 'f1' }));
      await testDb.songs.add(makeSong({ id: 's1' }));
      await testDb.setlists.add(makeSetlist({ id: 'sl1' }));
      await testDb.mediaMeta.add({
        mediaId: 'm1',
        name: 'a.mp3',
        mimeType: 'audio/mpeg',
        size: 4,
        syncStatus: 'synced',
      });
      await testDb.mediaBlobs.add({ mediaId: 'm1', data: new Uint8Array([1]).buffer });
      await setSyncKV('activeConnection', { provider: 'google-drive', accountId: 'g-1' }, testDb);
      await setSyncKV('hasUserEdited', true, testDb);

      stagePendingFlush(blockWalKey('s1', 'b1'), {
        kind: 'blockContent',
        songId: 's1',
        blockId: 'b1',
        content: 'unsaved draft',
        updatedAt: Date.now(),
      });
      expect(hasPendingWalFlushes()).toBe(true);

      await switchClearLocalData({ database: testDb, provider });

      expect(provider.disconnected).toBe(true);
      expect(hasPendingWalFlushes()).toBe(false);
      expect(await testDb.folders.count()).toBe(0);
      expect(await testDb.songs.count()).toBe(0);
      expect(await testDb.setlists.count()).toBe(0);
      expect(await testDb.mediaMeta.count()).toBe(0);
      expect(await testDb.mediaBlobs.count()).toBe(0);
      expect(await getSyncKV('activeConnection', testDb)).toBeUndefined();
      expect(await getSyncKV('hasUserEdited', testDb)).toBeUndefined();

      expect(postedMessages).toHaveLength(1);
      expect(postedMessages[0]).toMatchObject({ type: 'ACCOUNT_RESET' });
    } finally {
      vi.stubGlobal('BroadcastChannel', OriginalBroadcastChannel);
    }
  });

  it('parses Dropbox query & Google hash OAuth callbacks, surfaces errors cleanly, and enforces createTimeoutSignal', async () => {
    // Dropbox PKCE success & error callbacks
    expect(parseDropboxQueryCallback('?code=abc123&state=xyz', false)).toEqual({
      provider: 'dropbox',
      code: 'abc123',
      state: 'xyz',
    });
    expect(
      parseDropboxQueryCallback('?error=access_denied&error_description=User%20cancelled&state=xyz', false),
    ).toEqual({
      provider: 'dropbox',
      state: 'xyz',
      error: 'access_denied',
      errorDescription: 'User cancelled',
    });
    // Unrelated app query params are never intercepted
    expect(parseDropboxQueryCallback('?fromSetlist=sl-1', false)).toBeNull();

    // Google implicit hash success & error callbacks
    expect(
      parseGoogleHashCallback('#access_token=gtok&expires_in=3600&state=csrf123'),
    ).toEqual({
      provider: 'google-drive',
      accessToken: 'gtok',
      expiresIn: 3600,
      state: 'csrf123',
    });
    expect(
      parseGoogleHashCallback('#error=invalid_request&error_description=Bad%20redirect'),
    ).toEqual({
      provider: 'google-drive',
      state: undefined,
      error: 'invalid_request',
      errorDescription: 'Bad redirect',
    });
    expect(formatOAuthCallbackError('google-drive', 'invalid_request', 'Bad redirect')).toContain(
      'Bad redirect',
    );

    // Timeout signal triggers SyncTimeoutError and cleans up cleanly
    const handle = createTimeoutSignal(20);
    try {
      await new Promise((r) => setTimeout(r, 40));
      expect(handle.didTimeout()).toBe(true);
      expect(handle.signal.aborted).toBe(true);
      expect(handle.signal.reason).toBeInstanceOf(SyncTimeoutError);
    } finally {
      handle.cleanup();
    }
  });

  it('preserves SongBlock.instruments cleanly through 3-way song merge and conflict copies', () => {
    const localSong = makeSong({
      id: 'song-inst',
      title: 'Band Arrangement',
      localDirty: 1,
      updatedAt: 3000,
      blocks: [
        {
          id: 'b-lead',
          type: 'tab',
          title: 'Solo',
          content: 'e|--12--|',
          instruments: ['lead-guitar', 'rhythm-guitar'],
        },
        {
          id: 'b-notes',
          type: 'notes',
          title: 'Cues',
          content: '4-bar intro',
        },
      ],
    });
    const remoteSong = {
      id: 'song-inst',
      folderId: null,
      title: 'Band Arrangement (Remote)',
      metadata: {},
      blocks: [
        {
          id: 'b-vox',
          type: 'lyrics' as const,
          title: 'Lyrics',
          content: 'Verse 1',
          instruments: ['vocals' as const],
        },
      ],
      tags: [],
      updatedAt: 2500,
      deletedAt: null,
    };

    const decision = mergeSingleSong(localSong, remoteSong, 1000, {
      now: 4000,
      createId: () => 'song-inst-conflict',
    });

    expect(decision.localToPut.find((s) => s.id === 'song-inst')?.blocks[0].instruments).toEqual([
      'vocals',
    ]);
    expect(decision.uploadConflictCopy?.blocks[0].instruments).toEqual([
      'lead-guitar',
      'rhythm-guitar',
    ]);
    expect('instruments' in (decision.uploadConflictCopy?.blocks[1] ?? {})).toBe(false);
  });
});
