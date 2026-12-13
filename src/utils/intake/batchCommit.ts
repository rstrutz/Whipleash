import { db as defaultDb, type WhipleashDB } from '../../db';
import {
  cleanupUnusedLocalMedia,
  extractLowerExtension,
  normalizeMimeByExtension,
  precheckStorageQuotaBytes,
} from '../../db/media';
import { sanitizeMetadata } from '../../db/mutations/songs';
import { nextWalTimestamp } from '../../db/mutations/wal';
import type {
  KnownSongBlock,
  MediaBlobRecord,
  MediaMeta,
  Song,
  SongMetadata,
} from '../../db/schema';
import { serializeSyncKVValue } from '../../db/syncKV';
import type { ChordNotation } from '../../music/pitch';
import {
  detectTabTuningAndInstrument,
  parseChordProDirectives,
} from '../../music/intakeInference';
import {
  processSongCoverImage,
  type CoverImagePipelineDeps,
  type ProcessedCoverImage,
} from '../coverImage';
import type { DefaultInstrument } from '../musicPreferences';
import type { ClassifiedIntakeFile } from './filenameGrouping';
import { sanitizeAndClassifyWorkspacePaste } from './pasteSanitizer';

export interface EditableIntakeGroupInput {
  id: string;
  included: boolean;
  title: string;
  artist: string;
  action: { mode: 'new' } | { mode: 'attach'; songId: string };
  files: ClassifiedIntakeFile[];
  /** Optional per-group folder destination override (defaults to options.targetFolderId). */
  targetFolderId?: string | null;
  /** Optional fileId of an image file in `files` chosen as Cover Art instead of FileBlock. */
  coverImageFileId?: string | null;
  /** Optional extra blank-only metadata (e.g. from explicit bulk online Auto-Fill). */
  extraMetadata?: Partial<SongMetadata>;
  /** Optional pre-downscaled <= 30 KB cover art (e.g. from explicit bulk online Auto-Fill). */
  preparedCover?: ProcessedCoverImage | null;
}

export interface SingleIntakeUndoSnapshot {
  songId: string;
  title: string;
  createdMediaIds: string[];
}

export interface CommitFolderIntakeOptions {
  targetFolderId: string | null;
  defaultInstrument: DefaultInstrument;
  chordNotation: ChordNotation;
  database?: WhipleashDB;
  onProgress?: (completed: number, total: number, fileName: string) => void;
  coverPipelineDeps?: CoverImagePipelineDeps;
}

