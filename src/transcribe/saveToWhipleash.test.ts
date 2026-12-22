import 'fake-indexeddb/auto';
import * as alphaTab from '@coderline/alphatab';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import { isChordsBlock, isScoreBlock, isTabBlock, type Folder, type Song } from '../db/schema';
import { getSyncKV, setSyncKV } from '../db/syncKV';
import { validateSongBlock } from '../sync/validators';
import { DEFAULT_MUSICAL_SETTINGS } from './draftDocument';
import type { RawTranscriptionResult } from './engine/types';
import { buildDraftExportBaseName } from './exportDraft';
import { buildDraftTabFromRaw } from './pipeline';
import {
  formatAutoFillMetadataSummary,
  loadWhipleashSaveTargets,
  mapTranscribeInstrumentToRoleId,
  saveDraftToWhipleash,
} from './saveToWhipleash';

function buildSamplePipelineOutput() {
  const raw: RawTranscriptionResult = {
    engineId: 'test',
    backendUsed: 'wasm',
    durationSec: 2.0,
    elapsedMs: 10,
    beats: {
      beatsSec: [0, 0.54, 1.08, 1.62],
      downbeatsSec: [0],
      estimatedBpm: 111,
      confidence: 0.9,
    },
    notes: [
      { startSec: 0.0, endSec: 0.45, midiPitch: 45, confidence: 0.95 },
      { startSec: 0.54, endSec: 1.0, midiPitch: 52, confidence: 0.92 },
    ],
  };

  return buildDraftTabFromRaw(raw, {
    ...DEFAULT_MUSICAL_SETTINGS,
    title: 'Riff Demo',
    bpm: 111,
    instrument: 'guitar-6',
    tuningId: 'guitar-standard',
    meter: '4/4',
    capo: 2,
  });
}

