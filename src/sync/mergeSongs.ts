import type { EpochMs, Folder, Setlist, Song } from '../db/schema';
import type { SyncConflictItem } from './mergeFolders';
import { toRemoteSongDTO, type RemoteSongDTO } from './validators';

export interface MergeSongOptions {
  now?: EpochMs;
  createId?: () => string;
  isLocalOnly?: boolean;
}

export interface SongMergeDecision {
  localToPut: Song[];
  uploadOriginal?: RemoteSongDTO;
  uploadConflictCopy?: RemoteSongDTO;
  conflict?: SyncConflictItem;
  nextIndexEntries: Array<{ songId: string; updatedAt: EpochMs }>;
}

/**
 * Produces a compact ~120-byte tombstone stub for purged songs, stripping
 * `blocks`, `tags`, `metadata`, `coverMediaId`, `previousFolderId`, and `isSample`
 * so purged songs can never resurrect as zombies.
 */
export function toPurgedSongStub(
  song: Pick<Song, 'id' | 'updatedAt' | 'deletedAt' | 'purgedAt'>,
  fallbackNow: EpochMs = Date.now(),
): RemoteSongDTO {
  const purgedAt = song.purgedAt ?? fallbackNow;
  return {
    id: song.id,
    folderId: null,
    title: '',
    metadata: {},
    blocks: [],
    tags: [],
    updatedAt: song.updatedAt,
    deletedAt: song.deletedAt ?? purgedAt,
    purgedAt,
  };
}

/**
 * Returns true iff the local library consists solely of untouched
 * sample records (`isSample === true` & `localDirty === 0`) and the user has
 * never edited the library (`!hasUserEdited`).
 */
export function isUntouchedSampleLibrary(
  folders: Folder[],
  songs: Song[],
  setlists: Setlist[],
  hasUserEdited: boolean | undefined,
): boolean {
  if (hasUserEdited === true) return false;
  const totalCount = folders.length + songs.length + setlists.length;
  if (totalCount === 0) return false;

  const allFoldersUntouchedSample = folders.every(
    (f) => f.isSample === true && f.localDirty === 0,
  );
  const allSongsUntouchedSample = songs.every(
    (s) => s.isSample === true && s.localDirty === 0,
  );
  const allSetlistsUntouchedSample = setlists.every(
    (s) => s.isSample === true && s.localDirty === 0,
  );

  return allFoldersUntouchedSample && allSongsUntouchedSample && allSetlistsUntouchedSample;
}

/**
 * Pure, deterministic 3-way song merge with two-state `purgedAt` tombstone handling:
 * - Remote `purgedAt != null`: if local was edited after (`>`) remote `deletedAt`
 *   (`local.updatedAt > remote.deletedAt && !local.deletedAt`), preserve local edits as a
 *   Conflict Copy while writing the minimal purged stub on the original ID. Otherwise
 *   `purgedAt` wins cleanly with zero zombie resurrection.
 * - Symmetrically preserves remote edits made after local `deletedAt` when local was purged.
 * - Preserves 3-way Conflict Copy creation on concurrent edits to non-purged songs.
 */
