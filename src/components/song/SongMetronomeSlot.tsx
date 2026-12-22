import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ChevronDown, Gauge } from 'lucide-react';
import type { Song } from '../../db/schema';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import { parseTimeSignature } from '../../music/metronomeMeter';
import { metronomeEngine } from '../../utils/metronomeEngine';
import { MetronomeOptionsBody } from './MetronomeOptionsPanel';

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 10;

interface SongMetronomeSlotProps {
  song: Song;
  isDesktop: boolean;
  readOnly?: boolean;
  variant?: 'default' | 'stage';
  iconOnly?: boolean;
  optionsOpen: boolean;
  onOpenOptions: () => void;
  onCloseOptions: () => void;
  onRequestSetTempo: () => void;
}

/**
 * Song-Native Metronome Header Slot (Desktop split pill & Mobile 44x44+ header control):
 * - 1-tap Play/Stop if `song.metadata.bpm` is set, else opens `<SetSongTempoModal>`
 * - Desktop: subtle `▾` caret OR right-click opens Layer-1 Metronome Options popover
 * - Mobile: long-press opens Mobile `<Modal mobileSheet>` (also accessible via Song Info)
 * - Web Animations beat pulse runs inside the button ref (respects prefers-reduced-motion,
 *   zero layout shift, no `SongPage` re-renders on tick)
 */