describe('saveToWhipleash lazy-Dexie persistence', () => {
  let db: WhipleashDB;

  beforeEach(async () => {
    db = new WhipleashDB(`whipleash-save-test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('loads only active non-deleted, non-purged songs and folders sorted cleanly', async () => {
    const folders: Folder[] = [
      { id: 'f-2', name: 'Set B', sortOrder: 2, localDirty: 0, updatedAt: 10, deletedAt: null },
      { id: 'f-1', name: 'Set A', sortOrder: 1, localDirty: 0, updatedAt: 10, deletedAt: null },
      { id: 'f-del', name: 'Deleted', sortOrder: 0, localDirty: 0, updatedAt: 10, deletedAt: 100 },
    ];
    const songs: Song[] = [
      {
        id: 's-old',
        folderId: 'f-1',
        title: 'Older Song',
        metadata: { artist: 'Band A' },
        blocks: [],
        tags: [],
        localDirty: 0,
        updatedAt: 100,
        deletedAt: null,
      },
      {
        id: 's-new',
        folderId: null,
        title: 'Newer Song',
        metadata: {},
        blocks: [],
        tags: [],
        localDirty: 0,
        updatedAt: 500,
        deletedAt: null,
      },
      {
        id: 's-binned',
        folderId: null,
        title: 'Binned Song',
        metadata: {},
        blocks: [],
        tags: [],
        localDirty: 0,
        updatedAt: 900,
        deletedAt: 900,
      },
      {
        id: 's-purged',
        folderId: null,
        title: '',
        metadata: {},
        blocks: [],
        tags: [],
        localDirty: 0,
        updatedAt: 950,
        deletedAt: 900,
        purgedAt: 950,
      },
    ];

    await db.folders.bulkAdd(folders);
    await db.songs.bulkAdd(songs);

    const targets = await loadWhipleashSaveTargets(db);
    expect(targets.folders.map((f) => f.id)).toEqual(['f-1', 'f-2']);
    expect(targets.songs.map((s) => s.id)).toEqual(['s-new', 's-old']);
    expect(targets.songs[1].artist).toBe('Band A');
  });

  it('creates a new song with .gp ScoreBlock (ArrayBuffer blob + metadata) and validates against V2 schema', async () => {
    const out = buildSamplePipelineOutput();
    expect(formatAutoFillMetadataSummary(out.draft)).toBe('111 BPM · Guitar · Standard · Capo 2');

    const res = await saveDraftToWhipleash(
      {
        target: { mode: 'new', title: 'Riff Demo', folderId: null },
        includeGp: true,
        includeText: false,
        draft: out.draft,
        scoreNotation: out.scoreNotation,
        asciiTab: out.asciiTab,
        sourceFileName: 'riff-demo.m4a',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true, now: () => 12345 },
    );

    expect(res.createdNewSong).toBe(true);
    expect(res.songTitle).toBe('Riff Demo');
    expect(res.addedBlocks).toHaveLength(1);
    expect(res.gpMediaId).toBeTruthy();

    const savedSong = await db.songs.get(res.songId);
    expect(savedSong).toBeDefined();
    expect(savedSong!.localDirty).toBe(1);
    expect(savedSong!.updatedAt).toBe(12345);
    expect(savedSong!.metadata).toEqual({
      bpm: 111,
      tuning: 'E Std',
      instrument: 'Guitar',
      timeSignature: '4/4',
      capo: 2,
    });
    expect(savedSong!.blocks).toHaveLength(1);
    const blk = savedSong!.blocks[0];
    expect(isScoreBlock(blk)).toBe(true);
    expect(validateSongBlock(blk)).toEqual(blk);

    if (isScoreBlock(blk)) {
      expect(blk.fileName).toBe('riff-demo-draft.gp');
      const meta = await db.mediaMeta.get(blk.mediaId);
      const blob = await db.mediaBlobs.get(blk.mediaId);
      expect(meta).toMatchObject({
        mediaId: blk.mediaId,
        name: 'riff-demo-draft.gp',
        mimeType: 'application/x-guitar-pro',
        syncStatus: 'local-only',
      });
      expect(blob).toBeDefined();
      expect(Object.prototype.toString.call(blob!.data)).toBe('[object ArrayBuffer]');
      expect(blob!.data instanceof Blob).toBe(false);
      expect(blob!.data.byteLength).toBe(meta!.size);
      const header = new Uint8Array(blob!.data, 0, 2);
      expect(header[0]).toBe(0x50);
      expect(header[1]).toBe(0x4b);
    }

    expect(await getSyncKV('hasUserEdited', db)).toBe(true);
  });

  it('creates a new song with Editable text tab only (zero media rows)', async () => {
    const out = buildSamplePipelineOutput();
    const res = await saveDraftToWhipleash(
      {
        target: { mode: 'new', title: 'Text Only Song', folderId: null },
        includeGp: false,
        includeText: true,
        draft: out.draft,
        scoreNotation: out.scoreNotation,
        asciiTab: out.asciiTab,
        sourceFileName: 'riff-demo.m4a',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
    );

    const savedSong = await db.songs.get(res.songId);
    expect(savedSong!.blocks).toHaveLength(1);
    const blk = savedSong!.blocks[0];
    expect(isTabBlock(blk)).toBe(true);
    if (isTabBlock(blk)) {
      expect(blk.content).toBe(out.asciiTab);
    }
    expect(validateSongBlock(blk)).toEqual(blk);
    expect(await db.mediaMeta.count()).toBe(0);
    expect(await db.mediaBlobs.count()).toBe(0);
  });

  it('prepends both .gp ScoreBlock (index 0) and TabBlock (index 1) onto an existing song without mutating metadata', async () => {
    const existing: Song = {
      id: 'song-existing-1',
      folderId: null,
      title: 'Existing Jam',
      metadata: { bpm: 98, tuning: 'Drop D', artist: 'The Band' },
      blocks: [
        { id: 'blk-lyrics-old', type: 'lyrics', title: 'Lyrics', content: 'Intro line' },
      ],
      tags: ['rock'],
      localDirty: 0,
      updatedAt: 1000,
      deletedAt: null,
    };
    await db.songs.add(existing);

    const out = buildSamplePipelineOutput();
    const res = await saveDraftToWhipleash(
      {
        target: { mode: 'existing', songId: existing.id },
        includeGp: true,
        includeText: true,
        draft: out.draft,
        scoreNotation: out.scoreNotation,
        asciiTab: out.asciiTab,
        sourceFileName: 'riff-demo.m4a',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true, now: () => 5000 },
    );

    expect(res.createdNewSong).toBe(false);
    expect(res.songId).toBe(existing.id);
    expect(res.addedBlocks).toHaveLength(2);

    const updated = await db.songs.get(existing.id);
    expect(updated!.localDirty).toBe(1);
    expect(updated!.updatedAt).toBe(5000);
    // Existing metadata untouched
    expect(updated!.metadata).toEqual(existing.metadata);
    // Top-of-stack insertion: ScoreBlock at index 0, TabBlock at index 1, original Lyrics at index 2
    expect(updated!.blocks).toHaveLength(3);
    expect(isScoreBlock(updated!.blocks[0])).toBe(true);
    expect(isTabBlock(updated!.blocks[1])).toBe(true);
    expect(updated!.blocks[2].id).toBe('blk-lyrics-old');
    expect(validateSongBlock(updated!.blocks[0])).toEqual(updated!.blocks[0]);
    expect(validateSongBlock(updated!.blocks[1])).toEqual(updated!.blocks[1]);
  });

  it('rejects saving when neither .gp nor Editable text tab is checked', async () => {
    const out = buildSamplePipelineOutput();
    await expect(
      saveDraftToWhipleash(
        {
          target: { mode: 'new', title: 'Empty Format', folderId: null },
          includeGp: false,
          includeText: false,
          draft: out.draft,
          scoreNotation: out.scoreNotation,
          asciiTab: out.asciiTab,
          sourceFileName: 'riff-demo.m4a',
        },
        { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
      ),
    ).rejects.toThrow(/Select at least one format/i);
  });

  it('generates separated -guitar/-bass export names and persists multi-track Guitar + Bass as strictly separate ScoreBlock and TabBlock elements', async () => {
    expect(buildDraftExportBaseName('band-mix.wav')).toBe('band-mix-draft');
    expect(buildDraftExportBaseName('band-mix.wav', { instrumentSuffix: 'guitar' })).toBe(
      'band-mix-guitar',
    );
    expect(buildDraftExportBaseName('band-mix.wav', { instrumentSuffix: 'bass' })).toBe(
      'band-mix-bass',
    );

    const guitarOut = buildSamplePipelineOutput();
    const bassRaw: RawTranscriptionResult = {
      engineId: 'test',
      backendUsed: 'wasm',
      durationSec: 2.0,
      elapsedMs: 10,
      beats: {
        beatsSec: [0, 0.54, 1.08, 1.62],
        downbeatsSec: [0],
        estimatedBpm: 111,
        confidence: 0.9,
      },
      notes: [
        { startSec: 0.0, endSec: 0.45, midiPitch: 33, confidence: 0.95 },
        { startSec: 0.54, endSec: 1.0, midiPitch: 38, confidence: 0.92 },
      ],
    };
    const bassOut = buildDraftTabFromRaw(bassRaw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Band Mix',
      bpm: 111,
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      meter: '4/4',
      capo: 0,
    });

    expect(
      formatAutoFillMetadataSummary(guitarOut.draft, [guitarOut.draft, bassOut.draft]),
    ).toBe('111 BPM · Guitar & Bass · 4/4');

    const res = await saveDraftToWhipleash(
      {
        target: { mode: 'new', title: 'Band Mix', folderId: null },
        includeGp: true,
        includeText: true,
        draft: guitarOut.draft,
        scoreNotation: guitarOut.scoreNotation,
        asciiTab: guitarOut.asciiTab,
        tracks: [
          {
            instrument: 'guitar-6',
            draft: guitarOut.draft,
            scoreNotation: guitarOut.scoreNotation,
            asciiTab: guitarOut.asciiTab,
          },
          {
            instrument: 'bass-4',
            draft: bassOut.draft,
            scoreNotation: bassOut.scoreNotation,
            asciiTab: bassOut.asciiTab,
          },
        ],
        isMultiTrack: true,
        sourceFileName: 'band-mix.wav',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true, now: () => 77777 },
    );

    expect(res.savedInstruments).toEqual(['guitar-6', 'bass-4']);
    expect(res.gpMediaIds).toHaveLength(2);
    expect(res.gpMediaIds![0]).not.toBe(res.gpMediaIds![1]);
    expect(res.addedBlocks).toHaveLength(4);

    const savedSong = await db.songs.get(res.songId);
    expect(savedSong).toBeDefined();
    expect(savedSong!.metadata).toEqual({
      bpm: 111,
      instrument: 'Guitar & Bass',
      timeSignature: '4/4',
    });

    // Strictly separate blocks: Guitar Score, Guitar Tab, Bass Score, Bass Tab (never merged)
    expect(savedSong!.blocks).toHaveLength(4);
    const [b0, b1, b2, b3] = savedSong!.blocks;
    expect(isScoreBlock(b0) && b0.title === 'Guitar' && b0.fileName === 'band-mix-guitar.gp').toBe(
      true,
    );
    expect(isTabBlock(b1) && b1.title === 'Guitar (Tab)').toBe(true);
    expect(isScoreBlock(b2) && b2.title === 'Bass' && b2.fileName === 'band-mix-bass.gp').toBe(
      true,
    );
    expect(isTabBlock(b3) && b3.title === 'Bass (Tab)').toBe(true);

    for (const blk of savedSong!.blocks) {
      expect(validateSongBlock(blk)).toEqual(blk);
    }

    expect(await db.mediaMeta.count()).toBe(2);
    expect(await db.mediaBlobs.count()).toBe(2);

    // Rejects saving when 0 tracks are selected
    await expect(
      saveDraftToWhipleash(
        {
          target: { mode: 'new', title: 'No Tracks', folderId: null },
          includeGp: true,
          includeText: false,
          draft: guitarOut.draft,
          scoreNotation: guitarOut.scoreNotation,
          asciiTab: guitarOut.asciiTab,
          tracks: [],
          isMultiTrack: true,
          sourceFileName: 'band-mix.wav',
        },
        { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
      ),
    ).rejects.toThrow(/Select at least one track/i);
  });

  it('persists Vocals (-vocals.gp ScoreBlock only) and Drums (-drums.gp + -drums.txt) cleanly without guitar tuning metadata', async () => {
    expect(buildDraftExportBaseName('song-demo.wav', { instrumentSuffix: 'vocals' })).toBe(
      'song-demo-vocals',
    );
    expect(buildDraftExportBaseName('song-demo.wav', { instrumentSuffix: 'drums' })).toBe(
      'song-demo-drums',
    );

    const steadyBeats = {
      beatsSec: [0, 0.5, 1.0, 1.5],
      downbeatsSec: [0],
      estimatedBpm: 120,
      confidence: 0.92,
    };

    const vocalOut = buildDraftTabFromRaw(
      {
        engineId: 'game_small+beat_this_final0+chords_lvc',
        backendUsed: 'wasm',
        durationSec: 2.0,
        elapsedMs: 10,
        beats: steadyBeats,
        notes: [
          { startSec: 0.0, endSec: 0.5, midiPitch: 64, confidence: 0.9 },
          { startSec: 0.5, endSec: 1.0, midiPitch: 67, confidence: 0.9 },
        ],
        chords: [{ startSec: 0.0, endSec: 2.0, label: 'C' }],
      },
      {
        ...DEFAULT_MUSICAL_SETTINGS,
        instrument: 'vocals',
        vocalClef: 'treble-8vb',
        bpm: 120,
      },
    );
    expect(formatAutoFillMetadataSummary(vocalOut.draft)).toContain('120 BPM · Vocals · Treble 8vb');

    const vocalSave = await saveDraftToWhipleash(
      {
        target: { mode: 'new', title: 'Vocal Take', folderId: null },
        includeGp: true,
        includeText: true, // Vocals has empty asciiTab -> must NOT emit an empty TabBlock
        draft: vocalOut.draft,
        scoreNotation: vocalOut.scoreNotation,
        asciiTab: vocalOut.asciiTab,
        sourceFileName: 'vocal-take.wav',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
    );
    const vocalSong = await db.songs.get(vocalSave.songId);
    expect(vocalSong!.metadata.tuning).toBeUndefined();
    expect(vocalSong!.metadata.instrument).toBe('Vocals');
    expect(vocalSong!.blocks).toHaveLength(1);
    expect(
      isScoreBlock(vocalSong!.blocks[0]) && vocalSong!.blocks[0].fileName === 'vocal-take-vocals.gp',
    ).toBe(true);

    const drumOut = buildDraftTabFromRaw(
      {
        engineId: 'adtof_drums+beat_this_final0',
        backendUsed: 'wasm',
        durationSec: 2.0,
        elapsedMs: 10,
        beats: steadyBeats,
        notes: [
          { startSec: 0.0, endSec: 0.1, midiPitch: 36, confidence: 0.95, drumPiece: 'kick' },
          { startSec: 0.5, endSec: 0.6, midiPitch: 38, confidence: 0.92, drumPiece: 'snare' },
        ],
      },
      {
        ...DEFAULT_MUSICAL_SETTINGS,
        instrument: 'drums',
        bpm: 120,
      },
    );
    expect(formatAutoFillMetadataSummary(drumOut.draft)).toBe('120 BPM · Drums · 4/4');

    const drumSave = await saveDraftToWhipleash(
      {
        target: { mode: 'new', title: 'Drum Groove', folderId: null },
        includeGp: true,
        includeText: true,
        draft: drumOut.draft,
        scoreNotation: drumOut.scoreNotation,
        asciiTab: drumOut.asciiTab,
        sourceFileName: 'drum-groove.wav',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
    );
    const drumSong = await db.songs.get(drumSave.songId);
    expect(drumSong!.metadata.tuning).toBeUndefined();
    expect(drumSong!.metadata.key).toBeUndefined();
    expect(drumSong!.metadata.instrument).toBe('Drums');
    expect(drumSong!.blocks).toHaveLength(2);
    expect(
      isScoreBlock(drumSong!.blocks[0]) && drumSong!.blocks[0].fileName === 'drum-groove-drums.gp',
    ).toBe(true);
    expect(isTabBlock(drumSong!.blocks[1]) && drumSong!.blocks[1].content.includes('BD|')).toBe(
      true,
    );
    expect(drumSong!.blocks[0].instruments).toEqual(['drums']);
    expect(drumSong!.blocks[1].instruments).toEqual(['drums']);
  });

  it('auto-tags SongBlock.instruments across all 8 instruments (3D1), saves ChordsBlock (2B1), and supports cloud-connected Keep on this device only (5B1)', async () => {
    expect(mapTranscribeInstrumentToRoleId('guitar-6')).toBe('lead-guitar');
    expect(mapTranscribeInstrumentToRoleId('guitar-6', 'rhythm-guitar')).toBe('rhythm-guitar');
    expect(mapTranscribeInstrumentToRoleId('guitar-7', 'rhythm-guitar')).toBe('rhythm-guitar');
    expect(mapTranscribeInstrumentToRoleId('bass-4')).toBe('bass');
    expect(mapTranscribeInstrumentToRoleId('bass-5')).toBe('bass');
    expect(mapTranscribeInstrumentToRoleId('drums')).toBe('drums');
    expect(mapTranscribeInstrumentToRoleId('piano')).toBe('keys');
    expect(mapTranscribeInstrumentToRoleId('vocals')).toBe('vocals');
    expect(mapTranscribeInstrumentToRoleId('ukulele')).toBe('ukulele');

    // No cloud sync connected initially
    const targetsOffline = await loadWhipleashSaveTargets(db);
    expect(targetsOffline.hasCloudSyncConnected).toBe(false);

    // Connect a cloud provider in syncKV
    await setSyncKV('activeConnection', { provider: 'dropbox', accountId: 'acc-1' }, db);
    const targetsConnected = await loadWhipleashSaveTargets(db);
    expect(targetsConnected.hasCloudSyncConnected).toBe(true);

    const chordedRaw: RawTranscriptionResult = {
      engineId: 'test',
      backendUsed: 'wasm',
      durationSec: 4.0,
      elapsedMs: 12,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0.0, endSec: 0.5, midiPitch: 45, confidence: 0.95 },
        { startSec: 2.0, endSec: 2.5, midiPitch: 52, confidence: 0.92 },
      ],
      chords: [
        { startSec: 0.0, endSec: 2.0, label: 'Bm7' },
        { startSec: 2.0, endSec: 4.0, label: 'D/F#' },
      ],
    };
    const out = buildDraftTabFromRaw(chordedRaw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'guitar-6',
      bpm: 120,
    });

    const saved = await saveDraftToWhipleash(
      {
        target: { mode: 'new', title: 'Local Riff Idea', folderId: null, localOnly: true },
        includeGp: true,
        includeText: true,
        includeChords: true,
        guitarRole: 'rhythm-guitar',
        draft: out.draft,
        scoreNotation: out.scoreNotation,
        asciiTab: out.asciiTab,
        sourceFileName: 'local-riff.m4a',
      },
      { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
    );

    const song = await db.songs.get(saved.songId);
    expect(song).toBeDefined();
    expect(song!.blocks).toHaveLength(3);
    expect(isScoreBlock(song!.blocks[0])).toBe(true);
    expect(isTabBlock(song!.blocks[1])).toBe(true);
    expect(isChordsBlock(song!.blocks[2])).toBe(true);

    // Every saved block is auto-tagged with Rhythm Guitar and passes validateSongBlock
    for (const blk of song!.blocks) {
      expect(blk.instruments).toEqual(['rhythm-guitar']);
      expect(validateSongBlock(blk)).not.toBeNull();
    }

    // ChordsBlock stores canonical B/D/F# pitches
    const chordsBlk = song!.blocks[2];
    expect(isChordsBlock(chordsBlk)).toBe(true);
    if (isChordsBlock(chordsBlk)) {
      const chords = chordsBlk.sections[0].items.filter((i) => i.kind === 'chord');
      expect(chords.map((c) => `${c.root}${c.suffix}${c.bass ? `/${c.bass}` : ''}`)).toEqual([
        'Bm7',
        'D/F#',
      ]);
    }

    // Keep on this device only appended songId atomically into syncKV.localOnlySongIds
    const localOnlyIds = await getSyncKV('localOnlySongIds', db);
    expect(localOnlyIds).toEqual([saved.songId]);
  });
});
