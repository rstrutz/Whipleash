import type { WhipleashDB } from '../db';
import {
  INSTRUMENT_ROLE_IDS,
  type ChordsBlock,
  type Folder,
  type InstrumentRoleId,
  type KnownSongBlock,
  type MediaBlobRecord,
  type MediaMeta,
  type ScoreBlock,
  type Song,
  type SongMetadata,
  type TabBlock,
} from '../db/schema';
import { parseSyncKVValue, serializeSyncKVValue } from '../db/syncKV';
import { normalizeLocalOnlySongIds } from '../sync/localOnlySongs';
import type { AlphaTabModule } from '../utils/alphaTabLoader';
import { buildChordsBlockSections, hasDetectedChords } from './chordExport';
import type { DraftTabDocument } from './draftDocument';
import {
  buildDraftExportBaseName,
  cleanSongTitleFromFileName,
  exportNotationToGp7Binary,
} from './exportDraft';
import {
  isBassInstrument,
  isFrettedInstrument,
  isGuitarInstrument,
  supportsCapo,
  type TranscribeInstrument,
} from './tunings';
import { getInstrumentExportSuffix, getTrackShortName } from './workbenchLogic';

export type GuitarInstrumentRole = 'lead-guitar' | 'rhythm-guitar';

/**
 * Maps any of the 8 Audio-to-Tab instruments onto Whipleash's frozen V2 `InstrumentRoleId`.
 * Guitar (6/7) defaults to `'lead-guitar'` unless `'rhythm-guitar'` is selected in `Add to Whipleash`.
 */
export function mapTranscribeInstrumentToRoleId(
  instrument: TranscribeInstrument,
  guitarRole: GuitarInstrumentRole = 'lead-guitar',
): InstrumentRoleId {
  if (isGuitarInstrument(instrument)) {
    return guitarRole;
  }
  if (isBassInstrument(instrument)) {
    return 'bass';
  }
  switch (instrument) {
    case 'drums':
      return 'drums';
    case 'piano':
      return 'keys';
    case 'vocals':
      return 'vocals';
    case 'ukulele':
      return 'ukulele';
  }
}

export interface SaveTargetSongSummary {
  id: string;
  title: string;
  artist?: string;
  folderId: string | null;
  updatedAt: number;
}

export interface SaveTargetFolderSummary {
  id: string;
  name: string;
  sortOrder: number;
}

export interface WhipleashSaveTargets {
  songs: SaveTargetSongSummary[];
  folders: SaveTargetFolderSummary[];
  hasCloudSyncConnected: boolean;
}

export type SaveDraftTarget =
  | { mode: 'existing'; songId: string }
  | { mode: 'new'; title: string; folderId: string | null; localOnly?: boolean };

export interface SaveTrackPayload {
  instrument: TranscribeInstrument;
  draft: DraftTabDocument;
  scoreNotation: string;
  asciiTab: string;
}

export interface SaveDraftToWhipleashRequest {
  target: SaveDraftTarget;
  includeGp: boolean;
  includeText: boolean;
  includeChords?: boolean;
  /** Role tag stamped onto Guitar (6/7) blocks (default `'lead-guitar'`). */
  guitarRole?: GuitarInstrumentRole;
  draft: DraftTabDocument;
  scoreNotation: string;
  asciiTab: string;
  sourceFileName: string;
  /** Optional multi-track payloads (each saved as strictly separate ScoreBlock / TabBlock items). */
  tracks?: SaveTrackPayload[];
  /** True when saving from a multi-track session so tracks always receive explicit Guitar/Bass titles and filenames. */
  isMultiTrack?: boolean;
}

export interface SaveDraftToWhipleashResult {
  songId: string;
  songTitle: string;
  createdNewSong: boolean;
  addedBlocks: KnownSongBlock[];
  gpMediaId?: string;
  gpMediaIds?: string[];
  savedInstruments: TranscribeInstrument[];
}

export interface SaveDraftDeps {
  database?: WhipleashDB;
  alphaTabEngine?: AlphaTabModule;
  skipSyncPush?: boolean;
  now?: () => number;
}

const GP_MIME_TYPE = 'application/x-guitar-pro';

/**
 * Maps a `DraftTabDocument`'s tuning selection onto Whipleash's canonical V2
 * `SongMetadata.tuning` strings (e.g. `E Std`, `Eb`, `Drop D`, `DADGAD`, `Open G`).
 */