export function mergeSingleSong(
  local: Song | undefined,
  remote: RemoteSongDTO | undefined,
  baseUpdatedAt: EpochMs | null,
  options: MergeSongOptions = {},
): SongMergeDecision {
  const now = options.now ?? Date.now();
  const createId = options.createId ?? (() => crypto.randomUUID());

  // 0. Per-song device-local exclusion: never overwrite locally or upload to cloud
  if (options.isLocalOnly) {
    return { localToPut: [], nextIndexEntries: [] };
  }

  // 1. Remote only
  if (remote && !local) {
    const normalized =
      remote.purgedAt != null ? toPurgedSongStub(remote, now) : toRemoteSongDTO(remote);
    return {
      localToPut: [{ ...normalized, localDirty: 0 }],
      nextIndexEntries: [{ songId: normalized.id, updatedAt: normalized.updatedAt }],
    };
  }

  // 2. Local only
  if (local && !remote) {
    const normalized =
      local.purgedAt != null ? toPurgedSongStub(local, now) : toRemoteSongDTO(local);
    return {
      localToPut: [{ ...normalized, localDirty: 0 }],
      uploadOriginal: normalized,
      nextIndexEntries: [{ songId: normalized.id, updatedAt: normalized.updatedAt }],
    };
  }

  if (!local || !remote) {
    return { localToPut: [], nextIndexEntries: [] };
  }

  const remotePurged = remote.purgedAt != null;
  const localPurged = local.purgedAt != null;

  // 3a. Both purged
  if (remotePurged && localPurged) {
    const winner = local.updatedAt > remote.updatedAt ? local : remote;
    const stub = toPurgedSongStub(winner, now);
    return {
      localToPut: [{ ...stub, localDirty: 0 }],
      ...(local.updatedAt > remote.updatedAt ? { uploadOriginal: stub } : {}),
      nextIndexEntries: [{ songId: stub.id, updatedAt: stub.updatedAt }],
    };
  }

  // 3b. Remote purged, local not purged
  if (remotePurged) {
    const stub = toPurgedSongStub(remote, now);

    if (
      remote.deletedAt !== null &&
      local.updatedAt > remote.deletedAt &&
      local.deletedAt === null
    ) {
      const conflictId = createId();
      const conflictTitle = `${local.title} (Conflict Copy)`;
      const conflictBase: Song = {
        ...local,
        id: conflictId,
        title: conflictTitle,
        updatedAt: now,
        deletedAt: null,
        purgedAt: null,
        localDirty: 1,
      };
      const conflictDto = toRemoteSongDTO(conflictBase);

      return {
        localToPut: [
          { ...stub, localDirty: 0 },
          conflictBase,
        ],
        uploadConflictCopy: conflictDto,
        conflict: {
          kind: 'song',
          originalId: local.id,
          conflictId,
          originalTitle: local.title,
          conflictTitle,
        },
        nextIndexEntries: [
          { songId: stub.id, updatedAt: stub.updatedAt },
          { songId: conflictId, updatedAt: now },
        ],
      };
    }

    // Purged tombstone wins cleanly — strip down to minimal stub, zero resurrection
    return {
      localToPut: [{ ...stub, localDirty: 0 }],
      nextIndexEntries: [{ songId: stub.id, updatedAt: stub.updatedAt }],
    };
  }

  // 3c. Local purged, remote not purged
  if (localPurged) {
    const stub = toPurgedSongStub(local, now);

    if (
      local.deletedAt !== null &&
      remote.updatedAt > local.deletedAt &&
      remote.deletedAt === null
    ) {
      const conflictId = createId();
      const conflictTitle = `${remote.title} (Conflict Copy)`;
      const conflictBase: Song = {
        ...toRemoteSongDTO(remote),
        id: conflictId,
        title: conflictTitle,
        updatedAt: now,
        deletedAt: null,
        purgedAt: null,
        localDirty: 1,
      };
      const conflictDto = toRemoteSongDTO(conflictBase);

      return {
        localToPut: [
          { ...stub, localDirty: 0 },
          conflictBase,
        ],
        uploadOriginal: stub,
        uploadConflictCopy: conflictDto,
        conflict: {
          kind: 'song',
          originalId: local.id,
          conflictId,
          originalTitle: remote.title,
          conflictTitle,
        },
        nextIndexEntries: [
          { songId: stub.id, updatedAt: stub.updatedAt },
          { songId: conflictId, updatedAt: now },
        ],
      };
    }

    return {
      localToPut: [{ ...stub, localDirty: 0 }],
      uploadOriginal: stub,
      nextIndexEntries: [{ songId: stub.id, updatedAt: stub.updatedAt }],
    };
  }

  // 3d. Neither purged — standard 3-way merge
  const remoteDto = toRemoteSongDTO(remote);

  if (local.localDirty === 0) {
    const shouldWriteLocal =
      remoteDto.updatedAt > local.updatedAt ||
      remoteDto.deletedAt !== local.deletedAt ||
      remoteDto.updatedAt !== local.updatedAt;
    return {
      localToPut: shouldWriteLocal ? [{ ...remoteDto, localDirty: 0 }] : [],
      nextIndexEntries: [{ songId: remoteDto.id, updatedAt: remoteDto.updatedAt }],
    };
  }

  if (baseUpdatedAt !== null && remoteDto.updatedAt === baseUpdatedAt) {
    const localDto = toRemoteSongDTO(local);
    return {
      localToPut: [{ ...localDto, localDirty: 0 }],
      uploadOriginal: localDto,
      nextIndexEntries: [{ songId: localDto.id, updatedAt: localDto.updatedAt }],
    };
  }

  // True 3-way conflict: keep remote on original ID, preserve local as Conflict Copy
  const conflictId = createId();
  const conflictTitle = `${local.title} (Conflict Copy)`;
  const conflictBase: Song = {
    ...local,
    id: conflictId,
    title: conflictTitle,
    updatedAt: now,
    deletedAt: null,
    purgedAt: null,
    localDirty: 1,
  };
  const conflictDto = toRemoteSongDTO(conflictBase);

  return {
    localToPut: [
      { ...remoteDto, localDirty: 0 },
      conflictBase,
    ],
    uploadConflictCopy: conflictDto,
    conflict: {
      kind: 'song',
      originalId: local.id,
      conflictId,
      originalTitle: local.title,
      conflictTitle,
    },
    nextIndexEntries: [
      { songId: remoteDto.id, updatedAt: remoteDto.updatedAt },
      { songId: conflictId, updatedAt: now },
    ],
  };
}
