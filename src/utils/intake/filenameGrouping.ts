import { extractLowerExtension } from '../../db/media';
import type { Folder, Song } from '../../db/schema';
import { ACCEPTED_COVER_EXTENSIONS, ACCEPTED_COVER_MIMES } from '../coverImage';
import { AUDIO_EXTENSIONS, SCORE_EXTENSIONS } from '../workspaceRouting';

export type IntakeFileKind =
  | 'bundle'
  | 'score'
  | 'audio'
  | 'pdf'
  | 'text'
  | 'image'
  | 'unsupported';

export const TEXT_CHART_EXTENSIONS = new Set(['cho', 'pro', 'crd', 'txt', 'md']);

export interface ClassifiedIntakeFile {
  id: string;
  file: File;
  kind: Exclude<IntakeFileKind, 'bundle' | 'unsupported'>;
  parsedTitle: string;
  parsedArtist?: string;
  matchKey: string;
}

export interface SmartAttachCandidate {
  songId: string;
  title: string;
  artist?: string;
  folderId: string | null;
  folderName: string;
  inTargetFolder: boolean;
}

export interface IntakeSongGroup {
  id: string;
  title: string;
  artist: string;
  matchKey: string;
  files: ClassifiedIntakeFile[];
  sameFolderMatches: SmartAttachCandidate[];
  otherFolderMatches: SmartAttachCandidate[];
  defaultAction:
    | { mode: 'new' }
    | { mode: 'attach'; songId: string };
}

export interface IntakePlan {
  groups: IntakeSongGroup[];
  bundleFiles: File[];
  unsupportedFiles: File[];
  hasAnyMatch: boolean;
  /** True ONLY when 1 single supported raw file was dropped with 0 existing-song matches. */
  isSingleUnmatchedFastPath: boolean;
}

export function classifyIntakeFile(file: File): IntakeFileKind {
  const lowerName = file.name.trim().toLowerCase();
  const ext = extractLowerExtension(file.name);
  const mime = (file.type || '').trim().toLowerCase();

  if (
    lowerName.endsWith('.whipleash') ||
    lowerName.endsWith('.whipleash.zip') ||
    ext === 'zip' ||
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed'
  ) {
    return 'bundle';
  }
  if (SCORE_EXTENSIONS.has(ext)) {
    return 'score';
  }
  if (AUDIO_EXTENSIONS.has(ext) || mime.startsWith('audio/')) {
    return 'audio';
  }
  if (ext === 'pdf' || mime === 'application/pdf') {
    return 'pdf';
  }
  if (TEXT_CHART_EXTENSIONS.has(ext) || mime === 'text/plain' || mime === 'text/markdown') {
    return 'text';
  }
  if (ACCEPTED_COVER_EXTENSIONS.has(ext) || ACCEPTED_COVER_MIMES.has(mime)) {
    return 'image';
  }
  return 'unsupported';
}

export function isSupportedDropFile(file: File): boolean {
  return classifyIntakeFile(file) !== 'unsupported';
}

const NOISY_BRACKETED_SUFFIX_REGEX =
  /\s*[([](?:\s*)(?:official(?:\s+(?:music\s+)?(?:video|audio|lyric\s+video|tab|chords?))?|lyric\s+video|music\s+video|audio|live(?:\s+at\s+[^)\]]+)?|remaster(?:ed)?(?:\s+\d{4})?|\d{4}\s+remaster(?:ed)?|acoustic|demo|instrumental|backing\s+track|guitar\s+pro|powertab|power\s+tab|tab(?:s|lature)?|chords?|lyrics?|sheet\s+music|lead\s+sheet|ver(?:sion)?\.?\s*\d+|v\d+(?:\.\d+)?|hq|hd|\d{2,3}\s*kbps|guitar|bass|drums|vocals|full\s+band|final|master|mix\s*\d*)\s*[)\]]\s*$/i;

const NOISY_TRAILING_TOKEN_REGEX =
  /(?:\s*[-_]\s*|\s+)(?:official\s+(?:video|audio|music\s+video)|backing\s+track|lead\s+sheet|sheet\s+music|guitar\s+pro|tab(?:s|lature)?|chords?|lyrics?|demo|instrumental|acoustic|guitar|bass|drums|vocals|ver\.?\s*\d+|v\d+|final|master|mix\s*\d+)$/i;

/**
 * Cleans a dropped filename by stripping extension, leading track numbers, and noisy
 * suffixes, then splitting `Artist - Title` when clearly separated.
 */
export function parseSongFileName(fileName: string): { title: string; artist?: string } {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf('.');
  let stem = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;

  // Replace underscores with spaces when filename uses underscore separators
  if (stem.includes('_') && !stem.includes(' ')) {
    stem = stem.replace(/_/g, ' ');
  } else {
    stem = stem.replace(/_/g, ' ');
  }

  // Strip leading track/disc prefixes ("01 - ", "01. ", "Track 02 - ", "[03] ", "1) ", "CD1-03 ")
  stem = stem
    .replace(/^\s*(?:cd\s*\d+\s*[-.\s]\s*)?(?:track\s*)?\[?\d{1,3}\]?(?:\s*[.)\-–—]\s*|\s+)/i, '')
    .trim();

  // Iteratively strip noisy parenthesized/bracketed or trailing tag suffixes
  let prev = '';
  let guard = 0;
  while (stem !== prev && guard < 5) {
    prev = stem;
    guard += 1;
    stem = stem.replace(NOISY_BRACKETED_SUFFIX_REGEX, '').trim();
    const afterTrailing = stem.replace(NOISY_TRAILING_TOKEN_REGEX, '').trim();
    if (afterTrailing.length >= 2) {
      stem = afterTrailing;
    }
  }

  stem = stem.replace(/\s+/g, ' ').trim();

  // Split "Artist - Title" (or en-dash) when both sides are meaningful
  const dashMatch = stem.match(/^(.+?)\s+[-–]\s+(.+)$/);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    if (left.length >= 1 && right.length >= 1 && !/^\d+$/.test(left)) {
      return { artist: left, title: right };
    }
  }

  return { title: stem || trimmed || 'Untitled Song' };
}