export function mapDraftTuningToSongMetadata(
  draft: Pick<DraftTabDocument, 'tuningId' | 'tuningLabel' | 'shortTuningLowToHigh'>,
): string {
  switch (draft.tuningId) {
    case 'guitar-standard':
    case 'bass-standard':
      return 'E Std';
    case 'guitar-eb-standard':
    case 'bass-eb-standard':
      return 'Eb';
    case 'guitar-drop-d':
    case 'bass-drop-d':
      return 'Drop D';
    case 'guitar-dadgad':
      return 'DADGAD';
    case 'guitar-open-g':
      return 'Open G';
    case 'guitar7-standard':
    case 'bass5-standard':
      return 'B Std';
    case 'guitar7-drop-a':
    case 'bass5-drop-a':
      return 'Drop A';
    case 'ukulele-high-g':
      return 'High-G';
    case 'ukulele-low-g':
      return 'Low-G';
    case 'ukulele-baritone':
      return 'Baritone';
    case 'custom':
    default:
      return draft.shortTuningLowToHigh || draft.tuningLabel;
  }
}

function formatMultiTrackInstrumentMetadataLabel(
  allSelectedTracks?: readonly Pick<DraftTabDocument, 'instrument'>[],
): string | null {
  if (!allSelectedTracks || allSelectedTracks.length < 2) return null;
  const uniqueNames = Array.from(
    new Set(allSelectedTracks.map((t) => getTrackShortName(t.instrument))),
  );
  if (uniqueNames.length < 2) return null;
  return uniqueNames.join(' & ');
}

export function buildSongMetadataFromDraft(
  draft: Pick<
    DraftTabDocument,
    | 'bpm'
    | 'instrument'
    | 'tuningId'
    | 'tuningLabel'
    | 'shortTuningLowToHigh'
    | 'meter'
    | 'capo'
    | 'keySignature'
  >,
  allSelectedTracks?: readonly Pick<DraftTabDocument, 'instrument' | 'keySignature'>[],
): SongMetadata {
  const bpm = Math.max(30, Math.min(300, Math.round(draft.bpm)));
  const multiLabel = formatMultiTrackInstrumentMetadataLabel(allSelectedTracks);

  if (multiLabel) {
    const metadata: SongMetadata = {
      bpm,
      instrument: multiLabel,
      timeSignature: draft.meter,
    };
    const sharedKey =
      draft.keySignature ??
      allSelectedTracks?.find((t) => Boolean(t.keySignature))?.keySignature ??
      null;
    if (sharedKey) {
      metadata.key = sharedKey;
    }
    return metadata;
  }

  const metadata: SongMetadata = {
    bpm,
    instrument: getTrackShortName(draft.instrument),
    timeSignature: draft.meter,
  };
  if (isFrettedInstrument(draft.instrument)) {
    metadata.tuning = mapDraftTuningToSongMetadata(draft);
  }
  if (draft.keySignature) {
    metadata.key = draft.keySignature;
  }
  if (supportsCapo(draft.instrument) && draft.capo > 0) {
    metadata.capo = Math.min(15, Math.round(draft.capo));
  }
  return metadata;
}

/**
 * Single passive metadata line shown in the `Create new song` modal tab:
 * - Single-track fretted: `111 BPM · Guitar · Standard` (plus `· Capo 2` if capo is active)
 * - Single-track vocals: `111 BPM · Vocals · Treble · Key C`
 * - Single-track drums: `111 BPM · Drums · 4/4`
 * - Multi-track: `120 BPM · Guitar & Bass · 4/4`
 */
export function formatAutoFillMetadataSummary(
  draft: Pick<
    DraftTabDocument,
    'bpm' | 'instrument' | 'tuningLabel' | 'capo' | 'meter' | 'keySignature' | 'vocalClef'
  >,
  allSelectedTracks?: readonly Pick<DraftTabDocument, 'instrument' | 'keySignature'>[],
): string {
  const multiLabel = formatMultiTrackInstrumentMetadataLabel(allSelectedTracks);
  if (multiLabel) {
    const parts = [`${Math.round(draft.bpm)} BPM`, multiLabel, draft.meter];
    const sharedKey =
      draft.keySignature ??
      allSelectedTracks?.find((t) => Boolean(t.keySignature))?.keySignature ??
      null;
    if (sharedKey) parts.push(`Key ${sharedKey}`);
    return parts.join(' · ');
  }

  const inst = getTrackShortName(draft.instrument);
  const parts = [`${Math.round(draft.bpm)} BPM`, inst];
  if (isFrettedInstrument(draft.instrument)) {
    parts.push(draft.tuningLabel);
    if (supportsCapo(draft.instrument) && draft.capo > 0) {
      parts.push(`Capo ${draft.capo}`);
    }
  } else if (draft.instrument === 'vocals') {
    parts.push(draft.vocalClef === 'treble-8vb' ? 'Treble 8vb' : 'Treble');
  } else {
    parts.push(draft.meter);
  }
  if (draft.keySignature) {
    parts.push(`Key ${draft.keySignature}`);
  }
  return parts.join(' · ');
}

