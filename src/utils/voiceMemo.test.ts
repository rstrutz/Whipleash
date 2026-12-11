import { describe, expect, it } from 'vitest';
import {
  VOICE_MEMO_MAX_DURATION_SEC,
  VOICE_MEMO_SOFT_STOP_BYTES,
  buildVoiceMemoFileName,
  formatRecordingTimer,
  resolveRecordedBlobMetadata,
  selectVoiceMemoMimeType,
  shouldAutoStopVoiceMemo,
} from './voiceMemo';

describe('Phase 2.1-4: Voice Memo MIME negotiation, filename builder & safety caps', () => {
  it('prefers MP4/AAC first for iOS Safari compatibility and falls back to WebM only when MP4 is unsupported', () => {
    const safariLike = selectVoiceMemoMimeType(
      (mime) => mime === 'audio/mp4;codecs=mp4a.40.2' || mime === 'audio/mp4',
    );
    expect(safariLike).toEqual({
      mimeType: 'audio/mp4;codecs=mp4a.40.2',
      baseMime: 'audio/mp4',
      ext: 'm4a',
      isWebmFallback: false,
    });

    const plainMp4 = selectVoiceMemoMimeType((mime) => mime === 'audio/mp4');
    expect(plainMp4).toEqual({
      mimeType: 'audio/mp4',
      baseMime: 'audio/mp4',
      ext: 'm4a',
      isWebmFallback: false,
    });

    const webmOnly = selectVoiceMemoMimeType(
      (mime) => mime === 'audio/webm;codecs=opus' || mime === 'audio/webm',
    );
    expect(webmOnly).toEqual({
      mimeType: 'audio/webm;codecs=opus',
      baseMime: 'audio/webm',
      ext: 'webm',
      isWebmFallback: true,
    });

    const noneSupported = selectVoiceMemoMimeType(() => false);
    expect(noneSupported.mimeType).toBe('');
    expect(noneSupported.ext).toBe('m4a');
    expect(noneSupported.isWebmFallback).toBe(false);
  });

  it('normalizes actual recorded MIME metadata cleanly', () => {
    const fallback = selectVoiceMemoMimeType(() => false);
    expect(resolveRecordedBlobMetadata('audio/webm;codecs=opus', fallback)).toEqual({
      baseMime: 'audio/webm',
      ext: 'webm',
    });
    expect(resolveRecordedBlobMetadata('audio/mp4;codecs=mp4a.40.2', fallback)).toEqual({
      baseMime: 'audio/mp4',
      ext: 'm4a',
    });
  });

  it('enforces 15-minute duration and ~25 MB byte safety auto-stop caps', () => {
    expect(shouldAutoStopVoiceMemo(0, 0)).toBeNull();
    expect(shouldAutoStopVoiceMemo(VOICE_MEMO_MAX_DURATION_SEC - 1, VOICE_MEMO_SOFT_STOP_BYTES - 1)).toBeNull();
    expect(shouldAutoStopVoiceMemo(VOICE_MEMO_MAX_DURATION_SEC, 1024)).toBe('duration');
    expect(shouldAutoStopVoiceMemo(120, VOICE_MEMO_SOFT_STOP_BYTES)).toBe('size');
  });

  it('formats timers and sanitizes filenames deterministically', () => {
    expect(formatRecordingTimer(0)).toBe('00:00');
    expect(formatRecordingTimer(65)).toBe('01:05');
    expect(formatRecordingTimer(900)).toBe('15:00');

    expect(buildVoiceMemoFileName('Chorus Harmony / Take 2', 'm4a')).toBe(
      'Chorus Harmony Take 2.m4a',
    );
    expect(buildVoiceMemoFileName('riff.webm', 'webm')).toBe('riff.webm');
    expect(buildVoiceMemoFileName('   ', 'm4a', new Date(2026, 11, 11, 18, 45))).toBe(
      'Voice Memo 2026-12-11 18-45.m4a',
    );
  });
});
