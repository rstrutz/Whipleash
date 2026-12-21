import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import rehearsalFixtureDataUrl from '../../tests/fixtures/rehearsal-fixture.whipleash.zip?inline';
import { WhipleashDB } from '../db';
import type { Setlist, Song } from '../db/schema';
import {
  buildShareBundleZip,
  importShareBundle,
  inspectShareBundle,
  preflightShareBundle,
  RAW_FILE_BOUNDARY_TIP,
} from './shareBundle';

function makeSongWithAllMedia(id: string): Song {
  return {
    id,
    folderId: null,
    title: 'Neon Highway',
    metadata: { artist: 'The Echoes', bpm: 128, key: 'Em' },
    tags: ['live'],
    coverMediaId: 'media-cover-1',
    blocks: [
      { id: 'blk-lyrics', type: 'lyrics', title: 'Verse', content: 'Driving through the night' },
      { id: 'blk-score', type: 'score', title: 'Lead GP', mediaId: 'media-score-1', fileName: 'lead.gp', defaultTrackIndex: 0 },
      { id: 'blk-pdf', type: 'pdf', title: 'Chart', mediaId: 'media-pdf-1', fileName: 'chart.pdf' },
      { id: 'blk-audio', type: 'audio', title: 'Backing', mediaId: 'media-audio-1', fileName: 'backing.mp3', mimeType: 'audio/mpeg' },
      { id: 'blk-file', type: 'file', title: 'Pedals', mediaId: 'media-file-1', fileName: 'pedals.png', mimeType: 'image/png' },
    ],
    localDirty: 0,
    updatedAt: 5000,
    deletedAt: null,
  };
}

async function seedMedia(db: WhipleashDB, mediaId: string, name: string, mimeType: string, byteSize = 64) {
  const bytes = new Uint8Array(byteSize);
  bytes.fill(42);
  await db.mediaMeta.add({
    mediaId,
    name,
    mimeType,
    size: byteSize,
    syncStatus: 'synced',
  });
  await db.mediaBlobs.add({
    mediaId,
    data: bytes.buffer,
  });
}