/**
 * Normalizes a song title/base name for grouping & Smart Attach matching:
 * diacritics folded (Czech/European safe), lowercase, punctuation stripped.
 */
export function normalizeSongMatchKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function formatIntakeKindLabel(
  kind: Exclude<IntakeFileKind, 'bundle' | 'unsupported'>,
): string {
  switch (kind) {
    case 'score':
      return 'Score';
    case 'audio':
      return 'Audio';
    case 'pdf':
      return 'PDF';
    case 'text':
      return 'Chart / Text';
    case 'image':
      return 'Image';
  }
}

/**
 * Groups dropped raw files by normalized song base name and resolves Smart Attach
 * matches against active non-deleted songs:
 * - Target-folder matches default to `attach` (with 1-click switch to `new`).
 * - Other-folder matches are strictly opt-in (`defaultAction: { mode: 'new' }`).
 */
export function buildIntakePlan(
  files: File[],
  targetFolderId: string | null,
  existingSongs: Song[],
  folders: Folder[],
): IntakePlan {
  const bundleFiles: File[] = [];
  const unsupportedFiles: File[] = [];
  const rawClassified: ClassifiedIntakeFile[] = [];

  for (const file of files) {
    const kind = classifyIntakeFile(file);
    if (kind === 'bundle') {
      bundleFiles.push(file);
      continue;
    }
    if (kind === 'unsupported') {
      unsupportedFiles.push(file);
      continue;
    }
    const { title, artist } = parseSongFileName(file.name);
    const matchKey = normalizeSongMatchKey(title) || normalizeSongMatchKey(file.name);
    rawClassified.push({
      id: crypto.randomUUID(),
      file,
      kind,
      parsedTitle: title,
      parsedArtist: artist,
      matchKey,
    });
  }

  // Group files sharing the same normalized title key without merging differing explicit artists
  const buckets: Array<{
    matchKey: string;
    artistKey: string | null;
    title: string;
    artist: string;
    files: ClassifiedIntakeFile[];
  }> = [];

  for (const item of rawClassified) {
    const itemArtistKey = item.parsedArtist ? normalizeSongMatchKey(item.parsedArtist) : null;
    const compatible = buckets.find(
      (b) =>
        b.matchKey === item.matchKey &&
        (b.artistKey === null || itemArtistKey === null || b.artistKey === itemArtistKey),
    );
    if (compatible) {
      compatible.files.push(item);
      if (!compatible.artist && item.parsedArtist) {
        compatible.artist = item.parsedArtist;
        compatible.artistKey = itemArtistKey;
      }
    } else {
      buckets.push({
        matchKey: item.matchKey,
        artistKey: itemArtistKey,
        title: item.parsedTitle,
        artist: item.parsedArtist ?? '',
        files: [item],
      });
    }
  }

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

  let hasAnyMatch = false;
  const groups: IntakeSongGroup[] = buckets.map((bucket) => {
    const candidates = songsByKey.get(bucket.matchKey) ?? [];
    const sameFolderMatches: SmartAttachCandidate[] = [];
    const otherFolderMatches: SmartAttachCandidate[] = [];

    for (const song of candidates) {
      // If both sides specify artists and they clearly differ, skip false match
      if (bucket.artistKey && song.metadata.artist) {
        const songArtistKey = normalizeSongMatchKey(song.metadata.artist);
        if (songArtistKey && songArtistKey !== bucket.artistKey) {
          continue;
        }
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
      if (inTarget) {
        sameFolderMatches.push(entry);
      } else {
        otherFolderMatches.push(entry);
      }
    }

    if (sameFolderMatches.length > 0 || otherFolderMatches.length > 0) {
      hasAnyMatch = true;
    }

    const defaultAction: IntakeSongGroup['defaultAction'] =
      sameFolderMatches.length > 0
        ? { mode: 'attach', songId: sameFolderMatches[0].songId }
        : { mode: 'new' };

    return {
      id: crypto.randomUUID(),
      title: bucket.title,
      artist: bucket.artist,
      matchKey: bucket.matchKey,
      files: bucket.files,
      sameFolderMatches,
      otherFolderMatches,
      defaultAction,
    };
  });

  const isSingleUnmatchedFastPath =
    rawClassified.length === 1 &&
    groups.length === 1 &&
    !hasAnyMatch &&
    bundleFiles.length === 0;

  return {
    groups,
    bundleFiles,
    unsupportedFiles,
    hasAnyMatch,
    isSingleUnmatchedFastPath,
  };
}
