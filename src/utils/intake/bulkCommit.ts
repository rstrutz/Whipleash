import { db as defaultDb, type WhipleashDB } from '../../db';
import { sanitizeMetadata, normalizeTags } from '../../db/mutations/songs';
import { nextWalTimestamp } from '../../db/mutations/wal';
import type {
  Folder,
  MediaBlobRecord,
  MediaMeta,
  Song,
  SongMetadata,
} from '../../db/schema';
import { serializeSyncKVValue } from '../../db/syncKV';
import type { ProcessedCoverImage } from '../coverImage';
import {
  normalizeSongMatchKey,
  type SmartAttachCandidate,
} from './filenameGrouping';
import type { ParsedSongListItem } from './listParser';

export interface BulkSongDraftRow {
  id: string;
  included: boolean;
  title: string;
  artist: string;
  metadata: Partial<SongMetadata>;
  tags: string[];
  sameFolderMatches: SmartAttachCandidate[];
  otherFolderMatches: SmartAttachCandidate[];
  action: { mode: 'new' } | { mode: 'attach'; songId: string };
  preparedCover?: ProcessedCoverImage | null;
}

export interface CommitBulkSongsResult {
  createdSongIds: string[];
  updatedSongIds: string[];
  importedMediaCount: number;
}

function mergeBlankMetadata(
  base: SongMetadata,
  incoming: Partial<SongMetadata>,
): SongMetadata {
  const next: SongMetadata = { ...base };
  if (!next.artist && incoming.artist) next.artist = incoming.artist;
  if (!next.tuning && incoming.tuning) next.tuning = incoming.tuning;
  if (!next.key && incoming.key) next.key = incoming.key;
  if (next.bpm === undefined && incoming.bpm !== undefined) next.bpm = incoming.bpm;
  if (next.capo === undefined && incoming.capo !== undefined) next.capo = incoming.capo;
  if (!next.timeSignature && incoming.timeSignature) next.timeSignature = incoming.timeSignature;
  if (!next.instrument && incoming.instrument) next.instrument = incoming.instrument;
  if (!next.duration && incoming.duration) next.duration = incoming.duration;
  if (!next.startingNote && incoming.startingNote) next.startingNote = incoming.startingNote;
  if (!next.endingNote && incoming.endingNote) next.endingNote = incoming.endingNote;
  return sanitizeMetadata(next);
}

/**
 * Resolves Smart Attach candidates for parsed text/playlist song rows against active songs.
 */
export function buildBulkSongDrafts(
  parsedItems: ParsedSongListItem[],
  targetFolderId: string | null,
  existingSongs: Song[],
  folders: Folder[],
): BulkSongDraftRow[] {
  const folderNameById = new Map(folders.map((f) => [f.id, f.name]));
  const activeSongs = existingSongs.filter((s) => s.deletedAt === null && s.purgedAt == null);

  const songsByKey = new Map<string, Song[]>();
  for (const song of activeSongs) {
    const key = normalizeSongMatchKey(song.title);
    if (!key) continue;
    const arr = songsByKey.get(key) ?? [];
    arr.push(song);
    songsByKey.set(key, arr);
  }

  return parsedItems.map((item) => {
    const titleKey = normalizeSongMatchKey(item.title);
    const artistKey = item.artist ? normalizeSongMatchKey(item.artist) : '';
    const candidates = titleKey ? (songsByKey.get(titleKey) ?? []) : [];

    const sameFolderMatches: SmartAttachCandidate[] = [];
    const otherFolderMatches: SmartAttachCandidate[] = [];

    for (const song of candidates) {
      if (artistKey && song.metadata.artist) {
        const songArtistKey = normalizeSongMatchKey(song.metadata.artist);
        if (songArtistKey && songArtistKey !== artistKey) continue;
      }
      const inTarget = (song.folderId ?? null) === (targetFolderId ?? null);
      const entry: SmartAttachCandidate = {
        songId: song.id,
        title: song.title,
        artist: song.metadata.artist,
        folderId: song.folderId,
        folderName: song.folderId ? (folderNameById.get(song.folderId) ?? 'Folder') : 'Unfiled',
        inTargetFolder: inTarget,
      };
      if (inTarget) sameFolderMatches.push(entry);
      else otherFolderMatches.push(entry);
    }

    const action: BulkSongDraftRow['action'] =
      sameFolderMatches.length > 0
        ? { mode: 'attach', songId: sameFolderMatches[0].songId }
        : { mode: 'new' };

    return {
      id: item.id,
      included: true,
      title: item.title,
      artist: item.artist,
      metadata: item.metadata,
      tags: item.tags,
      sameFolderMatches,
      otherFolderMatches,
      action,
    };
  });
}