export interface CommitFolderIntakeResult {
  createdSongIds: string[];
  updatedSongIds: string[];
  importedMediaCount: number;
  singleCreateUndo?: SingleIntakeUndoSnapshot;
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

async function prepareTextBlockFromFile(
  file: File,
  notation: ChordNotation,
): Promise<{
  block: KnownSongBlock;
  titleHint?: string;
  metadata: Partial<SongMetadata>;
}> {
  const rawText = await file.text();
  const ext = extractLowerExtension(file.name);

  if (ext === 'cho' || ext === 'pro' || ext === 'crd') {
    const directives = parseChordProDirectives(rawText, notation);
    const sanitized = sanitizeAndClassifyWorkspacePaste(directives.cleanedBody, notation);
    const body =
      sanitized && (sanitized.kind === 'lyrics' || sanitized.kind === 'notes' || sanitized.kind === 'tab')
        ? sanitized.content
        : directives.cleanedBody;
    return {
      block: {
        id: crypto.randomUUID(),
        type: 'lyrics',
        title: '',
        content: body,
      },
      titleHint: directives.title,
      metadata: {
        ...(sanitized?.peeledMetadata ?? {}),
        ...directives.metadata,
      },
    };
  }

  const routed = sanitizeAndClassifyWorkspacePaste(rawText, notation);
  if (!routed) {
    return {
      block: {
        id: crypto.randomUUID(),
        type: 'notes',
        title: file.name,
        content: rawText.trim(),
      },
      metadata: {},
    };
  }

  if (routed.kind === 'youtube') {
    return {
      block: {
        id: crypto.randomUUID(),
        type: 'youtube',
        title: '',
        url: routed.url,
        ...(routed.startSeconds > 0 ? { startSeconds: routed.startSeconds } : {}),
      },
      metadata: routed.peeledMetadata,
    };
  }

  if (routed.kind === 'chords') {
    return {
      block: {
        id: crypto.randomUUID(),
        type: 'chords',
        title: '',
        sections: routed.sections,
      },
      metadata: routed.peeledMetadata,
    };
  }

  if (routed.kind === 'tab') {
    const tabHint = detectTabTuningAndInstrument(routed.content);
    return {
      block: {
        id: crypto.randomUUID(),
        type: 'tab',
        title: '',
        content: routed.content,
      },
      metadata: {
        ...(tabHint ? { tuning: tabHint.tuning, instrument: tabHint.instrument } : {}),
        ...routed.peeledMetadata,
      },
    };
  }

  return {
    block: {
      id: crypto.randomUUID(),
      type: routed.kind,
      title: '',
      content: routed.content,
    },
    metadata: routed.peeledMetadata,
  };
}

/**
 * Commits a folder intake batch:
 * 1. Pre-checks storage quota cumulatively and reads media files sequentially one-by-one.
 * 2. Lazily runs offline harvesters (score, audio tags + <= 30 KB cover, PDF page-1 header, text/ChordPro).
 * 3. Writes ALL media blobs, mediaMeta, new songs, updated attached songs, and `hasUserEdited`
 *    inside ONE single Dexie `rw` transaction (zero partial commits).
 */
export async function commitFolderIntake(
  groups: EditableIntakeGroupInput[],
  options: CommitFolderIntakeOptions,
): Promise<CommitFolderIntakeResult> {
  const database = options.database ?? defaultDb;
  const activeGroups = groups.filter((g) => g.included && g.files.length > 0);
  if (activeGroups.length === 0) {
    return { createdSongIds: [], updatedSongIds: [], importedMediaCount: 0 };
  }

  // Cumulative storage quota pre-check before loading any binary buffers
  const totalBinaryBytes = activeGroups.reduce(
    (sum, g) =>
      sum + g.files.reduce((inner, f) => inner + (f.kind === 'text' ? 0 : f.file.size), 0),
    0,
  );
  if (totalBinaryBytes > 0) {
    await precheckStorageQuotaBytes(
      totalBinaryBytes,
      activeGroups.length === 1 ? activeGroups[0].title : `${activeGroups.length} imported songs`,
    );
  }

  const totalFiles = activeGroups.reduce((sum, g) => sum + g.files.length, 0);
  let processedFiles = 0;

  const preparedMediaMetas: MediaMeta[] = [];
  const preparedMediaBlobs: MediaBlobRecord[] = [];

  interface PreparedGroupCommit {
    group: EditableIntakeGroupInput;
    blocks: KnownSongBlock[];
    harvestedTitle?: string;
    harvestedMetadata: Partial<SongMetadata>;
    preparedCoverMediaId?: string;
  }

  const preparedGroups: PreparedGroupCommit[] = [];

  // Step 1: Read files sequentially one-by-one (Guardrail #1 / #2) + run lazy offline harvesters
  for (const group of activeGroups) {
    const blocks: KnownSongBlock[] = [];
    let harvestedMetadata: Partial<SongMetadata> = group.artist.trim()
      ? { artist: group.artist.trim() }
      : {};
    let harvestedTitle: string | undefined;
    let preparedCoverMediaId: string | undefined;

    for (const item of group.files) {
      processedFiles += 1;
      options.onProgress?.(processedFiles, totalFiles, item.file.name);

      if (item.kind === 'text') {
        const res = await prepareTextBlockFromFile(item.file, options.chordNotation);
        blocks.push(res.block);
        if (!harvestedTitle && res.titleHint) harvestedTitle = res.titleHint;
        harvestedMetadata = mergeBlankMetadata(harvestedMetadata, res.metadata);
        continue;
      }

      // Per-file quota check before reading ArrayBuffer
      await precheckStorageQuotaBytes(item.file.size, item.file.name);

      // Optional explicit image-as-cover selection (<= 30 KB Safari-safe pipeline)
      if (item.kind === 'image' && group.coverImageFileId === item.id) {
        try {
          const processedCover = await processSongCoverImage(item.file, options.coverPipelineDeps);
          const coverId = crypto.randomUUID();
          preparedMediaMetas.push({
            mediaId: coverId,
            name: processedCover.fileName,
            mimeType: processedCover.mimeType,
            size: processedCover.size,
            syncStatus: 'local-only',
          });
          preparedMediaBlobs.push({ mediaId: coverId, data: processedCover.data });
          preparedCoverMediaId = coverId;
          continue;
        } catch {
          // If cover processing fails, fall through and attach as regular FileBlock
        }
      }

      const data = await item.file.arrayBuffer();
      const { mimeType } = normalizeMimeByExtension(item.file.name, item.file.type);
      const mediaId = crypto.randomUUID();

      preparedMediaMetas.push({
        mediaId,
        name: item.file.name,
        mimeType,
        size: data.byteLength,
        syncStatus: 'local-only',
      });
      preparedMediaBlobs.push({ mediaId, data });

      if (item.kind === 'score') {
        let defaultTrackIndex: number | undefined;
        try {
          const { harvestScoreBytes } = await import('./scoreHarvest');
          const scoreRes = await harvestScoreBytes(
            new Uint8Array(data),
            item.file.name,
            options.defaultInstrument,
          );
          defaultTrackIndex = scoreRes.defaultTrackIndex;
          if (!harvestedTitle && scoreRes.title) harvestedTitle = scoreRes.title;
          harvestedMetadata = mergeBlankMetadata(harvestedMetadata, scoreRes.metadata);
        } catch {
          // Best-effort offline score harvest
        }
        blocks.push({
          id: crypto.randomUUID(),
          type: 'score',
          title: item.file.name,
          mediaId,
          fileName: item.file.name,
          ...(defaultTrackIndex !== undefined ? { defaultTrackIndex } : {}),
        });
      } else if (item.kind === 'audio') {
        try {
          const { readAudioTags } = await import('./audioTags');
          const tags = readAudioTags(data);
          if (!harvestedTitle && tags.title) harvestedTitle = tags.title;
          harvestedMetadata = mergeBlankMetadata(harvestedMetadata, tags.metadata);

          if (tags.embeddedCover && !preparedCoverMediaId) {
            try {
              const rawCopy = new Uint8Array(tags.embeddedCover.data.byteLength);
              rawCopy.set(tags.embeddedCover.data);
              const coverFile = new File([rawCopy], 'cover.jpg', {
                type: tags.embeddedCover.mimeType,
              });
              const processedCover = await processSongCoverImage(
                coverFile,
                options.coverPipelineDeps,
              );
              const coverId = crypto.randomUUID();
              preparedMediaMetas.push({
                mediaId: coverId,
                name: processedCover.fileName,
                mimeType: processedCover.mimeType,
                size: processedCover.size,
                syncStatus: 'local-only',
              });
              preparedMediaBlobs.push({ mediaId: coverId, data: processedCover.data });
              preparedCoverMediaId = coverId;
            } catch {
              // Ignore cover compression errors without blocking audio import
            }
          }
        } catch {
          // Best-effort offline audio tag read
        }
        blocks.push({
          id: crypto.randomUUID(),
          type: 'audio',
          title: item.file.name,
          mediaId,
          fileName: item.file.name,
          mimeType,
        });
      } else if (item.kind === 'pdf') {
        try {
          const { scanPdfPageOneHeader } = await import('./pdfHeaderScan');
          const pdfMeta = await scanPdfPageOneHeader(new Uint8Array(data), options.chordNotation);
          harvestedMetadata = mergeBlankMetadata(harvestedMetadata, pdfMeta);
        } catch {
          // Best-effort page-1 PDF header scan
        }
        blocks.push({
          id: crypto.randomUUID(),
          type: 'pdf',
          title: item.file.name,
          mediaId,
          fileName: item.file.name,
        });
      } else {
        blocks.push({
          id: crypto.randomUUID(),
          type: 'file',
          title: item.file.name,
          mediaId,
          fileName: item.file.name,
          mimeType,
        });
      }
    }

    // Apply optional extra blank-only metadata & prepared cover (never overwrites harvested/manual values)
    if (group.extraMetadata) {
      harvestedMetadata = mergeBlankMetadata(harvestedMetadata, group.extraMetadata);
    }
    if (!preparedCoverMediaId && group.preparedCover) {
      const coverId = crypto.randomUUID();
      preparedMediaMetas.push({
        mediaId: coverId,
        name: group.preparedCover.fileName,
        mimeType: group.preparedCover.mimeType,
        size: group.preparedCover.size,
        syncStatus: 'local-only',
      });
      preparedMediaBlobs.push({ mediaId: coverId, data: group.preparedCover.data });
      preparedCoverMediaId = coverId;
    }

    preparedGroups.push({
      group,
      blocks,
      harvestedTitle,
      harvestedMetadata,
      preparedCoverMediaId,
    });
  }

  // Step 2: Commit ALL entities and media inside ONE single Dexie rw transaction
  const now = nextWalTimestamp();
  const createdSongIds: string[] = [];
  const updatedSongIds: string[] = [];
  let singleCreateUndo: SingleIntakeUndoSnapshot | undefined;

  await database.transaction(
    'rw',
    [database.songs, database.mediaMeta, database.mediaBlobs, database.syncKV],
    async () => {
      if (preparedMediaMetas.length > 0) {
        await database.mediaMeta.bulkAdd(preparedMediaMetas);
      }
      if (preparedMediaBlobs.length > 0) {
        await database.mediaBlobs.bulkAdd(preparedMediaBlobs);
      }

      const songsToAdd: Song[] = [];

      for (const prep of preparedGroups) {
        if (prep.group.action.mode === 'attach') {
          const existing = await database.songs.get(prep.group.action.songId);
          if (existing && existing.deletedAt === null && existing.purgedAt == null) {
            // Top-of-Stack Insertion (Guardrail #13) + never overwrite existing manual fields
            const mergedMeta = mergeBlankMetadata(existing.metadata, prep.harvestedMetadata);
            const nextCover = existing.coverMediaId ?? prep.preparedCoverMediaId;
            await database.songs.update(existing.id, {
              blocks: [...prep.blocks, ...existing.blocks],
              metadata: mergedMeta,
              ...(nextCover ? { coverMediaId: nextCover } : {}),
              updatedAt: now,
              localDirty: 1,
            });
            updatedSongIds.push(existing.id);
            continue;
          }
        }

        // Create new song
        const songId = crypto.randomUUID();
        const finalTitle =
          prep.group.title.trim() || prep.harvestedTitle?.trim() || 'Untitled Song';
        const resolvedFolderId =
          prep.group.targetFolderId !== undefined
            ? prep.group.targetFolderId
            : options.targetFolderId;
        const newSong: Song = {
          id: songId,
          folderId: resolvedFolderId,
          title: finalTitle,
          metadata: sanitizeMetadata(prep.harvestedMetadata),
          blocks: prep.blocks,
          tags: [],
          ...(prep.preparedCoverMediaId ? { coverMediaId: prep.preparedCoverMediaId } : {}),
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        };
        songsToAdd.push(newSong);
        createdSongIds.push(songId);
      }

      if (songsToAdd.length > 0) {
        await database.songs.bulkAdd(songsToAdd);
      }

      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });

      if (songsToAdd.length === 1 && updatedSongIds.length === 0) {
        singleCreateUndo = {
          songId: songsToAdd[0].id,
          title: songsToAdd[0].title,
          createdMediaIds: preparedMediaMetas.map((m) => m.mediaId),
        };
      }
    },
  );

  return {
    createdSongIds,
    updatedSongIds,
    importedMediaCount: preparedMediaMetas.length,
    ...(singleCreateUndo ? { singleCreateUndo } : {}),
  };
}

/**
 * Reverts a single-file immediate folder-drop song creation cleanly in one Dexie
 * transaction and removes any newly added orphan media blobs.
 */
export async function undoSingleIntakeDrop(
  snapshot: SingleIntakeUndoSnapshot,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  await database.transaction(
    'rw',
    [database.songs, database.mediaMeta, database.mediaBlobs],
    async () => {
      await database.songs.delete(snapshot.songId);
      if (snapshot.createdMediaIds.length > 0) {
        await database.mediaMeta.bulkDelete(snapshot.createdMediaIds);
        await database.mediaBlobs.bulkDelete(snapshot.createdMediaIds);
      }
    },
  );
  await cleanupUnusedLocalMedia(database);
}
