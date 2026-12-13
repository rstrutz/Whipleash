import { db as defaultDb, type WhipleashDB } from '../db';
import { normalizeMimeByExtension } from '../db/media';
import type { ChordNotation } from '../music/pitch';
import type { CoverImagePipelineDeps } from '../utils/coverImage';
import {
  commitFolderIntake,
  type EditableIntakeGroupInput,
} from '../utils/intake/batchCommit';
import {
  buildIntakePlan,
  classifyIntakeFile,
} from '../utils/intake/filenameGrouping';
import {
  readChordNotation,
  readDefaultInstrument,
  type DefaultInstrument,
} from '../utils/musicPreferences';
import { SyncAuthError } from './errors';
import type { RemoteInboxEntry, SyncProvider } from './providers/types';

export const INBOX_AUTO_INGEST_KEY = 'whipleash:inboxAutoIngest';
export const INBOX_MAX_FILES_PER_SYNC = 20;
export const INBOX_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

const IGNORED_SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'icon\r']);

export interface SkippedOversizedInboxFile {
  name: string;
  path: string;
  size: number;
}

export interface InboxIngestSummary {
  ingestedFiles: number;
  createdSongs: number;
  updatedSongs: number;
  skippedOversized: SkippedOversizedInboxFile[];
  remainingAfterCap: number;
  readErrors: Array<{ path: string; message: string }>;
  moveErrors: Array<{ path: string; message: string }>;
}

export interface RunInboxAutoIngestOptions {
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number, label: string) => void;
  defaultInstrument?: DefaultInstrument;
  chordNotation?: ChordNotation;
  coverPipelineDeps?: CoverImagePipelineDeps;
  enabled?: boolean;
}

export function readInboxAutoIngestEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(INBOX_AUTO_INGEST_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeInboxAutoIngestEnabled(enabled: boolean): boolean {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(INBOX_AUTO_INGEST_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage quota or private-mode restrictions
    }
  }
  return enabled;
}

export function isIgnoredInboxFileName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('.') || trimmed.startsWith('~$')) return true;
  return IGNORED_SYSTEM_FILES.has(trimmed.toLowerCase());
}

export function buildProcessedInboxPath(entry: RemoteInboxEntry): string {
  if (entry.subfolder) {
    return `Inbox/Processed/${entry.subfolder}/${entry.name}`;
  }
  return `Inbox/Processed/${entry.name}`;
}

export function emptyInboxIngestSummary(): InboxIngestSummary {
  return {
    ingestedFiles: 0,
    createdSongs: 0,
    updatedSongs: 0,
    skippedOversized: [],
    remainingAfterCap: 0,
    readErrors: [],
    moveErrors: [],
  };
}

/**
 * Formats a concise, plain-language notice summarizing `/Inbox/` auto-ingest results.
 */
