import type { MediaMeta } from '../db/schema';
import { WAVEFORM_DECODE_MAX_BYTES } from './waveformMath';

export const AUDIO_TO_TAB_MAX_BYTES = WAVEFORM_DECODE_MAX_BYTES; // 25 MB

export interface AudioToTabUrlInput {
  songId: string;
  blockId: string;
  loopEnabled: boolean;
  loopA: number | null;
  loopB: number | null;
}

export interface AudioToTabGuardInput {
  mediaMeta: MediaMeta | undefined;
  blobExists: boolean | undefined;
  loading: boolean;
  codecError: boolean;
}

export interface AudioToTabButtonState {
  disabled: boolean;
  disabledReason?: string;
}

/**
 * Builds the full-document handoff URL to `/audio-to-tab` while preserving any active
 * A-B loop pre-framing (`?fromSong=<songId>&block=<blockId>[&start=&end=]`).
 * Kept strictly independent of `src/transcribe/*` for 0 KB core route bundle bloat.
 */
export function buildAudioToTabHandoffUrl(input: AudioToTabUrlInput): string {
  const params = new URLSearchParams();
  params.set('fromSong', input.songId);
  params.set('block', input.blockId);

  if (
    input.loopEnabled &&
    input.loopA !== null &&
    input.loopB !== null &&
    Number.isFinite(input.loopA) &&
    Number.isFinite(input.loopB) &&
    input.loopB > input.loopA
  ) {
    const start = Math.max(0, Math.round(input.loopA * 10) / 10);
    const end = Math.round(input.loopB * 10) / 10;
    if (end > start) {
      params.set('start', String(start));
      params.set('end', String(end));
    }
  }

  return `/audio-to-tab?${params.toString()}`;
}

/**
 * Evaluates whether the inline `Audio to Tab` button should be disabled and returns
 * plain musician tooltip copy when audio is remote-only, exceeds 25 MB, or unreadable.
 */
export function getAudioToTabButtonState(input: AudioToTabGuardInput): AudioToTabButtonState {
  if (
    input.mediaMeta?.syncStatus === 'remote-only' ||
    (input.blobExists === false && input.loading === false)
  ) {
    return {
      disabled: true,
      disabledReason: 'Download this audio track first to draft a tab.',
    };
  }

  if (input.mediaMeta?.size !== undefined && input.mediaMeta.size > AUDIO_TO_TAB_MAX_BYTES) {
    return {
      disabled: true,
      disabledReason: 'Files over 25 MB are too large to turn into tab on this device.',
    };
  }

  if (input.loading) {
    return {
      disabled: true,
      disabledReason: 'Loading audio from this device.',
    };
  }

  if (input.codecError) {
    return {
      disabled: true,
      disabledReason: 'This audio format cannot be opened in Audio to Tab on this device.',
    };
  }

  return { disabled: false };
}
