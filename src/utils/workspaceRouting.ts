import { extractLowerExtension } from '../db/media';
import { parseYouTubeUrl } from './youtube';

export type WorkspaceFileRouteKind = 'bundle' | 'score' | 'pdf' | 'audio' | 'file';

export const SCORE_EXTENSIONS = new Set([
  'gp',
  'gp3',
  'gp4',
  'gp5',
  'gpx',
  'ptb',
  'mxl',
  'musicxml',
  'xml',
]);

export const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'm4a',
  'wav',
  'ogg',
  'flac',
  'aac',
]);

export function isScoreFileName(fileName: string): boolean {
  const ext = extractLowerExtension(fileName);
  return SCORE_EXTENSIONS.has(ext);
}

/**
 * Classifies a file dropped or pasted onto a SongPage workspace into the right
 * V2 element type (or `.whipleash.zip` bundle handoff).
 */
export function classifyWorkspaceFile(file: File): WorkspaceFileRouteKind {
  const lowerName = file.name.toLowerCase();
  const ext = extractLowerExtension(file.name);
  const mime = (file.type || '').toLowerCase();

  if (lowerName.endsWith('.whipleash') || lowerName.endsWith('.whipleash.zip')) {
    return 'bundle';
  }
  if (SCORE_EXTENSIONS.has(ext)) {
    return 'score';
  }
  if (ext === 'pdf' || mime === 'application/pdf') {
    return 'pdf';
  }
  if (AUDIO_EXTENSIONS.has(ext) || mime.startsWith('audio/')) {
    return 'audio';
  }
  return 'file';
}

export type WorkspacePastedTextRoute =
  | { kind: 'youtube'; url: string; startSeconds: number }
  | null;

/**
 * Classifies text pasted directly onto the SongPage workspace (when no input/textarea
 * is focused). Currently routes valid YouTube URLs directly to a new YouTubeBlock.
 */
export function classifyWorkspacePastedText(rawText: string): WorkspacePastedTextRoute {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.includes('\n')) return null;

  const yt = parseYouTubeUrl(trimmed);
  if (yt) {
    return {
      kind: 'youtube',
      url: trimmed,
      startSeconds: yt.startSeconds,
    };
  }
  return null;
}