async function resolveDatabase(injected?: WhipleashDB): Promise<WhipleashDB> {
  if (injected) return injected;
  const mod = await import('../db');
  return mod.db;
}

/**
 * Lazily opens WhipleashDB ONLY when the user clicks `Add to Whipleash`.
 * Reads active non-deleted, non-purged songs & folders in a one-shot query
 * (never seeds demo songs, never mounts WelcomeModal, holds zero live queries).
 */
export async function loadWhipleashSaveTargets(
  database?: WhipleashDB,
): Promise<WhipleashSaveTargets> {
  const db = await resolveDatabase(database);
  const [allSongs, allFolders, activeConnectionRow] = await Promise.all([
    db.songs.toArray(),
    db.folders.toArray(),
    db.syncKV.get('activeConnection'),
  ]);

  let hasCloudSyncConnected = false;
  if (activeConnectionRow) {
    const parsed = parseSyncKVValue('activeConnection', activeConnectionRow.value);
    hasCloudSyncConnected = Boolean(parsed && parsed.provider);
  }

  const songs: SaveTargetSongSummary[] = allSongs
    .filter((s): s is Song => s.deletedAt === null && s.purgedAt == null)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
    .map((s) => ({
      id: s.id,
      title: s.title,
      ...(s.metadata.artist ? { artist: s.metadata.artist } : {}),
      folderId: s.folderId,
      updatedAt: s.updatedAt,
    }));

  const folders: SaveTargetFolderSummary[] = allFolders
    .filter((f): f is Folder => f.deletedAt === null && f.purgedAt == null)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((f) => ({
      id: f.id,
      name: f.name,
      sortOrder: f.sortOrder,
    }));

  return { songs, folders, hasCloudSyncConnected };
}

async function precheckQuotaIfAvailable(requiredBytes: number, fileName: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return;
  }
  try {
    const estimate = await navigator.storage.estimate();
    if (
      typeof estimate.quota === 'number' &&
      Number.isFinite(estimate.quota) &&
      estimate.quota > 0 &&
      typeof estimate.usage === 'number' &&
      Number.isFinite(estimate.usage)
    ) {
      const remaining = Math.max(0, estimate.quota - estimate.usage);
      if (requiredBytes > remaining) {
        throw new Error(
          `Not enough space left on this device to save "${fileName}". Free up space and try again.`,
        );
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Not enough space left on this device')) {
      throw err;
    }
  }
}

// Coalesced fire-and-forget post-save sync push when cloud sync is connected
let syncPushInFlight = false;
let syncPushQueued = false;

async function triggerCoalescedCloudSyncPush(db: WhipleashDB): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  try {
    const row = await db.syncKV.get('activeConnection');
    if (!row) return;
    const parsed = JSON.parse(row.value) as { provider?: string } | null;
    if (!parsed || !parsed.provider) return;
  } catch {
    return;
  }

  if (syncPushInFlight) {
    syncPushQueued = true;
    return;
  }

  syncPushInFlight = true;
  try {
    const { runSync } = await import('../sync/syncRunner');
    await runSync({ database: db, skipInboxIngest: true });
  } catch {
    // Cloud sync errors never fail or roll back a local save
  } finally {
    syncPushInFlight = false;
    if (syncPushQueued) {
      syncPushQueued = false;
      void triggerCoalescedCloudSyncPush(db);
    }
  }
}

/**
 * Persists checked `.gp` (`ScoreBlock` + immutable `mediaMeta`/`mediaBlobs` `ArrayBuffer`)
 * and/or editable ASCII `TabBlock` into a new or existing Whipleash song in ONE single
 * atomic Dexie transaction (top-of-stack insertion, `localDirty: 1`, `hasUserEdited: true`),
 * followed by a coalesced cloud sync push if connected.
 */