describe('Phase 3: 3-Tier Serverless Sharing (.whipleash.zip) & Importer', () => {
  let testDb: WhipleashDB;

  beforeEach(async () => {
    testDb = new WhipleashDB(`whipleash-share-test-${crypto.randomUUID()}`);
    await testDb.open();
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('packs media with compression: STORE, omits ONLY audio when skipAudio: true (retaining score, pdf, file, coverMediaId), and remaps fresh UUIDs + mediaIds on duplicate imports', async () => {
    const song = makeSongWithAllMedia('song-orig');
    await testDb.songs.add(song);
    await seedMedia(testDb, 'media-cover-1', 'cover.jpg', 'image/jpeg', 1024);
    await seedMedia(testDb, 'media-score-1', 'lead.gp', 'application/octet-stream', 2048);
    await seedMedia(testDb, 'media-pdf-1', 'chart.pdf', 'application/pdf', 4096);
    await seedMedia(testDb, 'media-audio-1', 'backing.mp3', 'audio/mpeg', 50_000);
    await seedMedia(testDb, 'media-file-1', 'pedals.png', 'image/png', 1500);

    // 1. Build with skipAudio: true
    const builtNoAudio = await buildShareBundleZip(
      { kind: 'song', songId: 'song-orig' },
      { skipAudio: true, database: testDb },
    );

    expect(builtNoAudio.manifest.format).toBe('whipleash-share');
    expect(builtNoAudio.manifest.schemaVersion).toBe(2);
    expect(builtNoAudio.manifest.skippedAudio).toBe(true);
    expect(builtNoAudio.fileName).toBe('neon-highway.whipleash.zip');

    // Verify STORE compression on every entry via JSZip unpack & local header bytes and that audio was omitted while score/pdf/file/cover stayed!
    const rawZipBuf = await builtNoAudio.blob.arrayBuffer();
    const unpackedZip = await JSZip.loadAsync(rawZipBuf);
    const mediaEntries = Object.keys(unpackedZip.files).filter(
      (p) => p.startsWith('media/') && !unpackedZip.files[p].dir,
    );
    expect(mediaEntries.sort()).toEqual([
      'media/media-cover-1.jpg',
      'media/media-file-1.png',
      'media/media-pdf-1.pdf',
      'media/media-score-1.gp',
    ]);
    // Local file header signature 0x04034b50 has compression method = 0 (STORE) at offset +8
    const view = new DataView(rawZipBuf);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(8, true)).toBe(0);

    // 2. Round-trip inspect & import TWICE into a fresh DB -> zero ID or mediaId collisions!
    const bundleFile = new File(
      [rawZipBuf],
      builtNoAudio.fileName,
      { type: 'application/zip' },
    );

    const inspected1 = await inspectShareBundle(bundleFile);
    expect(inspected1.ok).toBe(true);
    if (!inspected1.ok) throw new Error('Expected valid share bundle');

    const imported1 = await importShareBundle(inspected1.bundle, { database: testDb });
    const inspected2 = await inspectShareBundle(bundleFile);
    expect(inspected2.ok).toBe(true);
    if (!inspected2.ok) throw new Error('Expected valid share bundle on 2nd import');

    const imported2 = await importShareBundle(inspected2.bundle, { database: testDb });

    expect(imported1.importedSongIds).toHaveLength(1);
    expect(imported2.importedSongIds).toHaveLength(1);
    const id1 = imported1.importedSongIds[0];
    const id2 = imported2.importedSongIds[0];

    // Brand-new distinct Song IDs (neither equals original or each other)
    expect(id1).not.toBe('song-orig');
    expect(id2).not.toBe('song-orig');
    expect(id1).not.toBe(id2);

    const s1 = (await testDb.songs.get(id1))!;
    const s2 = (await testDb.songs.get(id2))!;
    expect(s1.localDirty).toBe(1);
    expect(s2.localDirty).toBe(1);

    // Audio omitted; lyrics + score + pdf + file + coverMediaId preserved!
    expect(s1.blocks.map((b) => b.type)).toEqual(['lyrics', 'score', 'pdf', 'file']);
    expect(s1.coverMediaId).toBeDefined();
    expect(s1.coverMediaId).not.toBe('media-cover-1');
    expect(s2.coverMediaId).not.toBe('media-cover-1');
    expect(s1.coverMediaId).not.toBe(s2.coverMediaId);

    // Every remapped mediaId exists in mediaMeta ('local-only') & mediaBlobs and never collides
    const s1MediaIds = [
      s1.coverMediaId!,
      ...s1.blocks.filter((b) => 'mediaId' in b).map((b) => (b as { mediaId: string }).mediaId),
    ];
    const s2MediaIds = [
      s2.coverMediaId!,
      ...s2.blocks.filter((b) => 'mediaId' in b).map((b) => (b as { mediaId: string }).mediaId),
    ];
    for (const mid of [...s1MediaIds, ...s2MediaIds]) {
      expect(mid).not.toMatch(/^media-/);
      expect((await testDb.mediaMeta.get(mid))?.syncStatus).toBe('local-only');
      expect(await testDb.mediaBlobs.get(mid)).toBeDefined();
    }
    const intersection = s1MediaIds.filter((id) => s2MediaIds.includes(id));
    expect(intersection).toHaveLength(0);
  });

  it('omits binned songs cleanly from shared Setlists and reports omittedBinnedSongs count', async () => {
    await testDb.songs.bulkAdd([
      {
        id: 's-live',
        folderId: null,
        title: 'Live Opener',
        metadata: {},
        blocks: [],
        tags: [],
        localDirty: 0,
        updatedAt: 1000,
        deletedAt: null,
      },
      {
        id: 's-binned',
        folderId: null,
        title: 'Binned Track',
        metadata: {},
        blocks: [],
        tags: [],
        localDirty: 0,
        updatedAt: 1000,
        deletedAt: 2000,
      },
    ]);

    const setlist: Setlist = {
      id: 'sl-gig',
      name: 'Saturday Gig',
      items: [
        { type: 'divider', id: 'd1', label: 'Set 1' },
        { type: 'song', id: 'i1', songId: 's-live' },
        { type: 'song', id: 'i2', songId: 's-binned', titleSnapshot: 'Binned Track' },
      ],
      localDirty: 0,
      updatedAt: 3000,
      deletedAt: null,
    };
    await testDb.setlists.add(setlist);

    const pre = await preflightShareBundle(
      { kind: 'setlist', setlistId: 'sl-gig' },
      { skipAudio: false, isMobile: false, database: testDb },
    );
    expect(pre.songCount).toBe(1);
    expect(pre.omittedBinnedSongs).toBe(1);

    const built = await buildShareBundleZip(
      { kind: 'setlist', setlistId: 'sl-gig' },
      { skipAudio: false, database: testDb },
    );
    expect(built.manifest.omittedBinnedSongs).toBe(1);
    expect(built.manifest.counts.songs).toBe(1);

    const bundleFile = new File(
      [await built.blob.arrayBuffer()],
      built.fileName,
      { type: 'application/zip' },
    );
    const inspected = await inspectShareBundle(bundleFile);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) throw new Error('Expected valid setlist bundle');
    expect(inspected.bundle.songs.map((s) => s.id)).toEqual(['s-live']);
    expect(inspected.bundle.setlists[0].items).toHaveLength(2); // divider + 1 live song
  });

  it('rejects raw non-bundle files with the attach-inside-song tip and rejects schemaVersion: 3', async () => {
    const rawPdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'lead-sheet.pdf', {
      type: 'application/pdf',
    });
    const rawRes = await inspectShareBundle(rawPdf);
    expect(rawRes).toEqual({
      ok: false,
      reason: 'raw-file',
      message: RAW_FILE_BOUNDARY_TIP,
    });

    const futureZip = new JSZip();
    futureZip.file(
      'manifest.json',
      JSON.stringify({
        format: 'whipleash-share',
        schemaVersion: 3,
        kind: 'song',
        exportedAt: 1000,
      }),
    );
    const futureFile = new File(
      [await futureZip.generateAsync({ type: 'arraybuffer' })],
      'future.whipleash.zip',
      { type: 'application/zip' },
    );
    const futureRes = await inspectShareBundle(futureFile);
    expect(futureRes.ok).toBe(false);
    if (!futureRes.ok) {
      expect(futureRes.reason).toBe('schema-too-new');
      if (futureRes.reason === 'schema-too-new') {
        expect(futureRes.foundVersion).toBe(3);
      }
    }
  });

  it('validates and imports the deterministic rehearsal-fixture.whipleash.zip cleanly', async () => {
    const base64 = rehearsalFixtureDataUrl.split(',')[1] ?? '';
    const binaryStr = atob(base64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i += 1) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    const fixtureFile = new File([bytes], 'rehearsal-fixture.whipleash.zip', {
      type: 'application/zip',
    });

    const inspected = await inspectShareBundle(fixtureFile);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    expect(inspected.bundle.manifest.schemaVersion).toBe(2);
    expect(inspected.bundle.folders).toHaveLength(1);
    expect(inspected.bundle.songs).toHaveLength(2);
    expect(inspected.bundle.setlists).toHaveLength(1);
    expect(inspected.bundle.mediaMetas).toHaveLength(4);

    const coverMeta = inspected.bundle.mediaMetas.find((m) => m.mimeType === 'image/png');
    expect(coverMeta).toBeDefined();
    expect(coverMeta!.size).toBeLessThanOrEqual(30 * 1024);

    const scoreMeta = inspected.bundle.mediaMetas.find((m) =>
      m.name.toLowerCase().endsWith('.mxl'),
    );
    expect(scoreMeta).toBeDefined();
    expect(scoreMeta!.mimeType).toBe('application/vnd.recordare.musicxml');

    const imported = await importShareBundle(inspected.bundle, { database: testDb });
    expect(imported.importedFolderIds).toHaveLength(1);
    expect(imported.importedSongIds).toHaveLength(2);
    expect(imported.importedSetlistIds).toHaveLength(1);
    expect(imported.importedMediaCount).toBe(4);

    const importedSongs = await testDb.songs.toArray();
    expect(importedSongs.every((s) => s.folderId === imported.importedFolderIds[0])).toBe(true);
  });

  it('round-trips curated Folder.color across .whipleash.zip folder share export and import', async () => {
    await testDb.folders.add({
      id: 'folder-colored',
      name: 'Acoustic Trio',
      sortOrder: 0,
      icon: 'guitar',
      color: 'teal',
      localDirty: 0,
      updatedAt: 2_000,
      deletedAt: null,
    });
    await testDb.songs.add({
      id: 'song-in-colored',
      folderId: 'folder-colored',
      title: 'Campfire Song',
      metadata: { key: 'G', tuning: 'E Std' },
      blocks: [{ id: 'b1', type: 'lyrics', title: 'Lyrics', content: '[G]Hello' }],
      tags: [],
      localDirty: 0,
      updatedAt: 2_000,
      deletedAt: null,
    });

    const built = await buildShareBundleZip(
      { kind: 'folder', folderId: 'folder-colored' },
      { skipAudio: false, database: testDb },
    );
    const file = new File(
      [await built.blob.arrayBuffer()],
      built.fileName,
      { type: 'application/zip' },
    );

    const inspected = await inspectShareBundle(file);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.bundle.folders[0].color).toBe('teal');

    const imported = await importShareBundle(inspected.bundle, { database: testDb });
    const importedFolder = await testDb.folders.get(imported.importedFolderIds[0]);
    expect(importedFolder?.color).toBe('teal');
    expect(importedFolder?.icon).toBe('guitar');
  });

  it('round-trips Setlist.startTime and divider breakMinutes across .whipleash.zip share export and import', async () => {
    await testDb.songs.add({
      id: 'song-timed',
      folderId: null,
      title: 'Midnight Opener',
      metadata: { duration: '4:00', tuning: 'E Std' },
      blocks: [],
      tags: [],
      localDirty: 0,
      updatedAt: 2_000,
      deletedAt: null,
    });
    await testDb.setlists.add({
      id: 'sl-timed',
      name: 'Late Night Show',
      startTime: '23:55',
      items: [
        { type: 'divider', id: 'd-1', label: 'Set 1' },
        { type: 'song', id: 'i-1', songId: 'song-timed' },
        { type: 'divider', id: 'd-2', label: 'Encore', breakMinutes: 15 },
      ],
      localDirty: 0,
      updatedAt: 2_000,
      deletedAt: null,
    });

    const built = await buildShareBundleZip(
      { kind: 'setlist', setlistId: 'sl-timed' },
      { skipAudio: false, database: testDb },
    );
    const file = new File(
      [await built.blob.arrayBuffer()],
      built.fileName,
      { type: 'application/zip' },
    );

    const inspected = await inspectShareBundle(file);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.bundle.setlists[0].startTime).toBe('23:55');
    expect(inspected.bundle.setlists[0].items[2]).toMatchObject({
      type: 'divider',
      label: 'Encore',
      breakMinutes: 15,
    });

    const imported = await importShareBundle(inspected.bundle, { database: testDb });
    const importedSetlist = await testDb.setlists.get(imported.importedSetlistIds[0]);
    expect(importedSetlist?.startTime).toBe('23:55');
    expect(importedSetlist?.items[2]).toMatchObject({
      type: 'divider',
      label: 'Encore',
      breakMinutes: 15,
    });
  });

  it('round-trips SongBlock.instruments across .whipleash.zip export and import while keeping untagged blocks clean', async () => {
    await testDb.songs.add({
      id: 'song-tagged-share',
      folderId: null,
      title: 'Multi-Role Chart',
      metadata: {},
      blocks: [
        {
          id: 'blk-1',
          type: 'lyrics',
          title: 'Lead Vox & Rhythm',
          content: 'Hello stage',
          instruments: ['rhythm-guitar', 'vocals'],
        },
        {
          id: 'blk-2',
          type: 'notes',
          title: 'General Cues',
          content: 'Count 4 in',
        },
      ],
      tags: [],
      localDirty: 0,
      updatedAt: 2_000,
      deletedAt: null,
    });

    const built = await buildShareBundleZip(
      { kind: 'song', songId: 'song-tagged-share' },
      { skipAudio: false, database: testDb },
    );
    const file = new File(
      [await built.blob.arrayBuffer()],
      built.fileName,
      { type: 'application/zip' },
    );

    const inspected = await inspectShareBundle(file);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.bundle.songs[0].blocks[0].instruments).toEqual(['vocals', 'rhythm-guitar']);
    expect('instruments' in inspected.bundle.songs[0].blocks[1]).toBe(false);

    const imported = await importShareBundle(inspected.bundle, { database: testDb });
    const importedSong = await testDb.songs.get(imported.importedSongIds[0]);
    expect(importedSong?.blocks[0].instruments).toEqual(['vocals', 'rhythm-guitar']);
    expect('instruments' in (importedSong?.blocks[1] ?? {})).toBe(false);
  });
});
