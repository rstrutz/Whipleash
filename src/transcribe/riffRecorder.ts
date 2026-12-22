import {
  MOBILE_SAFARI_MAX_SELECTION_SEC,
  detectDeviceTier,
  type DeviceTierEnvironment,
} from './deviceTier';
import {
  VOICE_MEMO_MAX_BYTES,
  VOICE_MEMO_SOFT_STOP_BYTES,
  type VoiceMemoExt,
} from '../utils/voiceMemo';

export const RIFF_RECORDER_MOBILE_MAX_SEC = MOBILE_SAFARI_MAX_SELECTION_SEC; // 180s (3:00)
export const RIFF_RECORDER_MAX_BYTES = VOICE_MEMO_MAX_BYTES; // 25 MB
export const RIFF_RECORDER_SOFT_STOP_BYTES = VOICE_MEMO_SOFT_STOP_BYTES; // 24.5 MB

export interface RiffRecorderLimits {
  /** `180` (3:00) on mobile / Safari / iOS WebKit; `null` (byte-capped only) on capable desktop. */
  maxDurationSec: number | null;
  maxBytes: number;
  softStopBytes: number;
}

export type RiffRecorderAutoStopReason = 'duration' | 'size' | null;

export function getRiffRecorderLimits(env?: DeviceTierEnvironment): RiffRecorderLimits {
  const tier = detectDeviceTier(env);
  const capped = tier.isMobileOrTouch || tier.isSafariOrWebKit;
  return {
    maxDurationSec: capped ? RIFF_RECORDER_MOBILE_MAX_SEC : null,
    maxBytes: RIFF_RECORDER_MAX_BYTES,
    softStopBytes: RIFF_RECORDER_SOFT_STOP_BYTES,
  };
}

export function shouldAutoStopRiffRecording(
  elapsedSeconds: number,
  accumulatedBytes: number,
  limits: RiffRecorderLimits,
): RiffRecorderAutoStopReason {
  if (limits.maxDurationSec !== null && elapsedSeconds >= limits.maxDurationSec) {
    return 'duration';
  }
  if (accumulatedBytes >= limits.softStopBytes) {
    return 'size';
  }
  return null;
}

export function isRiffRecordingSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  );
}

export function buildRecordedRiffFileName(ext: VoiceMemoExt, now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `Recorded Riff ${yyyy}-${mo}-${dd} ${hh}-${mm}.${ext}`;
}