/**
 * Commits pasted/playlist song drafts (plus optional prepared <= 30 KB covers from
 * explicit opt-in Auto-Fill) in ONE single Dexie `rw` transaction.
 * Never overwrites existing manual fields when attaching to an existing song.
 */
export async function commitBulkSongDrafts(
  rows: BulkSongDraftRow[],
  options: {
    targetFolderId: string | null;
    database?: WhipleashDB;
  },
): Promise<CommitBulkSongsResult> {
  const database = options.database ?? defaultDb;
  const activeRows = rows.filter((r) => r.included && r.title.trim().length > 0);
  if (activeRows.length === 0) {
    return { createdSongIds: [], updatedSongIds: [], importedMediaCount: 0 };
  }

  const now = nextWalTimestamp();
  const createdSongIds: string[] = [];
  const updatedSongIds: string[] = [];
  const mediaMetasToAdd: MediaMeta[] = [];
  const mediaBlobsToAdd: MediaBlobRecord[] = [];

  await database.transaction(
    'rw',
    [database.songs, database.mediaMeta, database.mediaBlobs, database.syncKV],
    async () => {
      const songsToAdd: Song[] = [];

      for (const row of activeRows) {
        const incomingMeta: Partial<SongMetadata> = sanitizeMetadata({
          ...row.metadata,
          ...(row.artist.trim() ? { artist: row.artist.trim() } : {}),
        });

        if (row.action.mode === 'attach') {
          const existing = await database.songs.get(row.action.songId);
          if (existing && existing.deletedAt === null && existing.purgedAt == null) {
            const mergedMeta = mergeBlankMetadata(existing.metadata, incomingMeta);
            const mergedTags = normalizeTags([...existing.tags, ...row.tags]);
            let nextCoverId = existing.coverMediaId;

            if (!nextCoverId && row.preparedCover) {
              const coverId = crypto.randomUUID();
              mediaMetasToAdd.push({
                mediaId: coverId,
                name: row.preparedCover.fileName,
                mimeType: row.preparedCover.mimeType,
                size: row.preparedCover.size,
                syncStatus: 'local-only',
              });
              mediaBlobsToAdd.push({ mediaId: coverId, data: row.preparedCover.data });
              nextCoverId = coverId;
            }

            await database.songs.update(existing.id, {
              metadata: mergedMeta,
              tags: mergedTags,
              ...(nextCoverId ? { coverMediaId: nextCoverId } : {}),
              updatedAt: now,
              localDirty: 1,
            });
            updatedSongIds.push(existing.id);
            continue;
          }
        }

        let coverMediaId: string | undefined;
        if (row.preparedCover) {
          const coverId = crypto.randomUUID();
          mediaMetasToAdd.push({
            mediaId: coverId,
            name: row.preparedCover.fileName,
            mimeType: row.preparedCover.mimeType,
            size: row.preparedCover.size,
            syncStatus: 'local-only',
          });
          mediaBlobsToAdd.push({ mediaId: coverId, data: row.preparedCover.data });
          coverMediaId = coverId;
        }

        const songId = crypto.randomUUID();
        songsToAdd.push({
          id: songId,
          folderId: options.targetFolderId,
          title: row.title.trim(),
          metadata: sanitizeMetadata(incomingMeta),
          blocks: [],
          tags: normalizeTags(row.tags),
          ...(coverMediaId ? { coverMediaId } : {}),
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        });
        createdSongIds.push(songId);
      }

      if (mediaMetasToAdd.length > 0) {
        await database.mediaMeta.bulkAdd(mediaMetasToAdd);
      }
      if (mediaBlobsToAdd.length > 0) {
        await database.mediaBlobs.bulkAdd(mediaBlobsToAdd);
      }
      if (songsToAdd.length > 0) {
        await database.songs.bulkAdd(songsToAdd);
      }

      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  return {
    createdSongIds,
    updatedSongIds,
    importedMediaCount: mediaMetasToAdd.length,
  };
}
