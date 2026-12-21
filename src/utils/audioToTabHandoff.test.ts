import { describe, expect, it } from 'vitest';
import type { MediaMeta } from '../db/schema';
import {
  AUDIO_TO_TAB_MAX_BYTES,
  buildAudioToTabHandoffUrl,
  getAudioToTabButtonState,
} from './audioToTabHandoff';

function makeMeta(overrides: Partial<MediaMeta> = {}): MediaMeta {
  return {
    mediaId: 'm-audio-1',
    name: 'riff.m4a',
    mimeType: 'audio/mp4',
    size: 2 * 1024 * 1024,
    syncStatus: 'local-only',
    ...overrides,
  };
}

describe('audioToTabHandoff', () => {
  it('builds /audio-to-tab handoff URL without loop params when loop is inactive', () => {
    expect(
      buildAudioToTabHandoffUrl({
        songId: 'song-1',
        blockId: 'blk-audio',
        loopEnabled: false,
        loopA: 12.34,
        loopB: 28.91,
      }),
    ).toBe('/audio-to-tab?fromSong=song-1&block=blk-audio');
  });

  it('preserves active A-B loop pre-framing rounded to 0.1s', () => {
    expect(
      buildAudioToTabHandoffUrl({
        songId: 'song-1',
        blockId: 'blk-audio',
        loopEnabled: true,
        loopA: 12.34,
        loopB: 28.96,
      }),
    ).toBe('/audio-to-tab?fromSong=song-1&block=blk-audio&start=12.3&end=29');
  });

  it('omits invalid or inverted A-B loop bounds cleanly', () => {
    expect(
      buildAudioToTabHandoffUrl({
        songId: 'song-1',
        blockId: 'blk-audio',
        loopEnabled: true,
        loopA: 30,
        loopB: 10,
      }),
    ).toBe('/audio-to-tab?fromSong=song-1&block=blk-audio');
  });

  it('disables with plain musician tooltip when remote-only or missing locally', () => {
    const remoteState = getAudioToTabButtonState({
      mediaMeta: makeMeta({ syncStatus: 'remote-only' }),
      blobExists: false,
      loading: false,
      codecError: false,
    });
    expect(remoteState.disabled).toBe(true);
    expect(remoteState.disabledReason).toContain('Download');

    const missingBlob = getAudioToTabButtonState({
      mediaMeta: makeMeta({ syncStatus: 'synced' }),
      blobExists: false,
      loading: false,
      codecError: false,
    });
    expect(missingBlob.disabled).toBe(true);
  });

  it('disables with plain musician tooltip when audio exceeds 25 MB', () => {
    const exactLimit = getAudioToTabButtonState({
      mediaMeta: makeMeta({ size: AUDIO_TO_TAB_MAX_BYTES }),
      blobExists: true,
      loading: false,
      codecError: false,
    });
    expect(exactLimit.disabled).toBe(false);

    const overLimit = getAudioToTabButtonState({
      mediaMeta: makeMeta({ size: AUDIO_TO_TAB_MAX_BYTES + 1 }),
      blobExists: true,
      loading: false,
      codecError: false,
    });
    expect(overLimit.disabled).toBe(true);
    expect(overLimit.disabledReason).toContain('25 MB');
  });

  it('enables cleanly for cached local audio <= 25 MB', () => {
    const ready = getAudioToTabButtonState({
      mediaMeta: makeMeta({ size: 1_500_000, syncStatus: 'synced' }),
      blobExists: true,
      loading: false,
      codecError: false,
    });
    expect(ready).toEqual({ disabled: false });
  });
});