export function formatInboxIngestNotice(summary: InboxIngestSummary): string | null {
  const parts: string[] = [];

  if (summary.ingestedFiles > 0) {
    const fileLabel = summary.ingestedFiles === 1 ? 'file' : 'files';
    const detailParts: string[] = [];
    if (summary.createdSongs > 0) {
      detailParts.push(
        `${summary.createdSongs} new ${summary.createdSongs === 1 ? 'song' : 'songs'}`,
      );
    }
    if (summary.updatedSongs > 0) {
      detailParts.push(`${summary.updatedSongs} updated`);
    }
    const detailText = detailParts.length > 0 ? ` (${detailParts.join(', ')})` : '';
    parts.push(`Imported ${summary.ingestedFiles} ${fileLabel} from /Inbox/${detailText}.`);
  }

  if (summary.remainingAfterCap > 0) {
    parts.push(
      `Sync again to import ${summary.remainingAfterCap} more ${summary.remainingAfterCap === 1 ? 'file' : 'files'}.`,
    );
  }

  if (summary.skippedOversized.length > 0) {
    const count = summary.skippedOversized.length;
    const firstName = summary.skippedOversized[0].name;
    const suffix = count === 1 ? ` (${firstName})` : ` (including ${firstName})`;
    parts.push(
      `Skipped ${count} ${count === 1 ? 'file' : 'files'} over 50 MB in /Inbox/${suffix}.`,
    );
  }

  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Provider-agnostic `/Inbox/` auto-ingest:
 * - Runs ONLY on `supportsManualDrops: true` providers (Dropbox, OneDrive, WebDAV).
 * - Scans `/Inbox/` and 1-level subfolders (matching subfolder names to existing folders;
 *   root `/Inbox/` and unmatched subfolders route to Unfiled).
 * - Ignores hidden/system files, skips files > 50 MB with a quiet notice, caps at 20 files/cycle.
 * - Reuses Phase 2.1-2 filename parsing, grouping, offline harvest, <= 30 KB cover downscaling,
 *   and Smart Attach inside ONE single Dexie `rw` transaction.
 * - Moves processed originals to `/Inbox/Processed/` (never deleting user drops).
 */
export async function runInboxAutoIngest(
  provider: SyncProvider,
  database: WhipleashDB = defaultDb,
  options: RunInboxAutoIngestOptions = {},
): Promise<InboxIngestSummary> {
  const summary = emptyInboxIngestSummary();

  const enabled = options.enabled ?? readInboxAutoIngestEnabled();
  if (!enabled || !provider.supportsManualDrops || !provider.listInboxFiles || !provider.moveFile) {
    return summary;
  }

  const rawEntries = await provider.listInboxFiles(options.signal);
  if (rawEntries.length === 0) {
    return summary;
  }

  const eligibleEntries: RemoteInboxEntry[] = [];
  for (const entry of rawEntries) {
    if (isIgnoredInboxFileName(entry.name)) continue;

    // Pre-classify by filename & normalized MIME without downloading unsupported files
    const { mimeType } = normalizeMimeByExtension(entry.name);
    const probeFile = new File([], entry.name, { type: mimeType });
    const kind = classifyIntakeFile(probeFile);
    if (kind === 'unsupported' || kind === 'bundle') continue;

    if (entry.size > INBOX_MAX_FILE_BYTES) {
      summary.skippedOversized.push({
        name: entry.name,
        path: entry.path,
        size: entry.size,
      });
      continue;
    }

    eligibleEntries.push(entry);
  }

  if (eligibleEntries.length === 0) {
    return summary;
  }

  const batchEntries = eligibleEntries.slice(0, INBOX_MAX_FILES_PER_SYNC);
  summary.remainingAfterCap = Math.max(0, eligibleEntries.length - batchEntries.length);

  // Download eligible files sequentially one-by-one
  const downloaded: Array<{ entry: RemoteInboxEntry; file: File }> = [];
  for (let i = 0; i < batchEntries.length; i += 1) {
    const entry = batchEntries[i];
    options.onProgress?.(
      i,
      batchEntries.length,
      `Importing /Inbox/ (${i + 1} / ${batchEntries.length})…`,
    );

    try {
      const { data } = await provider.readFile(entry.path, options.signal);
      if (data.byteLength > INBOX_MAX_FILE_BYTES) {
        summary.skippedOversized.push({
          name: entry.name,
          path: entry.path,
          size: data.byteLength,
        });
        continue;
      }
      const { mimeType } = normalizeMimeByExtension(entry.name);
      const file = new File([data], entry.name, {
        type: mimeType,
        lastModified: Date.parse(entry.modifiedTime) || Date.now(),
      });
      downloaded.push({ entry, file });
    } catch (err) {
      if (err instanceof SyncAuthError) {
        throw err;
      }
      summary.readErrors.push({
        path: entry.path,
        message: err instanceof Error ? err.message : 'Failed to download /Inbox/ file.',
      });
    }
  }

  if (downloaded.length === 0) {
    return summary;
  }

  const [allFolders, allSongs] = await Promise.all([
    database.folders.toArray(),
    database.songs.toArray(),
  ]);
  const activeFolders = allFolders.filter((f) => f.deletedAt === null && f.purgedAt == null);
  const folderIdByLowerName = new Map<string, string>();
  for (const folder of activeFolders) {
    const key = folder.name.trim().toLowerCase();
    if (key && !folderIdByLowerName.has(key)) {
      folderIdByLowerName.set(key, folder.id);
    }
  }

  // Bucket downloaded files by resolved targetFolderId (root or unmatched subfolder -> null Unfiled)
  const buckets = new Map<string, { targetFolderId: string | null; files: File[] }>();
  for (const item of downloaded) {
    const subKey = item.entry.subfolder?.trim().toLowerCase() ?? '';
    const resolvedFolderId = subKey ? (folderIdByLowerName.get(subKey) ?? null) : null;
    const bucketKey = resolvedFolderId ?? '__unfiled__';
    const existingBucket = buckets.get(bucketKey);
    if (existingBucket) {
      existingBucket.files.push(item.file);
    } else {
      buckets.set(bucketKey, { targetFolderId: resolvedFolderId, files: [item.file] });
    }
  }

  // Build Phase 2.1-2 intake groups (filename parsing, grouping & Smart Attach) across all buckets
  const groupsToCommit: EditableIntakeGroupInput[] = [];
  for (const bucket of buckets.values()) {
    const plan = buildIntakePlan(bucket.files, bucket.targetFolderId, allSongs, activeFolders);
    for (const group of plan.groups) {
      groupsToCommit.push({
        id: group.id,
        included: true,
        title: group.title,
        artist: group.artist,
        action: group.defaultAction,
        files: group.files,
        targetFolderId: bucket.targetFolderId,
      });
    }
  }

  if (groupsToCommit.length === 0) {
    return summary;
  }

  // Commit ALL groups, offline-harvested metadata, <= 30 KB covers, and blobs in ONE Dexie tx
  const commitRes = await commitFolderIntake(groupsToCommit, {
    targetFolderId: null,
    defaultInstrument: options.defaultInstrument ?? readDefaultInstrument(),
    chordNotation: options.chordNotation ?? readChordNotation(),
    database,
    coverPipelineDeps: options.coverPipelineDeps,
  });

  summary.ingestedFiles = downloaded.length;
  summary.createdSongs = commitRes.createdSongIds.length;
  summary.updatedSongs = commitRes.updatedSongIds.length;

  // Move processed originals to /Inbox/Processed/ (NEVER delete user drops)
  for (const item of downloaded) {
    const destination = buildProcessedInboxPath(item.entry);
    try {
      await provider.moveFile(item.entry.path, destination, options.signal);
    } catch (err) {
      if (err instanceof SyncAuthError) {
        throw err;
      }
      summary.moveErrors.push({
        path: item.entry.path,
        message: err instanceof Error ? err.message : 'Failed to move file to /Inbox/Processed/.',
      });
    }
  }

  return summary;
}