export function SongMetronomeSlot({
  song,
  isDesktop,
  readOnly = false,
  variant = 'default',
  iconOnly = false,
  optionsOpen,
  onOpenOptions,
  onCloseOptions,
  onRequestSetTempo,
}: SongMetronomeSlotProps) {
  const snap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const pulseRingRef = useRef<HTMLSpanElement>(null);
  const reactId = useId();
  const popoverId = `metronome-options-popover-${reactId}`;

  // Track last synced song metadata so live tap-tempo updates aren't clobbered during 700ms debounce
  const lastSyncedRef = useRef<{
    songId: string;
    bpm: number | undefined;
    timeSignature: string | undefined;
  } | null>(null);

  // Sync song-to-song BPM & Time Signature (smooth adoption if set; clean stop if unset)
  useEffect(() => {
    const prev = lastSyncedRef.current;
    if (
      prev &&
      prev.songId === song.id &&
      prev.bpm === song.metadata.bpm &&
      prev.timeSignature === song.metadata.timeSignature
    ) {
      return;
    }
    lastSyncedRef.current = {
      songId: song.id,
      bpm: song.metadata.bpm,
      timeSignature: song.metadata.timeSignature,
    };
    metronomeEngine.syncSongTempo(song.metadata.bpm, song.metadata.timeSignature);
  }, [song.id, song.metadata.bpm, song.metadata.timeSignature]);

  // Imperative zero-re-render Web Animations beat pulse inside the header button
  useEffect(() => {
    return metronomeEngine.subscribeBeat((evt) => {
      const el = pulseRingRef.current;
      if (!el || typeof el.animate !== 'function') return;

      const prefersReduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (prefersReduced) {
        el.animate(
          [
            { opacity: evt.tier === 'strong' ? 0.55 : 0.3 },
            { opacity: 0.12 },
          ],
          { duration: 180, easing: 'ease-out' },
        );
        return;
      }

      const peakScale = evt.tier === 'strong' ? 1.06 : evt.tier === 'secondary' ? 1.04 : 1.02;
      const peakOpacity = evt.tier === 'strong' ? 0.85 : evt.tier === 'secondary' ? 0.58 : 0.38;

      el.animate(
        [
          { opacity: peakOpacity, transform: `scale(${peakScale})` },
          { opacity: 0.08, transform: 'scale(1)' },
        ],
        { duration: 210, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      );
    });
  }, []);

  // Desktop Layer-1 Esc registration for Metronome Options popover (closing NEVER stops click)
  useRegisterDismissibleDropdown(popoverId, isDesktop && optionsOpen, onCloseOptions);

  // Close Desktop popover on outside pointer click
  useEffect(() => {
    if (!isDesktop || !optionsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onCloseOptions();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isDesktop, optionsOpen, onCloseOptions]);

  const hasBpm = song.metadata.bpm !== undefined;
  const showActiveControl = hasBpm || snap.isPlaying;
  const displayBpm = snap.isPlaying
    ? snap.bpm
    : readOnly && hasBpm
      ? snap.bpm
      : song.metadata.bpm;
  const activeMeter = readOnly
    ? snap.timeSignature
    : parseTimeSignature(song.metadata.timeSignature).label;

  const handlePrimaryToggle = () => {
    if (snap.isPlaying) {
      metronomeEngine.stop();
      return;
    }
    if (song.metadata.bpm !== undefined) {
      const startBpm = readOnly ? snap.bpm : song.metadata.bpm;
      const startSig = readOnly ? snap.timeSignature : song.metadata.timeSignature;
      void metronomeEngine.start(startBpm, startSig);
    } else {
      onRequestSetTempo();
    }
  };

  const handleDesktopContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    if (optionsOpen) {
      onCloseOptions();
    } else {
      onOpenOptions();
    }
  };

  // Mobile long-press gesture detector (opens Mobile Metronome Options sheet)
  const longPressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  };

  useEffect(() => clearLongPress, []);

  const handleMobilePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    longPressFiredRef.current = false;
    pressOriginRef.current = { x: e.clientX, y: e.clientY };
    clearLongPress();
    pressOriginRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      longPressFiredRef.current = true;
      onOpenOptions();
    }, LONG_PRESS_MS);
  };

  const handleMobilePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const origin = pressOriginRef.current;
    if (!origin) return;
    if (
      Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > LONG_PRESS_MOVE_PX
    ) {
      clearLongPress();
    }
  };

  const handleMobileClick = () => {
    clearLongPress();
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    handlePrimaryToggle();
  };

  if (!isDesktop) {
    return (
      <button
        type="button"
        data-testid="mobile-metronome-slot"
        data-playing={String(snap.isPlaying)}
        data-bpm={displayBpm !== undefined ? String(displayBpm) : ''}
        data-meter={activeMeter}
        aria-pressed={snap.isPlaying}
        aria-label={
          showActiveControl
            ? snap.isPlaying
              ? `Stop metronome (${displayBpm} BPM, ${activeMeter})`
              : `Start metronome (${displayBpm} BPM, ${activeMeter}). Long press for options.`
            : readOnly
              ? 'Start ephemeral session metronome'
              : 'Set song tempo for metronome'
        }
        onPointerDown={handleMobilePointerDown}
        onPointerMove={handleMobilePointerMove}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenOptions();
        }}
        onClick={handleMobileClick}
        className={`relative inline-flex h-11 min-w-[44px] shrink-0 select-none items-center justify-center gap-1 overflow-hidden rounded-lg px-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
          snap.isPlaying
            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
            : hasBpm
              ? 'text-ink-primary hover:bg-surface-2'
              : 'text-ink-muted hover:bg-surface-2 hover:text-ink-primary'
        }`}
      >
        <span
          ref={pulseRingRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0.5 rounded-md border-2 border-accent opacity-0"
        />
        <Gauge className="relative h-4 w-4 shrink-0" />
        {!iconOnly && displayBpm !== undefined && (
          <span className="relative text-[11px] font-semibold tabular-nums leading-none">
            {displayBpm}
          </span>
        )}
      </button>
    );
  }

  const isStage = variant === 'stage';

  // Desktop: compact split pill when BPM is set or ephemeral click is playing (+ right-click anywhere), or single BPM setup button
  return (
    <div ref={containerRef} className="relative inline-flex shrink-0 items-center">
      {showActiveControl ? (
        <div
          onContextMenu={handleDesktopContextMenu}
          className={`inline-flex items-center overflow-hidden rounded-md border transition-colors ${
            isStage ? 'fine-md:h-9' : 'fine-md:h-8'
          } ${
            snap.isPlaying
              ? 'border-accent-border bg-accent-soft text-accent'
              : 'border-border-subtle bg-surface-2 text-ink-primary'
          }`}
        >
          <button
            type="button"
            data-testid="song-metronome-slot"
            data-playing={String(snap.isPlaying)}
            data-bpm={displayBpm !== undefined ? String(displayBpm) : ''}
            data-meter={activeMeter}
            aria-pressed={snap.isPlaying}
            onClick={handlePrimaryToggle}
            title={
              snap.isPlaying
                ? `Stop Metronome (${displayBpm} BPM · ${activeMeter}) [M]`
                : `Start Metronome (${displayBpm} BPM · ${activeMeter}) [M] · Right-click for options`
            }
            aria-label={
              snap.isPlaying
                ? `Stop metronome (${displayBpm} BPM, ${activeMeter})`
                : `Start metronome (${displayBpm} BPM, ${activeMeter})`
            }
            className={`relative inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1.5 overflow-hidden tabular-nums transition-colors hover:bg-surface-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent fine-md:h-full fine-md:min-h-0 fine-md:min-w-0 ${
              isStage ? 'px-2.5 text-sm font-semibold lg:text-base' : 'px-2 text-xs font-semibold'
            }`}
          >
            <span
              ref={pulseRingRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0.5 rounded-md bg-accent/25 opacity-0"
            />
            <Gauge className={isStage ? 'relative h-4 w-4 shrink-0' : 'relative h-3.5 w-3.5 shrink-0'} />
            <span className="relative">{displayBpm}</span>
            {isStage && (
              <span className="relative text-[11px] font-semibold uppercase tracking-wide opacity-80">
                BPM
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="metronome-options-trigger"
            aria-haspopup="dialog"
            aria-expanded={optionsOpen}
            aria-controls={optionsOpen ? popoverId : undefined}
            aria-label="Metronome options"
            title="Metronome options"
            onClick={() => (optionsOpen ? onCloseOptions() : onOpenOptions())}
            className={`inline-flex min-h-[44px] w-11 select-none items-center justify-center border-l transition-colors hover:bg-surface-hover/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent fine-md:h-full fine-md:min-h-0 fine-md:w-6 ${
              snap.isPlaying ? 'border-accent-border' : 'border-border-subtle text-ink-secondary'
            }`}
          >
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          data-testid="song-metronome-slot"
          data-playing="false"
          data-bpm=""
          data-meter={activeMeter}
          onClick={handlePrimaryToggle}
          onContextMenu={handleDesktopContextMenu}
          title="Set Song Tempo & Metronome (M)"
          aria-label="Set song tempo for metronome"
          className="relative inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-1.5 overflow-hidden rounded-md border border-border-subtle bg-surface-2 px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:min-w-0"
        >
          <span
            ref={pulseRingRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0.5 rounded-md bg-accent/25 opacity-0"
          />
          <Gauge className="relative h-3.5 w-3.5 shrink-0" />
          <span className="relative hidden lg:inline">BPM</span>
        </button>
      )}

      {optionsOpen && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Metronome options"
          data-testid="metronome-options-popover"
          className="absolute right-0 top-full z-50 mt-1.5 w-[min(320px,calc(100vw-1.5rem))] rounded-xl border border-border-subtle bg-surface-1 p-3.5 shadow-2xl"
        >
          <MetronomeOptionsBody
            song={song}
            readOnly={readOnly}
            onClose={onCloseOptions}
            showHeader
          />
        </div>
      )}
    </div>
  );
}
