export const VOICE_MEMO_MAX_DURATION_SEC = 15 * 60; // 15 minutes
export const VOICE_MEMO_MAX_BYTES = 25 * 1024 * 1024; // 25 MB hard cap
export const VOICE_MEMO_SOFT_STOP_BYTES = Math.floor(24.5 * 1024 * 1024);

/**
 * Preferred Voice Memo recording MIME order:
 * - Prefer MP4/AAC first for cross-device iOS Safari playback compatibility
 * - Fall back to WebM only when MP4 recording is unsupported by the browser
 */
export const VOICE_MEMO_MIME_PREFERENCE = [
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/webm;codecs=opus',
  'audio/webm',
] as const;

export type VoiceMemoExt = 'm4a' | 'webm';

export interface VoiceMemoMimeChoice {
  mimeType: string;
  baseMime: string;
  ext: VoiceMemoExt;
  isWebmFallback: boolean;
}

export type VoiceMemoAutoStopReason = 'duration' | 'size' | null;

export function selectVoiceMemoMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): VoiceMemoMimeChoice {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (m: string) => {
          try {
            return MediaRecorder.isTypeSupported(m);
          } catch {
            return false;
          }
        }
      : undefined);

  if (checker) {
    for (const candidate of VOICE_MEMO_MIME_PREFERENCE) {
      if (checker(candidate)) {
        const isWebm = candidate.startsWith('audio/webm');
        return {
          mimeType: candidate,
          baseMime: isWebm ? 'audio/webm' : 'audio/mp4',
          ext: isWebm ? 'webm' : 'm4a',
          isWebmFallback: isWebm,
        };
      }
    }
  }

  return {
    mimeType: '',
    baseMime: 'audio/mp4',
    ext: 'm4a',
    isWebmFallback: false,
  };
}

export function resolveRecordedBlobMetadata(
  actualMime: string | undefined,
  fallback: VoiceMemoMimeChoice,
): { baseMime: string; ext: VoiceMemoExt } {
  const lowered = (actualMime ?? '').trim().toLowerCase();
  if (lowered.includes('webm')) {
    return { baseMime: 'audio/webm', ext: 'webm' };
  }
  if (lowered.includes('mp4') || lowered.includes('aac') || lowered.includes('m4a')) {
    return { baseMime: 'audio/mp4', ext: 'm4a' };
  }
  return { baseMime: fallback.baseMime, ext: fallback.ext };
}

export function shouldAutoStopVoiceMemo(
  elapsedSeconds: number,
  accumulatedBytes: number,
): VoiceMemoAutoStopReason {
  if (elapsedSeconds >= VOICE_MEMO_MAX_DURATION_SEC) {
    return 'duration';
  }
  if (accumulatedBytes >= VOICE_MEMO_SOFT_STOP_BYTES) {
    return 'size';
  }
  return null;
}

export function formatRecordingTimer(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatDefaultVoiceMemoTitle(now: Date = new Date()): string {
  const month = SHORT_MONTHS[now.getMonth()] ?? 'Jan';
  const day = now.getDate();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `Voice Memo · ${month} ${day}, ${hh}:${mm}`;
}

export function buildVoiceMemoFileName(
  rawTitle: string,
  ext: VoiceMemoExt,
  now: Date = new Date(),
): string {
  const cleaned = rawTitle
    .trim()
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 64)
    .trim();

  if (cleaned.length > 0) {
    const lower = cleaned.toLowerCase();
    if (lower.endsWith(`.${ext}`)) {
      return cleaned;
    }
    return `${cleaned}.${ext}`;
  }

  const yyyy = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `Voice Memo ${yyyy}-${mo}-${dd} ${hh}-${mm}.${ext}`;
}
