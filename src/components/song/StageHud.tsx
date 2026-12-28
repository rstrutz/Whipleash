import { useState } from 'react';
import {
  ArrowDownUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDown,
  Eye,
  EyeOff,
  Footprints,
  LogOut,
  Monitor,
  Moon,
  Music2,
  Pause,
  Search,
  SkipForward,
  Sun,
  SunMedium,
} from 'lucide-react';
import type { Song } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useOverlay } from '../../context/OverlayContext';
import { useSongTranspose } from '../../context/SongTransposeContext';
import { useTheme } from '../../context/ThemeContext';
import type { AutoScrollController } from '../../hooks/useAutoScroll';
import type { TraversalNeighbor, TraversalState } from '../../utils/traversal';
import type { StagePedalMode } from '../../utils/stagePrefs';
import { useWakeLockStatus, wakeLockController, type WakeLockStatus } from '../../utils/wakeLock';
import { Modal } from '../ui/Modal';
import { AutoScrollControls } from './AutoScrollControls';
import { SongMetronomeSlot } from './SongMetronomeSlot';
import { SongTransposeControls, SongTransposeTrigger } from './SongTransposeBar';

interface StageHudProps {
  song: Song;
  isDesktop: boolean;
  hudHidden: boolean;
  onHideHud: () => void;
  onShowHud: () => void;
  onExitStage: () => void;
  traversal: TraversalState | null;
  onNavigateNeighbor: (neighbor: TraversalNeighbor | null | undefined) => void;
  activeGigCue?: string;
  pedalMode: StagePedalMode;
  onTogglePedalMode: () => void;
  metronomeOptionsOpen: boolean;
  onOpenMetronomeOptions: () => void;
  onCloseMetronomeOptions: () => void;
  onRequestSetTempo: () => void;
  autoScroll: AutoScrollController;
  mobileScrollBarOpen: boolean;
  onToggleMobileAutoScroll: () => void;
}

const TEXT_SCALE_SHORT: Record<string, string> = {
  sm: 'S',
  md: 'M',
  lg: 'L',
  xl: 'XL',
};

function getScreenAwakeMeta(status: WakeLockStatus): {
  label: string;
  shortLabel: string;
  title: string;
  active: boolean;
  canRetry: boolean;
} {
  switch (status) {
    case 'active':
      return {
        label: 'Stay Awake',
        shortLabel: 'Awake',
        title: 'Screen will stay awake during Stage Mode',
        active: true,
        canRetry: false,
      };
    case 'reacquiring':
      return {
        label: 'Auto-Sleep',
        shortLabel: 'Sleep',
        title: 'Stay awake paused. Tap to keep screen awake.',
        active: false,
        canRetry: true,
      };
    case 'denied':
      return {
        label: 'Stay awake blocked',
        shortLabel: 'Sleep',
        title: 'Stay awake blocked by browser. Tap to retry.',
        active: false,
        canRetry: true,
      };
    case 'unsupported':
      return {
        label: 'Auto-Sleep',
        shortLabel: 'Sleep',
        title: 'Auto-Sleep (this browser cannot keep the screen awake)',
        active: false,
        canRetry: false,
      };
    case 'idle':
    default:
      return {
        label: 'Auto-Sleep',
        shortLabel: 'Sleep',
        title: 'Auto-Sleep. Tap to keep the screen awake.',
        active: false,
        canRetry: true,
      };
  }
}

