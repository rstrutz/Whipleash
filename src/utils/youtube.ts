export interface ParsedYouTubeUrl {
  videoId: string;
  startSeconds: number;
  embedUrl: string;
}

const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

/**
 * Parses YouTube timestamp query values:
 * - Pure integer seconds: "90" -> 90
 * - Shorthand notation: "90s", "1m30s", "1h2m3s", "2m"
 */
export function parseYouTubeTimestamp(raw: string | null): number {
  if (!raw) return 0;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return 0;

  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs > 0 ? Math.floor(secs) : 0;
  }

  const match = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!match) return 0;
  const [, hStr, mStr, sStr] = match;
  if (!hStr && !mStr && !sStr) return 0;

  const hours = hStr ? Number(hStr) : 0;
  const mins = mStr ? Number(mStr) : 0;
  const secs = sStr ? Number(sStr) : 0;
  const total = hours * 3600 + mins * 60 + secs;
  return Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
}

/**
 * Parses standard YouTube URLs:
 * - youtube.com/watch?v=<id>
 * - youtu.be/<id>
 * - youtube.com/shorts/<id>
 * - youtube.com/embed/<id> / youtube-nocookie.com/embed/<id>
 * Plus optional ?t= / &t= / ?start= timestamps.
 */
export function parseYouTubeUrl(rawUrl: string): ParsedYouTubeUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const segments = url.pathname.split('/').filter(Boolean);
  let videoId: string | null = null;

  if (host === 'youtu.be') {
    videoId = segments[0] ?? null;
  } else if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    if (segments[0] === 'watch') {
      videoId = url.searchParams.get('v');
    } else if (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live') {
      videoId = segments[1] ?? null;
    }
  } else {
    return null;
  }

  if (!videoId || !VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }

  const timeParam = url.searchParams.get('t') ?? url.searchParams.get('start');
  const startSeconds = parseYouTubeTimestamp(timeParam);
  const embedUrl =
    startSeconds > 0
      ? `https://www.youtube-nocookie.com/embed/${videoId}?start=${startSeconds}`
      : `https://www.youtube-nocookie.com/embed/${videoId}`;

  return { videoId, startSeconds, embedUrl };
}

export function formatSecondsClock(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0:00';
  const whole = Math.floor(totalSeconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
