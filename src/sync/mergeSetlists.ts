import type { EpochMs, Setlist } from '../db/schema';
import type { SyncConflictItem } from './mergeFolders';
import { toRemoteSetlistDTO, type RemoteSetlistDTO } from './validators';

export interface MergeSetlistsOptions {
  now?: EpochMs;
  createId?: () => string;
}

export interface MergeSetlistsResult {
  mergedLocal: Setlist[];
  mergedRemoteDTOs: RemoteSetlistDTO[];
  updatedIndex: Record<string, EpochMs>;
  conflicts: SyncConflictItem[];
  needsUpload: boolean;
}

/**
 * Pure 3-way setlist merge with Conflict Copy protection.
 * Setlists use `deletedAt` tombstones ONLY (zero `purgedAt`).
 */
export function mergeSetlists(
  localSetlists: Setlist[],
  remoteSetlists: RemoteSetlistDTO[],
  remoteIndexSetlists: Record<string, EpochMs>,
  remoteFileExists: boolean,
  options: MergeSetlistsOptions = {},
): MergeSetlistsResult {
  const now = options.now ?? Date.now();
  const createId = options.createId ?? (() => crypto.randomUUID());

  const localMap = new Map(localSetlists.map((s) => [s.id, s]));
  const remoteMap = new Map(remoteSetlists.map((s) => [s.id, s]));
  const allIds = new Set([...localMap.keys(), ...remoteMap.keys()]);

  const mergedLocal: Setlist[] = [];
  const mergedRemoteDTOs: RemoteSetlistDTO[] = [];
  const updatedIndex: Record<string, EpochMs> = {};
  const conflicts: SyncConflictItem[] = [];
  let needsUpload = !remoteFileExists && localSetlists.length > 0;

  for (const setlistId of allIds) {
    const local = localMap.get(setlistId);
    const remote = remoteMap.get(setlistId);
    const baseUpdatedAt = remoteIndexSetlists[setlistId] ?? null;

    if (remote && !local) {
      const dto = toRemoteSetlistDTO(remote);
      mergedLocal.push({ ...dto, localDirty: 0 });
      mergedRemoteDTOs.push(dto);
      updatedIndex[setlistId] = dto.updatedAt;
      continue;
    }

    if (local && !remote) {
      const dto = toRemoteSetlistDTO(local);
      mergedLocal.push({ ...dto, localDirty: 0 });
      mergedRemoteDTOs.push(dto);
      updatedIndex[setlistId] = dto.updatedAt;
      needsUpload = true;
      continue;
    }

    if (local && remote) {
      const remoteDto = toRemoteSetlistDTO(remote);

      if (local.localDirty === 0) {
        if (remoteDto.updatedAt > local.updatedAt || remoteDto.deletedAt !== local.deletedAt) {
          mergedLocal.push({ ...remoteDto, localDirty: 0 });
        }
        mergedRemoteDTOs.push(remoteDto);
        updatedIndex[setlistId] = remoteDto.updatedAt;
      } else if (baseUpdatedAt !== null && remoteDto.updatedAt === baseUpdatedAt) {
        const localDto = toRemoteSetlistDTO(local);
        mergedLocal.push({ ...localDto, localDirty: 0 });
        mergedRemoteDTOs.push(localDto);
        updatedIndex[setlistId] = localDto.updatedAt;
        needsUpload = true;
      } else {
        // 3-way conflict: preserve remote on original ID and create local Conflict Copy
        const conflictId = createId();
        const conflictTitle = `${local.name} (Conflict Copy)`;
        const conflictCopy: Setlist = {
          id: conflictId,
          name: conflictTitle,
          items: local.items.map((item) => ({
            ...item,
            id: createId(),
          })),
          ...(local.startTime ? { startTime: local.startTime } : {}),
          updatedAt: now,
          deletedAt: null,
          localDirty: 0,
        };
        const conflictDto = toRemoteSetlistDTO(conflictCopy);

        mergedLocal.push({ ...remoteDto, localDirty: 0 });
        mergedLocal.push({ ...conflictDto, localDirty: 0 });
        mergedRemoteDTOs.push(remoteDto);
        mergedRemoteDTOs.push(conflictDto);

        updatedIndex[setlistId] = remoteDto.updatedAt;
        updatedIndex[conflictId] = now;

        conflicts.push({
          kind: 'setlist',
          originalId: setlistId,
          conflictId,
          originalTitle: local.name,
          conflictTitle,
        });
        needsUpload = true;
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