export function StageHud({
  song,
  isDesktop,
  hudHidden,
  onHideHud,
  onShowHud,
  onExitStage,
  traversal,
  onNavigateNeighbor,
  activeGigCue,
  pedalMode,
  onTogglePedalMode,
  metronomeOptionsOpen,
  onOpenMetronomeOptions,
  onCloseMetronomeOptions,
  onRequestSetTempo,
  autoScroll,
  mobileScrollBarOpen,
  onToggleMobileAutoScroll,
}: StageHudProps) {
  const { theme, toggleTheme } = useTheme();
  const { openQuickSearch } = useOverlay();
  const { chordNotation, textScale } = useMusicPrefs();
  const {
    semitones,
    capoFret,
    soundedKeyDisplay,
    shapeKeyDisplay,
    startingNoteDisplay,
    endingNoteDisplay,
  } = useSongTranspose();
  const wakeLock = useWakeLockStatus();
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [mobileTransposeOpen, setMobileTransposeOpen] = useState(false);

  const closeMobileSheet = () => {
    setMobileSheetOpen(false);
    setMobileTransposeOpen(false);
  };

  const signedSemi = semitones > 0 ? `+${semitones}` : `${semitones}`;
  const transposeSummaryParts: string[] = [];
  if (semitones !== 0) transposeSummaryParts.push(`${signedSemi} st`);
  if (capoFret > 0) transposeSummaryParts.push(`Capo ${capoFret}`);
  const transposeSummaryLabel =
    transposeSummaryParts.length > 0
      ? transposeSummaryParts.join(' · ')
      : `Text ${TEXT_SCALE_SHORT[textScale] ?? textScale.toUpperCase()}`;

  const wakeMeta = getScreenAwakeMeta(wakeLock.status);
  const positionLabel =
    traversal && traversal.currentIndex >= 0 && traversal.total > 0
      ? `${traversal.currentIndex + 1} / ${traversal.total}`
      : null;

  const effectiveCapo = capoFret > 0 ? capoFret : song.metadata.capo && song.metadata.capo > 0 ? song.metadata.capo : 0;

  // When Stage HUD is hidden (Esc Layer 6 restores it), keep a minimal unobtrusive restore pill
  if (hudHidden) {
    return (
      <div
        data-testid="stage-hud-hidden-pill"
        className="no-print pointer-events-none fixed right-2 top-2 z-[46] flex items-center gap-1.5"
        style={{
          top: 'max(0.5rem, env(safe-area-inset-top))',
          right: 'max(0.5rem, env(safe-area-inset-right))',
        }}
      >
        <button
          type="button"
          data-testid="stage-hud-restore-btn"
          onClick={onShowHud}
          aria-label="Show Stage HUD (Esc)"
          title="Show Stage HUD (Esc)"
          className="pointer-events-auto inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1.5 rounded-full border border-border-strong bg-surface-1 px-3 py-1.5 text-xs font-semibold text-ink-primary shadow-xl transition-colors hover:bg-surface-2 fine-md:min-h-[32px] fine-md:min-w-0"
        >
          <Eye className="h-4 w-4 shrink-0 text-accent" />
          <span className="sm:hidden">HUD</span>
          <span className="hidden sm:inline">Show HUD</span>
        </button>
      </div>
    );
  }

  // DESKTOP / iPAD PINNED STAGE HUD (48px + safe-area)
  if (isDesktop) {
    return (
      <header
        data-testid="stage-hud-desktop"
        className="no-print relative z-[45] shrink-0 border-b border-accent-border/70 bg-surface-1"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div className="flex min-h-[52px] items-center justify-between gap-2 px-3 py-1 fine-md:h-12 fine-md:min-h-0 fine-md:py-0">
          {/* Left: Exit + Title + Active Cue + Key/Tuning/Capo */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              data-testid="stage-exit-btn"
              onClick={onExitStage}
              title="Exit Stage Mode (G or Esc)"
              aria-label="Exit Stage Mode"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center gap-1 rounded-md border border-border-strong bg-surface-2 px-2.5 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover fine-md:h-8 fine-md:min-h-0 fine-md:min-w-0"
            >
              <LogOut className="h-3.5 w-3.5 text-accent" />
              <span>Exit</span>
            </button>

            <div className="flex min-w-0 items-center gap-2">
              <h1
                data-testid="stage-hud-title"
                className="truncate text-sm font-semibold tracking-tight text-ink-primary lg:text-base"
              >
                {song.title}
              </h1>

              {song.metadata.tuning && (
                <span className="hidden shrink-0 text-xs font-medium text-ink-secondary lg:inline">
                  · {song.metadata.tuning}
                </span>
              )}

              {song.metadata.key && (
                <span
                  className={`hidden shrink-0 text-xs font-medium xl:inline ${
                    semitones !== 0 ? 'font-semibold text-accent' : 'text-ink-secondary'
                  }`}
                >
                  · Key {soundedKeyDisplay ?? song.metadata.key}
                </span>
              )}

              {effectiveCapo > 0 && (
                <span className="hidden shrink-0 text-xs font-semibold text-accent xl:inline">
                  · Capo {effectiveCapo}
                </span>
              )}

              {activeGigCue && (
                <span
                  data-testid="stage-hud-cue"
                  title={activeGigCue}
                  className="max-w-[260px] truncate rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent ring-1 ring-accent-border xl:max-w-[320px]"
                >
                  {activeGigCue}
                </span>
              )}
            </div>
          </div>

          {/* Right: Auto-Scroll + BPM/Metronome + Transpose + Pedal + Wake Lock + Theme + Hide + Prev/Next */}
          <div className="flex shrink-0 items-center gap-1.5">
            <AutoScrollControls
              controller={autoScroll}
              variant="hud"
              testIdPrefix="stage-autoscroll"
            />

            <SongMetronomeSlot
              song={song}
              isDesktop
              readOnly
              variant="stage"
              optionsOpen={metronomeOptionsOpen}
              onOpenOptions={onOpenMetronomeOptions}
              onCloseOptions={onCloseMetronomeOptions}
              onRequestSetTempo={onRequestSetTempo}
            />

            <SongTransposeTrigger compact readOnly align="right" />

            {/* 3-Profile Pedal Mode Toggle */}
            <button
              type="button"
              data-testid="stage-pedal-mode-btn"
              data-pedal-mode={pedalMode}
              onClick={onTogglePedalMode}
              title={
                pedalMode === 'scroll'
                  ? 'Pedal Mode: Page turn (click to switch to Song Next/Prev)'
                  : 'Pedal Mode: Song Next/Prev (click to switch to Page turn)'
              }
              aria-label={`Pedal mode: ${pedalMode === 'scroll' ? 'Page' : 'Song'}`}
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1 rounded-md border border-border-subtle bg-surface-2 px-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:h-8 fine-md:min-h-0 fine-md:min-w-0"
            >
              <Footprints className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
              <span className="hidden xl:inline">
                {pedalMode === 'scroll' ? 'Page' : 'Song'}
              </span>
            </button>

            {/* Screen Wake Lock Status Indicator */}
            <button
              type="button"
              data-testid="stage-wakelock-status"
              data-wakelock-status={wakeLock.status}
              onClick={() => {
                if (wakeMeta.canRetry) {
                  wakeLockController.acquire();
                }
              }}
              disabled={!wakeMeta.canRetry}
              title={wakeMeta.title}
              aria-label={wakeMeta.label}
              className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1 rounded-md border text-[11px] font-semibold transition-colors disabled:cursor-default fine-md:h-8 fine-md:min-h-0 fine-md:min-w-0 fine-md:w-8 xl:w-auto xl:px-2 ${
                wakeMeta.active
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : wakeLock.status === 'unsupported'
                    ? 'border-border-subtle bg-canvas text-ink-muted'
                    : 'border-border-subtle bg-surface-2 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              {wakeMeta.active ? (
                <Sun className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Monitor className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="hidden xl:inline">{wakeMeta.shortLabel}</span>
            </button>

            <button
              type="button"
              data-testid="stage-theme-toggle-btn"
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Switch to Outdoor Light' : 'Switch to Dark Studio'}
              aria-label={theme === 'dark' ? 'Switch to Outdoor Light' : 'Switch to Dark Studio'}
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary fine-md:h-8 fine-md:w-8 fine-md:min-h-0 fine-md:min-w-0"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5 text-accent" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              data-testid="stage-hide-hud-btn"
              onClick={onHideHud}
              title="Hide Stage HUD (Esc to restore)"
              aria-label="Hide Stage HUD"
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary fine-md:h-8 fine-md:w-8 fine-md:min-h-0 fine-md:min-w-0"
            >
              <EyeOff className="h-3.5 w-3.5" />
            </button>

            {traversal && traversal.total > 0 && (
              <div
                role="group"
                aria-label="Stage song traversal"
                className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border-subtle bg-canvas p-0.5"
              >
                <button
                  type="button"
                  data-testid="stage-prev-song-btn"
                  disabled={!traversal.prev}
                  onClick={() => onNavigateNeighbor(traversal.prev)}
                  title={
                    traversal.prev
                      ? `Previous: ${traversal.prev.title} (Shift+←)`
                      : 'No previous song'
                  }
                  aria-label="Previous song"
                  className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md text-ink-primary transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30 fine-md:h-7 fine-md:w-7 fine-md:min-h-0 fine-md:min-w-0"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {positionLabel && (
                  <span
                    data-testid="stage-traversal-position"
                    className="px-1 text-[11px] font-semibold text-ink-secondary tabular-nums"
                  >
                    {positionLabel}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="stage-next-song-btn"
                  disabled={!traversal.next}
                  onClick={() => onNavigateNeighbor(traversal.next)}
                  title={
                    traversal.next
                      ? `Next: ${traversal.next.title} (Shift+→)`
                      : 'No next song'
                  }
                  aria-label="Next song"
                  className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md text-ink-primary transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30 fine-md:h-7 fine-md:w-7 fine-md:min-h-0 fine-md:min-w-0"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
    );
  }

  // MOBILE PINNED STAGE HUD (< 768px, 52px + safe-area, 3 >=44x44px clusters)
  return (
    <>
      <header
        data-testid="stage-hud-mobile"
        className="no-print relative z-[45] shrink-0 border-b border-accent-border/70 bg-surface-1"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div className="flex h-[52px] items-center gap-1 px-1">
          {/* Cluster 1: Icon-only 44x44px Metronome (Stage Read-Only) */}
          <SongMetronomeSlot
            song={song}
            isDesktop={false}
            readOnly
            iconOnly
            optionsOpen={metronomeOptionsOpen}
            onOpenOptions={onOpenMetronomeOptions}
            onCloseOptions={onCloseMetronomeOptions}
            onRequestSetTempo={onRequestSetTempo}
          />

          {/* Cluster 2: 1-Tap Title & Cue Sheet Trigger */}
          <button
            type="button"
            data-testid="stage-mobile-title-btn"
            onClick={() => setMobileSheetOpen(true)}
            aria-label={`Stage controls for ${song.title}`}
            className="flex h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg px-2 text-left transition-colors hover:bg-surface-2"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-tight text-ink-primary">
                {song.title}
              </p>
              {activeGigCue ? (
                <p
                  data-testid="stage-mobile-hud-cue"
                  className="truncate text-[11px] font-semibold leading-tight text-accent"
                >
                  {activeGigCue}
                </p>
              ) : positionLabel ? (
                <p className="truncate text-[11px] leading-tight text-ink-secondary tabular-nums">
                  {positionLabel}
                  {song.metadata.bpm !== undefined ? ` · ${song.metadata.bpm} BPM` : ''}
                  {song.metadata.tuning ? ` · ${song.metadata.tuning}` : ''}
                </p>
              ) : null}
            </div>
            <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
          </button>

          {/* 1-Tap 44x44px Auto-Scroll Trigger */}
          <button
            type="button"
            data-testid="stage-mobile-autoscroll-btn"
            disabled={!autoScroll.canScroll}
            aria-pressed={autoScroll.isRunning}
            aria-label={
              !autoScroll.canScroll
                ? 'Auto-scroll unavailable, fits view'
                : autoScroll.isRunning
                  ? 'Pause auto-scroll'
                  : 'Start auto-scroll'
            }
            title={
              !autoScroll.canScroll
                ? 'Fits view (no scrolling needed)'
                : autoScroll.isRunning
                  ? 'Pause auto-scroll'
                  : 'Start auto-scroll'
            }
            onClick={onToggleMobileAutoScroll}
            className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 ${
              autoScroll.isRunning
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : mobileScrollBarOpen
                  ? 'bg-surface-2 text-ink-primary'
                  : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            {autoScroll.isRunning ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <ChevronsDown className="h-5 w-5" />
            )}
          </button>

          {/* Cluster 3: Flush 44x44px Prev / Next Pair (88px total) */}
          <div role="group" aria-label="Stage song traversal" className="flex shrink-0 items-center">
            <button
              type="button"
              data-testid="stage-prev-song-btn"
              disabled={!traversal?.prev}
              onClick={() => onNavigateNeighbor(traversal?.prev)}
              aria-label="Previous song"
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-l-lg text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-30"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              data-testid="stage-next-song-btn"
              disabled={!traversal?.next}
              onClick={() => onNavigateNeighbor(traversal?.next)}
              aria-label="Next song"
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-r-lg text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-30"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Conditionally Mounted Mobile Stage Sheet (Esc Layer 1) */}
      {mobileSheetOpen && (
        <Modal
          open
          onClose={closeMobileSheet}
          title={song.title}
          description={
            [
              positionLabel ? `${traversal?.backLabel ?? 'Setlist'} · ${positionLabel}` : null,
              song.metadata.artist,
            ]
              .filter(Boolean)
              .join(' · ') || undefined
          }
          size="sm"
          mobileSheet
          modalId="stage-mobile-sheet"
          testId="stage-mobile-sheet"
          footer={
            <button
              type="button"
              data-testid="stage-exit-btn"
              onClick={() => {
                closeMobileSheet();
                onExitStage();
              }}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover"
            >
              <LogOut className="h-4 w-4" />
              <span>Exit Stage Mode</span>
            </button>
          }
        >
          <div className="space-y-2.5 pb-3">
            {/* Highlighted Synced Gig Cue */}
            {activeGigCue && (
              <div
                data-testid="stage-sheet-cue"
                className="rounded-lg border border-accent-border bg-accent-soft px-3.5 py-2"
              >
                <p className="text-[11px] font-semibold text-accent">
                  Gig cue
                </p>
                <p className="mt-0.5 text-sm font-semibold text-ink-primary">{activeGigCue}</p>
              </div>
            )}

            {/* Key / Tuning / Capo / BPM / Start Note Readout (Flat Inline Text) */}
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-secondary tabular-nums">
              {[
                song.metadata.tuning ? (
                  <span key="tuning" className="font-medium text-ink-primary">
                    {song.metadata.tuning}
                  </span>
                ) : null,
                song.metadata.key ? (
                  <span
                    key="key"
                    className={
                      semitones !== 0 ? 'font-semibold text-accent' : 'font-medium text-ink-primary'
                    }
                  >
                    Key {soundedKeyDisplay ?? song.metadata.key}
                  </span>
                ) : null,
                effectiveCapo > 0 ? (
                  <span key="capo" className="font-semibold text-accent">
                    Capo {effectiveCapo}
                    {capoFret > 0 && shapeKeyDisplay ? ` (Play ${shapeKeyDisplay})` : ''}
                  </span>
                ) : null,
                song.metadata.bpm !== undefined ? (
                  <span key="bpm" className="text-ink-primary">
                    {song.metadata.bpm} BPM
                    {song.metadata.timeSignature ? ` · ${song.metadata.timeSignature}` : ''}
                  </span>
                ) : null,
                startingNoteDisplay ? (
                  <span key="start">Start: {startingNoteDisplay}</span>
                ) : null,
                endingNoteDisplay ? (
                  <span key="end">End: {endingNoteDisplay}</span>
                ) : null,
                <span key="notation" className="text-ink-muted">
                  {chordNotation === 'euro' ? 'H / B' : 'B / Bb'}
                </span>,
              ]
                .filter(Boolean)
                .map((item, idx) => (
                  <span key={idx} className="inline-flex items-center gap-1.5">
                    {idx > 0 && (
                      <span aria-hidden="true" className="text-ink-muted">
                        ·
                      </span>
                    )}
                    {item}
                  </span>
                ))}
            </div>

            {/* Ephemeral Transpose / Capo / Text-Size Inline Expandable Panel (zero clipping inside sheet) */}
            <div className="rounded-lg border border-border-subtle bg-canvas">
              <button
                type="button"
                data-testid="stage-mobile-transpose-toggle"
                aria-expanded={mobileTransposeOpen}
                onClick={() => setMobileTransposeOpen((v) => !v)}
                className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-surface-2"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Music2 className="h-4 w-4 shrink-0 text-accent" />
                  <span className="truncate text-xs font-semibold text-ink-primary">
                    Transpose, Capo &amp; Text Size
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ${
                      semitones !== 0 || capoFret > 0
                        ? 'bg-accent-soft text-accent ring-accent-border'
                        : 'bg-surface-2 text-ink-secondary ring-border-subtle'
                    }`}
                  >
                    {transposeSummaryLabel}
                  </span>
                  {mobileTransposeOpen ? (
                    <ChevronDown className="h-4 w-4 text-accent" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-ink-muted" />
                  )}
                </span>
              </button>

              {mobileTransposeOpen && (
                <div
                  data-testid="stage-mobile-transpose-panel"
                  className="border-t border-border-subtle px-3.5 py-3"
                >
                  <SongTransposeControls readOnly />
                </div>
              )}
            </div>

            {/* Smart Duration-Estimated Auto-Scroll Row */}
            <AutoScrollControls
              controller={autoScroll}
              variant="sheet"
              testIdPrefix="stage-autoscroll"
            />

            {/* Pedal Mode Selector */}
            <button
              type="button"
              data-testid="stage-mobile-pedal-mode-btn"
              onClick={onTogglePedalMode}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border border-border-subtle bg-canvas px-3.5 py-2 text-left transition-colors hover:bg-surface-2"
            >
              <span className="flex items-center gap-2.5">
                {pedalMode === 'scroll' ? (
                  <ArrowDownUp className="h-4 w-4 text-accent" />
                ) : (
                  <SkipForward className="h-4 w-4 text-accent" />
                )}
                <span>
                  <span className="block text-xs font-semibold text-ink-primary">
                    Bluetooth Pedal Mode
                  </span>
                  <span className="block text-[11px] text-ink-secondary">
                    {pedalMode === 'scroll'
                      ? 'Turns down one page at a time'
                      : 'Steps to Previous / Next song'}
                  </span>
                </span>
              </span>
              <span className="rounded-md bg-accent-soft px-2 py-1 text-xs font-semibold text-accent ring-1 ring-accent-border">
                {pedalMode === 'scroll' ? 'Page' : 'Song'}
              </span>
            </button>

            {/* Screen Wake Lock Row */}
            <button
              type="button"
              data-testid="stage-mobile-wakelock-status"
              data-wakelock-status={wakeLock.status}
              disabled={!wakeMeta.canRetry}
              onClick={() => {
                if (wakeMeta.canRetry) {
                  wakeLockController.acquire();
                }
              }}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border border-border-subtle bg-canvas px-3.5 py-2 text-left transition-colors hover:bg-surface-2 disabled:cursor-default"
            >
              <span className="flex items-center gap-2.5">
                {wakeMeta.active ? (
                  <Sun className="h-4 w-4 text-accent" />
                ) : (
                  <Monitor className="h-4 w-4 text-ink-secondary" />
                )}
                <span className="text-xs font-medium text-ink-primary">{wakeMeta.label}</span>
              </span>
              {wakeMeta.canRetry && (
                <span className="rounded-md bg-surface-2 px-2 py-1 text-[11px] font-semibold text-ink-primary">
                  Retry
                </span>
              )}
            </button>

            {/* Quick Controls: Theme, Quick Search, Hide HUD */}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                data-testid="stage-mobile-theme-btn"
                onClick={toggleTheme}
                className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-canvas px-2 py-2 text-[11px] font-medium text-ink-primary hover:bg-surface-2"
              >
                {theme === 'dark' ? (
                  <SunMedium className="h-4 w-4 shrink-0 text-accent" />
                ) : (
                  <Moon className="h-4 w-4 shrink-0 text-accent" />
                )}
                <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
              </button>

              <button
                type="button"
                data-testid="stage-mobile-search-btn"
                onClick={() => {
                  closeMobileSheet();
                  openQuickSearch();
                }}
                className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-canvas px-2 py-2 text-[11px] font-medium text-ink-primary hover:bg-surface-2"
              >
                <Search className="h-4 w-4 shrink-0 text-accent" />
                <span>Jump</span>
              </button>

              <button
                type="button"
                data-testid="stage-mobile-hide-hud-btn"
                onClick={() => {
                  closeMobileSheet();
                  onHideHud();
                }}
                className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-canvas px-2 py-2 text-[11px] font-medium text-ink-primary hover:bg-surface-2"
              >
                <EyeOff className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>Hide HUD</span>
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
