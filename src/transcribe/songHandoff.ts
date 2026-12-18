import type { AudioBlock } from '../db/schema';
import type { SongHandoffContext } from './types';

export type SongAudioHandoffResult =
  | {
      status: 'ready';
      file: File;
      fileName: string;
      songContext: SongHandoffContext;
    }
  | {
      status: 'remote-only';
      songTitle: string;
      fileName: string;
    }
  | {
      status: 'not-found';
      songTitle?: string;
    };

/**
 * Lazily opens WhipleashDB ONLY when /audio-to-tab receives `?fromSong=&block=`.
 * Reads strictly that song's title/tuning and single target audio blob (Guardrail #2).
 */
export async function loadSongAudioHandoff(
  songId: string,
  blockId: string,
): Promise<SongAudioHandoffResult> {
  const { db } = await import('../db');

  const song = await db.songs.get(songId);
  if (!song || song.deletedAt) {
    return { status: 'not-found' };
  }

  const targetBlock = song.blocks.find(
    (b): b is AudioBlock =>
      b.id === blockId && !('__unknownRaw' in b && b.__unknownRaw === true) && b.type === 'audio',
  );
  if (!targetBlock) {
    return { status: 'not-found', songTitle: song.title };
  }

  const [meta, blobRecord] = await Promise.all([
    db.mediaMeta.get(targetBlock.mediaId),
    db.mediaBlobs.get(targetBlock.mediaId),
  ]);

  const fileName = meta?.name || targetBlock.fileName || 'Audio Track';

  if (!blobRecord) {
    if (meta?.syncStatus === 'remote-only') {
      return {
        status: 'remote-only',
        songTitle: song.title,
        fileName,
      };
    }
    return { status: 'not-found', songTitle: song.title };
  }

  const mimeType = meta?.mimeType || 'audio/mp4';
  const file = new File([blobRecord.data], fileName, { type: mimeType });

  return {
    status: 'ready',
    file,
    fileName,
    songContext: {
      songId: song.id,
      blockId: targetBlock.id,
      songTitle: song.title,
      tuning: song.metadata.tuning,
      instrument: song.metadata.instrument,
      capo: song.metadata.capo,
    },
  };
}
