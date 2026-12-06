import { useEffect } from 'react';

export interface ActiveAudioMediaSessionState {
  songId: string;
  songTitle: string;
  artist?: string;
  trackLabel: string;
  coverUrl?: string | null;
  isPlaying: boolean;
  duration: number;
  currentTime: number;
  playbackRate: number;
}

export interface AudioMediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward: (offsetSeconds: number) => void;
  onSeekForward: (offsetSeconds: number) => void;
  onSeekTo: (seconds: number) => void;
}

function safeSetActionHandler(
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null,
): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler(action, handler);
  } catch {
    // Ignore unsupported MediaSession actions on older browsers
  }
}

function clearMediaSession(): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
  } catch {
    // Ignore read-only/unsupported environments
  }
  safeSetActionHandler('play', null);
  safeSetActionHandler('pause', null);
  safeSetActionHandler('seekbackward', null);
  safeSetActionHandler('seekforward', null);
  safeSetActionHandler('seekto', null);
  safeSetActionHandler('previoustrack', null);
  safeSetActionHandler('nexttrack', null);
  try {
    if (typeof navigator.mediaSession.setPositionState === 'function') {
      navigator.mediaSession.setPositionState();
    }
  } catch {
    // Ignore unsupported position clear
  }
}

/**
 * iOS-optimized MediaSession integration for Practice Audio:
 * - Registers play, pause, seekbackward (-5s), seekforward (+5s), seekto
 * - Explicitly sets previoustrack: null and nexttrack: null so iOS Lock Screen
 *   renders ±5s jump buttons instead of disabled prev/next arrows
 * - Clamps setPositionState strictly to finite [0, duration]
 * - Resets cleanly on song switch, SongPage unmount, or when no AudioBlock is active
 */
export function useAudioMediaSession(
  active: ActiveAudioMediaSessionState | null,
  handlers: AudioMediaSessionHandlers,
): void {
  const { onPlay, onPause, onSeekBackward, onSeekForward, onSeekTo } = handlers;

  const hasActive = active !== null;
  const songId = active?.songId ?? '';
  const songTitle = active?.songTitle ?? '';
  const artist = active?.artist ?? '';
  const trackLabel = active?.trackLabel ?? '';
  const coverUrl = active?.coverUrl ?? null;
  const isPlaying = active?.isPlaying ?? false;
  const duration = active?.duration ?? 0;
  const currentTime = active?.currentTime ?? 0;
  const playbackRate = active?.playbackRate ?? 1.0;

  // Bind metadata & action handlers whenever active track or song identity changes
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    if (!hasActive) {
      clearMediaSession();
      return;
    }

    try {
      if (typeof MediaMetadata !== 'undefined') {
        const artwork: MediaImage[] = coverUrl
          ? [{ src: coverUrl, sizes: '256x256' }]
          : [];
        navigator.mediaSession.metadata = new MediaMetadata({
          title: songTitle,
          artist: artist.trim() || 'Whipleash',
          album: trackLabel,
          artwork,
        });
      }
    } catch {
      // Ignore MediaMetadata construction issues in headless environments
    }

    safeSetActionHandler('play', () => onPlay());
    safeSetActionHandler('pause', () => onPause());
    safeSetActionHandler('seekbackward', (details) => {
      const offset =
        typeof details?.seekOffset === 'number' &&
        Number.isFinite(details.seekOffset) &&
        details.seekOffset > 0
          ? details.seekOffset
          : 5;
      onSeekBackward(offset);
    });
    safeSetActionHandler('seekforward', (details) => {
      const offset =
        typeof details?.seekOffset === 'number' &&
        Number.isFinite(details.seekOffset) &&
        details.seekOffset > 0
          ? details.seekOffset
          : 5;
      onSeekForward(offset);
    });
    safeSetActionHandler('seekto', (details) => {
      if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        onSeekTo(details.seekTime);
      }
    });
    // Explicitly null out prev/next track so iOS Lock Screen shows ±5s skip controls
    safeSetActionHandler('previoustrack', null);
    safeSetActionHandler('nexttrack', null);
  }, [
    hasActive,
    songId,
    songTitle,
    artist,
    trackLabel,
    coverUrl,
    onPlay,
    onPause,
    onSeekBackward,
    onSeekForward,
    onSeekTo,
  ]);

  // Update playbackState & finite-clamped position state
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !hasActive) return;

    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch {
      // Ignore unsupported playbackState assignment
    }

    if (
      typeof navigator.mediaSession.setPositionState === 'function' &&
      Number.isFinite(duration) &&
      duration > 0 &&
      Number.isFinite(currentTime) &&
      Number.isFinite(playbackRate) &&
      playbackRate > 0
    ) {
      const clampedPosition = Math.min(duration, Math.max(0, currentTime));
      try {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate,
          position: clampedPosition,
        });
      } catch {
        // Ignore transient MediaSession position state errors
      }
    }
  }, [hasActive, isPlaying, duration, currentTime, playbackRate]);

  // Clean reset on unmount (leaving SongPage or song switch remount)
  useEffect(() => {
    return () => {
      clearMediaSession();
    };
  }, []);
}
