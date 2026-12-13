import type { EpochMs, Folder } from '../db/schema';
import {
  normalizeFolderColor,
  normalizeFolderIcon,
  normalizeFolderSongBlueprint,
  toRemoteFolderDTO,
  type RemoteFolderDTO,
} from './validators';

export interface SyncConflictItem {
  kind: 'song' | 'setlist' | 'folder';
  originalId: string;
  conflictId: string;
  originalTitle: string;
  conflictTitle: string;
}

export interface MergeFoldersOptions {
  now?: EpochMs;
  createId?: () => string;
}

export interface MergeFoldersResult {
  mergedLocal: Folder[];
  mergedRemoteDTOs: RemoteFolderDTO[];
  updatedIndex: Record<string, EpochMs>;
  conflicts: SyncConflictItem[];
  needsUpload: boolean;
}

export function toPurgedFolderStub(
  folder: Pick<Folder, 'id' | 'updatedAt' | 'deletedAt' | 'purgedAt'>,
  fallbackNow: EpochMs = Date.now(),
): RemoteFolderDTO {
  const purgedAt = folder.purgedAt ?? fallbackNow;
  return {
    id: folder.id,
    name: '',
    sortOrder: 0,
    icon: 'folder',
    updatedAt: folder.updatedAt,
    deletedAt: folder.deletedAt ?? purgedAt,
    purgedAt,
  };
}

/**
 * Pure, deterministic folder merge supporting two-state `purgedAt` tombstones:
 * - If remote has `purgedAt != null`: if local was edited after (`>`) remote `deletedAt`
 *   (`local.updatedAt > remote.deletedAt && !local.deletedAt`), preserve local edits as a
 *   Conflict Copy; otherwise `purgedAt` wins cleanly as a minimal stub (zero zombie resurrection).
 * - Symmetrically handles local `purgedAt != null` against remote.
 * - Uses LWW (`updatedAt`) for non-purged folders.
 */
