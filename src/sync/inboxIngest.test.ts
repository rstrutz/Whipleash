import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import type { Folder, Song } from '../db/schema';
import {
  formatInboxIngestNotice,
  INBOX_AUTO_INGEST_KEY,
  INBOX_MAX_FILE_BYTES,
  INBOX_MAX_FILES_PER_SYNC,
  readInboxAutoIngestEnabled,
  runInboxAutoIngest,
  writeInboxAutoIngestEnabled,
} from './inboxIngest';
import type {
  ConnectLaunchResult,
  RemoteFileMeta,
  RemoteInboxEntry,
  SyncAccountInfo,
  SyncProvider,
  SyncProviderId,
} from './providers/types';
import { runSync } from './syncRunner';

function makeFolder(overrides: Partial<Folder> & { id: string }): Folder {
  return {
    name: 'Band Rehearsal',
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
    metadata: {},
    blocks: [],
    tags: [],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

function createMockManualDropProvider(opts: {
  id?: SyncProviderId;
  supportsManualDrops?: boolean;
  inboxEntries: Array<RemoteInboxEntry & { bytes: ArrayBuffer }>;
  mediaFiles?: RemoteFileMeta[];
}): {
  provider: SyncProvider;
  moved: Array<{ from: string; to: string }>;
  deleted: string[];
  listedDirs: string[];
} {
  const moved: Array<{ from: string; to: string }> = [];
  const deleted: string[] = [];
  const listedDirs: string[] = [];
  const dataByPath = new Map<string, ArrayBuffer>();
  const remoteFiles = new Map<string, { meta: RemoteFileMeta; data: ArrayBuffer }>();

  for (const entry of opts.inboxEntries) {
    dataByPath.set(entry.path, entry.bytes);
  }
  for (const mf of opts.mediaFiles ?? []) {
    remoteFiles.set(mf.path, { meta: mf, data: new ArrayBuffer(8) });
  }

  const providerId = opts.id ?? 'dropbox';
  const supportsManualDrops = opts.supportsManualDrops ?? true;

  const provider: SyncProvider = {
    id: providerId,
    supportsManualDrops,
    async isAuthenticated() {
      return true;
    },
    async getAccountInfo(): Promise<SyncAccountInfo> {
      return { provider: providerId, accountId: 'acc-1' };
    },
    async startAuth(): Promise<ConnectLaunchResult> {
      return { status: 'cancelled' };
    },
    async disconnect() {},
    async listFiles(dir) {
      listedDirs.push(dir);
      return Array.from(remoteFiles.values())
        .map((v) => v.meta)
        .filter((m) => m.path.startsWith(`${dir}/`));
    },
    async readFile(path) {
      const inboxBuf = dataByPath.get(path);
      if (inboxBuf) return { data: inboxBuf, rev: 'inbox-rev' };
      const existing = remoteFiles.get(path);
      if (existing) return { data: existing.data, rev: existing.meta.rev };
      throw new Error(`File not found: ${path}`);
    },
    async writeFile(path, data) {
      const buf =
        typeof data === 'string'
          ? new TextEncoder().encode(data).buffer
          : data;
      const meta: RemoteFileMeta = {
        path,
        name: path.split('/').pop() || path,
        size: buf.byteLength,
        modifiedTime: new Date().toISOString(),
        rev: `rev-${Date.now()}-${Math.random()}`,
      };
      remoteFiles.set(path, { meta, data: buf });
      return meta;
    },
    async deleteFile(path) {
      deleted.push(path);
      remoteFiles.delete(path);
    },
    ...(supportsManualDrops
      ? {
          async listInboxFiles() {
            return opts.inboxEntries.map(({ bytes: _bytes, ...meta }) => meta);
          },
          async moveFile(fromPath: string, toPath: string) {
            moved.push({ from: fromPath, to: toPath });
          },
        }
      : {}),
  };

  return { provider, moved, deleted, listedDirs };
}

describe('Phase 2.1-6: Provider-Agnostic /Inbox/ Auto-Ingest', () => {
  let db: WhipleashDB;

  beforeEach(async () => {
    window.localStorage.clear();
    db = new WhipleashDB(`whipleash-inbox-test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    window.localStorage.clear();
    await db.delete();
  });

  it('persists whipleash:inboxAutoIngest defaulting to enabled (1)', () => {
    expect(readInboxAutoIngestEnabled()).toBe(true);
    writeInboxAutoIngestEnabled(false);
    expect(window.localStorage.getItem(INBOX_AUTO_INGEST_KEY)).toBe('0');
    expect(readInboxAutoIngestEnabled()).toBe(false);
    writeInboxAutoIngestEnabled(true);
    expect(window.localStorage.getItem(INBOX_AUTO_INGEST_KEY)).toBe('1');
    expect(readInboxAutoIngestEnabled()).toBe(true);
  });

  it('routes 1-level subfolder to matching folder, root & unmatched subfolder to Unfiled, Smart Attaches, ignores hidden files, skips > 50 MB, and moves originals to /Inbox/Processed/', async () => {
    await db.folders.add(makeFolder({ id: 'folder-band', name: 'Friday Band' }));
    await db.songs.add(
      makeSong({
        id: 'song-existing',
        folderId: 'folder-band',
        title: 'Neon Highway',
      }),
    );

    const enc = new TextEncoder();
    const chartText = '{title: Road Runner}\n{artist: Desert Trio}\n{tempo: 124}\n[Am]Verse line';
    const attachNotes = 'Bridge cue: drop to half-time drums';

    const { provider, moved, deleted } = createMockManualDropProvider({
      id: 'onedrive',
      inboxEntries: [
        // Hidden & system files -> must be ignored completely
        {
          path: 'Inbox/.DS_Store',
          name: '.DS_Store',
          subfolder: null,
          size: 120,
          modifiedTime: '2026-01-01T00:00:00Z',
          bytes: new ArrayBuffer(120),
        },
        {
          path: 'Inbox/Friday Band/Thumbs.db',
          name: 'Thumbs.db',
          subfolder: 'Friday Band',
          size: 120,
          modifiedTime: '2026-01-01T00:00:00Z',
          bytes: new ArrayBuffer(120),
        },
        // Oversized > 50 MB file -> must be skipped with quiet notice and NOT moved/deleted
        {
          path: 'Inbox/Full Gig Mix.wav',
          name: 'Full Gig Mix.wav',
          subfolder: null,
          size: INBOX_MAX_FILE_BYTES + 1024,
          modifiedTime: '2026-01-01T00:00:00Z',
          bytes: new ArrayBuffer(8),
        },
        // Root /Inbox/ file -> creates new song in Unfiled with ChordPro metadata harvest
        {
          path: 'Inbox/Road Runner.cho',
          name: 'Road Runner.cho',
          subfolder: null,
          size: chartText.length,
          modifiedTime: '2026-01-01T00:00:00Z',
          bytes: enc.encode(chartText).buffer,
        },
        // Matching 1-level subfolder -> Smart Attaches to existing "Neon Highway" inside Friday Band
        {
          path: 'Inbox/friday band/Neon Highway - Lyrics.txt',
          name: 'Neon Highway - Lyrics.txt',
          subfolder: 'friday band',
          size: attachNotes.length,
          modifiedTime: '2026-01-01T00:00:00Z',
          bytes: enc.encode(attachNotes).buffer,
        },
        // Unmatched 1-level subfolder -> routes safely to Unfiled (no stray folder created)
        {
          path: 'Inbox/Unknown Sub/Acoustic Sketch.txt',
          name: 'Acoustic Sketch.txt',
          subfolder: 'Unknown Sub',
          size: 20,
          modifiedTime: '2026-01-01T00:00:00Z',
          bytes: enc.encode('G D Em C').buffer,
        },
      ],
    });

    const summary = await runInboxAutoIngest(provider, db, { enabled: true });

    expect(summary.ingestedFiles).toBe(3);
    expect(summary.createdSongs).toBe(2);
    expect(summary.updatedSongs).toBe(1);
    expect(summary.skippedOversized).toHaveLength(1);
    expect(summary.skippedOversized[0].name).toBe('Full Gig Mix.wav');

    // Never deletes user drops; moves ONLY processed originals to /Inbox/Processed/
    expect(deleted).toEqual([]);
    expect(moved).toEqual([
      { from: 'Inbox/Road Runner.cho', to: 'Inbox/Processed/Road Runner.cho' },
      {
        from: 'Inbox/friday band/Neon Highway - Lyrics.txt',
        to: 'Inbox/Processed/friday band/Neon Highway - Lyrics.txt',
      },
      {
        from: 'Inbox/Unknown Sub/Acoustic Sketch.txt',
        to: 'Inbox/Processed/Unknown Sub/Acoustic Sketch.txt',
      },
    ]);

    // Verify Dexie state: zero stray folders created, metadata harvested, Smart Attach applied
    expect(await db.folders.count()).toBe(1);
    const songs = await db.songs.toArray();
    const roadRunner = songs.find((s) => s.title === 'Road Runner');
    expect(roadRunner?.folderId).toBeNull();
    expect(roadRunner?.metadata.artist).toBe('Desert Trio');
    expect(roadRunner?.metadata.bpm).toBe(124);

    const attached = await db.songs.get('song-existing');
    expect(attached?.blocks.length).toBe(1);

    const sketch = songs.find((s) => s.title === 'Acoustic Sketch');
    expect(sketch?.folderId).toBeNull();

    const notice = formatInboxIngestNotice(summary);
    expect(notice).toContain('Imported 3 files from /Inbox/');
    expect(notice).toContain('Skipped 1 file over 50 MB in /Inbox/ (Full Gig Mix.wav)');
  });

  it('caps ingestion at 20 files per sync cycle and leaves remaining files for the next sync', async () => {
    const enc = new TextEncoder();
    const entries = Array.from({ length: 25 }, (_, i) => ({
      path: `Inbox/Song ${String(i + 1).padStart(2, '0')}.txt`,
      name: `Song ${String(i + 1).padStart(2, '0')}.txt`,
      subfolder: null,
      size: 16,
      modifiedTime: '2026-01-01T00:00:00Z',
      bytes: enc.encode(`Lyrics for song ${i + 1}`).buffer,
    }));

    const { provider, moved } = createMockManualDropProvider({ inboxEntries: entries });
    const summary = await runInboxAutoIngest(provider, db, { enabled: true });

    expect(summary.ingestedFiles).toBe(INBOX_MAX_FILES_PER_SYNC);
    expect(summary.remainingAfterCap).toBe(5);
    expect(moved).toHaveLength(INBOX_MAX_FILES_PER_SYNC);
    expect(await db.songs.count()).toBe(INBOX_MAX_FILES_PER_SYNC);
  });

  it('safely skips /Inbox/ on Google Drive & S3/R2 and isolates 7-day remote /media/ orphan cleanup from /Inbox/', async () => {
    const enc = new TextEncoder();
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();

    // 1. S3 (supportsManualDrops: false) skips inbox cleanly
    const s3Mock = createMockManualDropProvider({
      id: 's3',
      supportsManualDrops: false,
      inboxEntries: [
        {
          path: 'Inbox/should-not-run.txt',
          name: 'should-not-run.txt',
          subfolder: null,
          size: 10,
          modifiedTime: oldDate,
          bytes: enc.encode('hello').buffer,
        },
      ],
    });
    const s3Res = await runInboxAutoIngest(s3Mock.provider, db, { enabled: true });
    expect(s3Res.ingestedFiles).toBe(0);

    // 2. Full runSync() with Dropbox: old /media/ orphan IS deleted, old /Inbox/ file is NEVER deleted
    const dbxMock = createMockManualDropProvider({
      id: 'dropbox',
      supportsManualDrops: true,
      inboxEntries: [
        {
          path: 'Inbox/Unprocessed Old Chart.txt',
          name: 'Unprocessed Old Chart.txt',
          subfolder: null,
          size: 12,
          modifiedTime: oldDate,
          bytes: enc.encode('Verse 1 line').buffer,
        },
      ],
      mediaFiles: [
        {
          path: 'media/orphan-old.pdf',
          name: 'orphan-old.pdf',
          size: 1024,
          modifiedTime: oldDate,
          rev: 'rev-orphan',
        },
      ],
    });

    const syncResult = await runSync({
      database: db,
      provider: dbxMock.provider,
      isOnline: () => true,
      inboxAutoIngestEnabled: false, // Even when inbox ingest is disabled, orphan cleanup must never touch /Inbox/
    });

    expect(syncResult.status).toBe('synced');
    expect(dbxMock.listedDirs).toEqual(['meta', 'songs', 'media']);
    expect(dbxMock.deleted).toEqual(['media/orphan-old.pdf']);
    expect(dbxMock.deleted.some((p) => p.startsWith('Inbox/'))).toBe(false);
  });
});
