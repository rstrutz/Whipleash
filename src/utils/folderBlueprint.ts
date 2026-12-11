import {
  BLUEPRINT_BLOCK_TYPES,
  isUnknownSongBlock,
  type BlueprintBlockType,
  type FolderSongBlueprint,
  type KnownSongBlock,
  type Song,
} from '../db/schema';
import { normalizeFolderSongBlueprint } from '../sync/validators';

const BLUEPRINT_TYPE_SET = new Set<string>(BLUEPRINT_BLOCK_TYPES);

const BLUEPRINT_BLOCK_LABELS: Record<BlueprintBlockType, string> = {
  lyrics: 'Lyrics',
  chords: 'Chords',
  tab: 'ASCII Tab',
  notes: 'Notes',
};

/**
 * Extracts a zero-content FolderSongBlueprint from an existing song:
 * unique authoring block types in source order plus optional tuning,
 * instrument, and timeSignature. Never copies text, chords, or media.
 */
export function extractBlueprintFromSong(song: Song): FolderSongBlueprint | undefined {
  const blockTypes: BlueprintBlockType[] = [];
  const seen = new Set<string>();

  for (const block of song.blocks) {
    if (isUnknownSongBlock(block)) continue;
    if (BLUEPRINT_TYPE_SET.has(block.type) && !seen.has(block.type)) {
      seen.add(block.type);
      blockTypes.push(block.type as BlueprintBlockType);
    }
  }

  return normalizeFolderSongBlueprint({
    blockTypes,
    tuning: song.metadata.tuning,
    instrument: song.metadata.instrument,
    timeSignature: song.metadata.timeSignature,
  });
}

/**
 * Formats a concise dot-separated summary for NewSongModal (zero pill clouds).
 */
export function formatBlueprintSummary(blueprint: FolderSongBlueprint): string {
  const parts: string[] = [];
  if (blueprint.blockTypes.length > 0) {
    parts.push(blueprint.blockTypes.map((t) => BLUEPRINT_BLOCK_LABELS[t]).join(', '));
  }
  if (blueprint.tuning) parts.push(blueprint.tuning);
  if (blueprint.timeSignature) parts.push(blueprint.timeSignature);
  if (blueprint.instrument) parts.push(blueprint.instrument);
  return parts.join(' · ');
}

/**
 * Instantiates empty authoring SongBlocks for a newly created blueprinted song.
 */
export function createEmptyBlueprintBlocks(blueprint: FolderSongBlueprint): KnownSongBlock[] {
  return blueprint.blockTypes.map((type): KnownSongBlock => {
    const id = crypto.randomUUID();
    if (type === 'chords') {
      return { id, type: 'chords', title: '', sections: [] };
    }
    return { id, type, title: '', content: '' };
  });
}