export function mergeFolders(
  localFolders: Folder[],
  remoteFolders: RemoteFolderDTO[],
  remoteFileExists: boolean,
  options: MergeFoldersOptions = {},
): MergeFoldersResult {
  const now = options.now ?? Date.now();
  const createId = options.createId ?? (() => crypto.randomUUID());

  const localMap = new Map(localFolders.map((f) => [f.id, f]));
  const remoteMap = new Map(remoteFolders.map((f) => [f.id, f]));
  const allIds = new Set([...localMap.keys(), ...remoteMap.keys()]);

  const mergedLocal: Folder[] = [];
  const mergedRemoteDTOs: RemoteFolderDTO[] = [];
  const updatedIndex: Record<string, EpochMs> = {};
  const conflicts: SyncConflictItem[] = [];
  let needsUpload = !remoteFileExists && localFolders.length > 0;

  for (const folderId of allIds) {
    const local = localMap.get(folderId);
    const remote = remoteMap.get(folderId);

    if (remote && !local) {
      const normalized =
        remote.purgedAt != null ? toPurgedFolderStub(remote, now) : toRemoteFolderDTO(remote);
      mergedLocal.push({ ...normalized, localDirty: 0 });
      mergedRemoteDTOs.push(normalized);
      updatedIndex[folderId] = normalized.updatedAt;
      continue;
    }

    if (local && !remote) {
      const normalized =
        local.purgedAt != null ? toPurgedFolderStub(local, now) : toRemoteFolderDTO(local);
      mergedLocal.push({ ...normalized, localDirty: 0 });
      mergedRemoteDTOs.push(normalized);
      updatedIndex[folderId] = normalized.updatedAt;
      needsUpload = true;
      continue;
    }

    if (local && remote) {
      const remotePurged = remote.purgedAt != null;
      const localPurged = local.purgedAt != null;

      if (remotePurged && localPurged) {
        const winner = local.updatedAt > remote.updatedAt ? local : remote;
        const stub = toPurgedFolderStub(winner, now);
        mergedLocal.push({ ...stub, localDirty: 0 });
        mergedRemoteDTOs.push(stub);
        updatedIndex[folderId] = stub.updatedAt;
        if (local.updatedAt > remote.updatedAt) {
          needsUpload = true;
        }
        continue;
      }

      if (remotePurged) {
        const stub = toPurgedFolderStub(remote, now);
        mergedLocal.push({ ...stub, localDirty: 0 });
        mergedRemoteDTOs.push(stub);
        updatedIndex[folderId] = stub.updatedAt;

        if (
          remote.deletedAt !== null &&
          local.updatedAt > remote.deletedAt &&
          local.deletedAt === null
        ) {
          const conflictId = createId();
          const conflictTitle = `${local.name} (Conflict Copy)`;
          const localColor = normalizeFolderColor(local.color);
          const localBlueprint = normalizeFolderSongBlueprint(local.defaultBlueprint);
          const conflictCopy: Folder = {
            id: conflictId,
            name: conflictTitle,
            sortOrder: local.sortOrder,
            icon: normalizeFolderIcon(local.icon),
            ...(localColor ? { color: localColor } : {}),
            ...(localBlueprint ? { defaultBlueprint: localBlueprint } : {}),
            updatedAt: now,
            deletedAt: null,
            localDirty: 0,
          };
          mergedLocal.push(conflictCopy);
          mergedRemoteDTOs.push(toRemoteFolderDTO(conflictCopy));
          updatedIndex[conflictId] = now;
          conflicts.push({
            kind: 'folder',
            originalId: folderId,
            conflictId,
            originalTitle: local.name,
            conflictTitle,
          });
          needsUpload = true;
        }
        continue;
      }

      if (localPurged) {
        const stub = toPurgedFolderStub(local, now);
        mergedLocal.push({ ...stub, localDirty: 0 });
        mergedRemoteDTOs.push(stub);
        updatedIndex[folderId] = stub.updatedAt;
        needsUpload = true;

        if (
          local.deletedAt !== null &&
          remote.updatedAt > local.deletedAt &&
          remote.deletedAt === null
        ) {
          const conflictId = createId();
          const conflictTitle = `${remote.name} (Conflict Copy)`;
          const remoteColor = normalizeFolderColor(remote.color);
          const remoteBlueprint = normalizeFolderSongBlueprint(remote.defaultBlueprint);
          const conflictCopy: Folder = {
            id: conflictId,
            name: conflictTitle,
            sortOrder: remote.sortOrder,
            icon: normalizeFolderIcon(remote.icon),
            ...(remoteColor ? { color: remoteColor } : {}),
            ...(remoteBlueprint ? { defaultBlueprint: remoteBlueprint } : {}),
            updatedAt: now,
            deletedAt: null,
            localDirty: 0,
          };
          mergedLocal.push(conflictCopy);
          mergedRemoteDTOs.push(toRemoteFolderDTO(conflictCopy));
          updatedIndex[conflictId] = now;
          conflicts.push({
            kind: 'folder',
            originalId: folderId,
            conflictId,
            originalTitle: remote.name,
            conflictTitle,
          });
        }
        continue;
      }

      // Neither purged: standard LWW
      if (local.updatedAt > remote.updatedAt) {
        const dto = toRemoteFolderDTO(local);
        mergedLocal.push({ ...dto, localDirty: 0 });
        mergedRemoteDTOs.push(dto);
        updatedIndex[folderId] = dto.updatedAt;
        needsUpload = true;
      } else {
        const dto = toRemoteFolderDTO(remote);
        mergedLocal.push({ ...dto, localDirty: 0 });
        mergedRemoteDTOs.push(dto);
        updatedIndex[folderId] = dto.updatedAt;
      }
    }
  }

  return {
    mergedLocal,
    mergedRemoteDTOs,
    updatedIndex,
    conflicts,
    needsUpload,
  };
}
