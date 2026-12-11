import type { Folder, Song, SongMetadata } from '../../db/schema';
import type { ChordNotation } from '../../music/pitch';
import { normalizeSongMatchKey } from './filenameGrouping';
import { parseSongListLine } from './listParser';

export interface SetlistSongMatch {
  songId: string;
  title: string;
  artist?: string;
  folderName: string;
}

export type ParsedSetlistRow =
  | {
      id: string;
      kind: 'divider';
      label: string;
      included: boolean;
    }
  | {
      id: string;
      kind: 'song';
      title: string;
      artist: string;
      metadata: Partial<SongMetadata>;
      matches: SetlistSongMatch[];
      mode: 'link' | 'create' | 'skip';
      linkedSongId: string | null;
    };

const SEPARATOR_LINE_REGEX = /^(?:[-–—]{3,}|={3,}|\*{3,})$/;

const SET_HEADER_REGEX =
  /^(?:(?:#{1,4}\s*)?(?:\[)?(?:set|sada|blok|part|act|p[rř][ií]davek|encore|acoustic\s+set|electric\s+set|opening|opener|soundcheck|intermission|break|finale)(?:\s+(?:\d+|[ivx]+|[a-z]))?(?:\s*[:\-–—]\s*[^\]\n]{1,40})?(?:\])?\s*:?|(?:\d+\.)\s*(?:sada|set|blok)(?:\s*[:\-–—]\s*.{1,40})?)$/i;

function cleanDividerLabel(raw: string, nextDividerNum: number): string {
  const trimmed = raw.trim();
  if (SEPARATOR_LINE_REGEX.test(trimmed)) {
    return `Set ${nextDividerNum}`;
  }
  const stripped = trimmed
    .replace(/^#{1,4}\s*/, '')
    .replace(/^\[([^\]]+)\]$/, '$1')
    .replace(/:\s*$/, '')
    .trim();
  return stripped || `Set ${nextDividerNum}`;
}

export function isSetlistDividerLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) return false;
  if (SEPARATOR_LINE_REGEX.test(trimmed)) return true;
  if (/^#{1,4}\s+\S/.test(trimmed)) return true;
  return SET_HEADER_REGEX.test(trimmed);
}

/**
 * Parses a pasted setlist into Set Dividers (`Set 1`, `Sada 2`, `Encore`, `---`)
 * and song rows, matching existing active library songs first (`link`) and defaulting
 * missing songs to `create`.
 */
export function parsePastedSetlist(
  rawText: string,
  existingSongs: Song[],
  folders: Folder[],
  notation: ChordNotation = 'intl',
): ParsedSetlistRow[] {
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

  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const rows: ParsedSetlistRow[] = [];
  let dividerCount = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (isSetlistDividerLine(trimmed)) {
      dividerCount += 1;
      rows.push({
        id: crypto.randomUUID(),
        kind: 'divider',
        label: cleanDividerLabel(trimmed, dividerCount),
        included: true,
      });
      continue;
    }

    const parsedSong = parseSongListLine(trimmed, notation);
    if (!parsedSong) continue;

    const titleKey = normalizeSongMatchKey(parsedSong.title);
    const artistKey = parsedSong.artist ? normalizeSongMatchKey(parsedSong.artist) : '';
    const rawCandidates = titleKey ? (songsByKey.get(titleKey) ?? []) : [];

    const matches: SetlistSongMatch[] = [];
    for (const candidate of rawCandidates) {
      if (artistKey && candidate.metadata.artist) {
        const candArtistKey = normalizeSongMatchKey(candidate.metadata.artist);
        if (candArtistKey && candArtistKey !== artistKey) {
          continue;
        }
      }
      matches.push({
        songId: candidate.id,
        title: candidate.title,
        artist: candidate.metadata.artist,
        folderName: candidate.folderId
          ? (folderNameById.get(candidate.folderId) ?? 'Folder')
          : 'Unfiled',
      });
    }

    rows.push({
      id: parsedSong.id,
      kind: 'song',
      title: parsedSong.title,
      artist: parsedSong.artist,
      metadata: parsedSong.metadata,
      matches,
      mode: matches.length > 0 ? 'link' : 'create',
      linkedSongId: matches.length > 0 ? matches[0].songId : null,
    });
  }

  return rows;
}