export async function saveDraftToWhipleash(
  request: SaveDraftToWhipleashRequest,
  deps: SaveDraftDeps = {},
): Promise<SaveDraftToWhipleashResult> {
  const includeChords = Boolean(request.includeChords);
  if (!request.includeGp && !request.includeText && !includeChords) {
    throw new Error('Select at least one format to save.');
  }

  const guitarRole: GuitarInstrumentRole = request.guitarRole ?? 'lead-guitar';

  const trackPayloads: SaveTrackPayload[] = request.tracks
    ? request.tracks
    : [
        {
          instrument: request.draft.instrument,
          draft: request.draft,
          scoreNotation: request.scoreNotation,
          asciiTab: request.asciiTab,
        },
      ];

  if (trackPayloads.length === 0) {
    throw new Error('Select at least one track to save.');
  }

  const isMultiTrack = Boolean(request.isMultiTrack || trackPayloads.length > 1);
  const clipLabel = cleanSongTitleFromFileName(request.sourceFileName);

  // 1. Generate separate `.gp` binary per selected track & pre-check total storage quota BEFORE opening Dexie transaction
  const preparedTracks: Array<{
    payload: SaveTrackPayload;
    gpFileName: string;
    gpBuffer: ArrayBuffer | null;
    scoreTitle: string;
    tabTitle: string;
    roleId: InstrumentRoleId;
  }> = [];

  let totalRequiredBytes = 0;
  for (const tp of trackPayloads) {
    const instSuffix = getInstrumentExportSuffix(tp.instrument);
    const instLabel = getTrackShortName(tp.instrument);
    const includeExplicitSuffix =
      isMultiTrack ||
      tp.instrument === 'piano' ||
      tp.instrument === 'vocals' ||
      tp.instrument === 'drums';
    const baseName = buildDraftExportBaseName(
      request.sourceFileName,
      includeExplicitSuffix ? { instrumentSuffix: instSuffix } : undefined,
    );
    const gpFileName = `${baseName}.gp`;
    let gpBuffer: ArrayBuffer | null = null;
    if (request.includeGp) {
      const exported = await exportNotationToGp7Binary(tp.scoreNotation, deps.alphaTabEngine);
      gpBuffer = exported.buffer;
      totalRequiredBytes += gpBuffer.byteLength;
    }

    const scoreTitle = isMultiTrack ? instLabel : gpFileName;
    const tabTitle = isMultiTrack
      ? `${instLabel} (Tab)`
      : request.target.mode === 'existing'
        ? `${clipLabel} (Tab)`
        : 'Draft Tab';

    preparedTracks.push({
      payload: tp,
      gpFileName,
      gpBuffer,
      scoreTitle,
      tabTitle,
      roleId: mapTranscribeInstrumentToRoleId(tp.instrument, guitarRole),
    });
  }

  if (totalRequiredBytes > 0) {
    await precheckQuotaIfAvailable(totalRequiredBytes, preparedTracks[0].gpFileName);
  }

  const db = await resolveDatabase(deps.database);
  const now = (deps.now ?? (() => Date.now()))();

  const addedBlocks: KnownSongBlock[] = [];
  const gpMediaMetas: MediaMeta[] = [];
  const gpMediaBlobs: MediaBlobRecord[] = [];

  for (const item of preparedTracks) {
    if (request.includeGp && item.gpBuffer) {
      const mediaId = crypto.randomUUID();
      gpMediaMetas.push({
        mediaId,
        name: item.gpFileName,
        mimeType: GP_MIME_TYPE,
        size: item.gpBuffer.byteLength,
        syncStatus: 'local-only',
      });
      gpMediaBlobs.push({
        mediaId,
        data: item.gpBuffer,
      });
      const scoreBlock: ScoreBlock = {
        id: crypto.randomUUID(),
        type: 'score',
        title: item.scoreTitle,
        mediaId,
        fileName: item.gpFileName,
        instruments: [item.roleId],
      };
      addedBlocks.push(scoreBlock);
    }

    if (request.includeText && item.payload.asciiTab.trim().length > 0) {
      const tabBlock: TabBlock = {
        id: crypto.randomUUID(),
        type: 'tab',
        title: item.tabTitle,
        content: item.payload.asciiTab,
        instruments: [item.roleId],
      };
      addedBlocks.push(tabBlock);
    }
  }

  if (includeChords) {
    const chordSource = preparedTracks.find(
      (item) => item.payload.instrument !== 'drums' && hasDetectedChords(item.payload.draft),
    );
    if (chordSource) {
      const sections = buildChordsBlockSections(chordSource.payload.draft);
      if (sections.length > 0) {
        const harmonicRoleSet = new Set<InstrumentRoleId>();
        for (const item of preparedTracks) {
          if (item.payload.instrument !== 'drums') {
            harmonicRoleSet.add(item.roleId);
          }
        }
        const chordInstruments = INSTRUMENT_ROLE_IDS.filter((id) => harmonicRoleSet.has(id));
        const chordsBlock: ChordsBlock = {
          id: crypto.randomUUID(),
          type: 'chords',
          title: request.target.mode === 'existing' ? `${clipLabel} (Chords)` : 'Chord Progression',
          sections,
          ...(chordInstruments.length > 0 ? { instruments: chordInstruments } : {}),
        };
        addedBlocks.push(chordsBlock);
      }
    }
  }

  if (addedBlocks.length === 0) {
    throw new Error('Select Interactive score (.gp) to save this track.');
  }

  let savedSongId = '';
  let savedSongTitle = '';
  const createdNewSong = request.target.mode === 'new';
  const keepLocalOnly = request.target.mode === 'new' && request.target.localOnly === true;

  // 2. Single atomic Dexie rw transaction across songs + mediaMeta + mediaBlobs + syncKV
  await db.transaction(
    'rw',
    [db.songs, db.mediaMeta, db.mediaBlobs, db.syncKV],
    async () => {
      for (let i = 0; i < gpMediaMetas.length; i += 1) {
        await db.mediaMeta.add(gpMediaMetas[i]);
        await db.mediaBlobs.add(gpMediaBlobs[i]);
      }

      if (request.target.mode === 'existing') {
        const song = await db.songs.get(request.target.songId);
        if (!song || song.deletedAt !== null || song.purgedAt != null) {
          throw new Error('Selected song could not be found.');
        }

        // Top-of-Stack Insertion: prepend new blocks at index 0
        await db.songs.update(song.id, {
          blocks: [...addedBlocks, ...song.blocks],
          updatedAt: now,
          localDirty: 1,
        });
        savedSongId = song.id;
        savedSongTitle = song.title;
      } else {
        const title = request.target.title.trim();
        if (!title) {
          throw new Error('Song title is required.');
        }

        const primaryDraft = trackPayloads[0].draft;
        const newSong: Song = {
          id: crypto.randomUUID(),
          folderId: request.target.folderId,
          title,
          metadata: buildSongMetadataFromDraft(
            primaryDraft,
            trackPayloads.map((tp) => tp.draft),
          ),
          blocks: addedBlocks,
          tags: [],
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        };
        await db.songs.add(newSong);
        savedSongId = newSong.id;
        savedSongTitle = newSong.title;

        if (keepLocalOnly) {
          const existingLocalOnlyRow = await db.syncKV.get('localOnlySongIds');
          const currentLocalOnly = normalizeLocalOnlySongIds(
            parseSyncKVValue('localOnlySongIds', existingLocalOnlyRow?.value),
          );
          const nextLocalOnly = normalizeLocalOnlySongIds([...currentLocalOnly, newSong.id]);
          await db.syncKV.put({
            key: 'localOnlySongIds',
            value: serializeSyncKVValue<'localOnlySongIds'>(nextLocalOnly),
          });
        }
      }

      await db.syncKV.put({
        key: 'hasUserEdited',
        value: JSON.stringify(true),
      });
    },
  );

  // 3. Fire-and-forget coalesced cloud sync push when cloud sync is connected (skipped for local-only new songs)
  if (!deps.skipSyncPush && !keepLocalOnly) {
    void triggerCoalescedCloudSyncPush(db);
  }

  const gpMediaIds = gpMediaMetas.map((m) => m.mediaId);
  return {
    songId: savedSongId,
    songTitle: savedSongTitle,
    createdNewSong,
    addedBlocks,
    ...(gpMediaIds[0] ? { gpMediaId: gpMediaIds[0] } : {}),
    ...(gpMediaIds.length > 0 ? { gpMediaIds } : {}),
    savedInstruments: trackPayloads.map((tp) => tp.instrument),
  };
}
