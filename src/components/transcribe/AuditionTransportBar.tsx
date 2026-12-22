import { Loader2, Play, Square } from 'lucide-react';
import {
  AUDITION_SPEEDS,
  formatAuditionReadout,
  type AuditionAudioSource,
  type AuditionMode,
  type AuditionSpeed,
} from '../../transcribe/auditionSync';

const AUDITION_MODES: ReadonlyArray<{ id: AuditionMode; label: string }> = [
  { id: 'tab', label: 'Tab' },
  { id: 'original', label: 'Original' },
  { id: 'both', label: 'Both' },
];

const AUDITION_AUDIO_SOURCES: ReadonlyArray<{ id: AuditionAudioSource; label: string }> = [
  { id: 'isolated-stem', label: 'Isolated stem' },
  { id: 'original-mix', label: 'Original mix' },
];

export const RECENT_DRAFT_AUDITION_NOTE =
  'Tab audition ready. Load audio to compare original.';

interface AuditionTransportBarProps {
  mode: AuditionMode;
  speed: AuditionSpeed;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  currentBar: number;
  currentTimeSec: number;
  canPlayTab: boolean;
  hasSourceAudio?: boolean;
  hasIsolatedStem?: boolean;
  audioSource?: AuditionAudioSource;
  statusNotice?: string | null;
  onTogglePlay: () => void;
  onChangeMode: (mode: AuditionMode) => void;
  onChangeSpeed: (speed: AuditionSpeed) => void;
  onChangeAudioSource?: (source: AuditionAudioSource) => void;
  onOpenCleanUp?: () => void;
  hideCleanUp?: boolean;
  cleanUpEditCount?: number;
}

const ACTIVE_SEGMENT = 'bg-surface-2 text-ink-primary';
const IDLE_SEGMENT = 'text-ink-secondary hover:text-ink-primary';

/**
 * Matte Studio Audition Transport Bar:
 * - Desktop (>= 768px): single 48px row (Play + Tab|Original|Both + 0.5x|0.75x|1x + Bar X · m:ss | Clean up notes)
 * - Mobile (< 768px): two >= 44px rows with zero horizontal overflow at 375px
 */
export function AuditionTransportBar({
  mode,
  speed,
  isPlaying,
  isLoadingAudio,
  currentBar,
  currentTimeSec,
  canPlayTab,
  hasSourceAudio = true,
  hasIsolatedStem = false,
  audioSource = 'isolated-stem',
  statusNotice,
  onTogglePlay,
  onChangeMode,
  onChangeSpeed,
  onChangeAudioSource,
  onOpenCleanUp,
  hideCleanUp = false,
  cleanUpEditCount = 0,
}: AuditionTransportBarProps) {
  const effectiveMode: AuditionMode = hasSourceAudio ? mode : 'tab';
  const playDisabled = isLoadingAudio || (effectiveMode === 'tab' && !canPlayTab);
  const readout = formatAuditionReadout(currentBar, currentTimeSec);
  const displayedNotice = statusNotice ?? (!hasSourceAudio ? RECENT_DRAFT_AUDITION_NOTE : null);

  const playButton = (
    <button
      type="button"
      data-testid="audition-play-toggle"
      disabled={playDisabled}
      onClick={onTogglePlay}
      aria-label={isPlaying ? 'Stop audition playback' : 'Play audition'}
      className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-1 disabled:cursor-not-allowed disabled:opacity-45 fine-md:h-9 fine-md:w-9"
    >
      {isLoadingAudio ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : isPlaying ? (
        <Square className="h-3.5 w-3.5 fill-current" />
      ) : (
        <Play className="ml-0.5 h-4 w-4 fill-current" />
      )}
    </button>
  );

  const modeSwitch = (
    <div
      role="radiogroup"
      aria-label="Audition audio mode"
      className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
    >
      {AUDITION_MODES.map((item) => {
        const active = effectiveMode === item.id;
        const modeDisabled = !hasSourceAudio && item.id !== 'tab';
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={modeDisabled}
            data-testid={`audition-mode-${item.id}`}
            onClick={() => onChangeMode(item.id)}
            className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-0 md:px-2.5 ${
              active ? ACTIVE_SEGMENT : IDLE_SEGMENT
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );

  const speedSwitch = (
    <div
      role="radiogroup"
      aria-label="Playback speed"
      className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
    >
      {AUDITION_SPEEDS.map((opt) => {
        const active = speed === opt;
        return (
          <button
            key={opt}
            type="button"
            role="radio"
            aria-checked={active}
            data-testid={`audition-speed-${opt}`}
            onClick={() => onChangeSpeed(opt)}
            className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 ${
              active ? ACTIVE_SEGMENT : IDLE_SEGMENT
            }`}
          >
            {opt}x
          </button>
        );
      })}
    </div>
  );

  const cleanUpLabel =
    cleanUpEditCount > 0
      ? `Clean up notes · ${cleanUpEditCount} ${cleanUpEditCount === 1 ? 'edit' : 'edits'}`
      : 'Clean up notes';

  const cleanUpButton = (
    <button
      type="button"
      data-testid="audition-cleanup-btn"
      disabled={!onOpenCleanUp}
      title={onOpenCleanUp ? cleanUpLabel : 'No notes to clean up yet'}
      onClick={onOpenCleanUp}
      className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center whitespace-nowrap rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default disabled:opacity-55 disabled:hover:bg-surface-2 fine-md:min-h-[32px] md:px-3"
    >
      {cleanUpLabel}
    </button>
  );

  return (
    <section
      aria-label="Audio audition transport"
      data-testid="audition-transport-bar"
      className="no-print overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
    >
      {/* Desktop & Tablet (>= 768px): Single Row (wraps cleanly on coarse-pointer tablets if needed) */}
      <div className="hidden min-h-[48px] flex-wrap items-center justify-between gap-2.5 px-3.5 py-1.5 md:flex">
        <div className="flex min-w-0 items-center gap-2.5">
          {playButton}
          {modeSwitch}
          {speedSwitch}
          <span
            data-testid="audition-readout"
            className="whitespace-nowrap font-mono text-xs font-medium text-ink-secondary tabular-nums"
          >
            {readout}
          </span>
        </div>

        {!hideCleanUp && cleanUpButton}
      </div>

      {/* Mobile: Two >= 44px Rows (Row 1: Play + Mode + Readout | Row 2: Speed + Clean up notes) */}
      <div className="divide-y divide-border-subtle md:hidden">
        <div className="flex min-h-[44px] items-center justify-between gap-1.5 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            {playButton}
            {modeSwitch}
          </div>
          <span
            data-testid="audition-readout-mobile"
            className="whitespace-nowrap font-mono text-xs font-medium text-ink-secondary tabular-nums"
          >
            {readout}
          </span>
        </div>

        <div className="flex min-h-[44px] items-center justify-between gap-2 px-2.5 py-1.5">
          {speedSwitch}
          {!hideCleanUp && cleanUpButton}
        </div>
      </div>

      {/* Quiet Hairline Isolated Stem vs Original Mix Switch (Full-Mix Sessions Only) */}
      {hasSourceAudio && hasIsolatedStem && onChangeAudioSource && (
        <div
          data-testid="audition-source-strip"
          className="flex items-center justify-between gap-3 border-t border-border-subtle px-2.5 py-1.5 md:px-3.5"
        >
          <span className="shrink-0 text-xs font-medium text-ink-secondary">Original audio</span>
          <div
            role="radiogroup"
            aria-label="Original audio source"
            className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
          >
            {AUDITION_AUDIO_SOURCES.map((opt) => {
              const active = audioSource === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`audition-source-${opt.id}`}
                  onClick={() => onChangeAudioSource(opt.id)}
                  className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[26px] fine-md:min-w-0 ${
                    active ? ACTIVE_SEGMENT : IDLE_SEGMENT
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Calm Offline / Audio Status / Reopened Draft Note (zero amber banners) */}
      {displayedNotice && (
        <div
          role="status"
          data-testid="audition-status-notice"
          className="border-t border-border-subtle bg-canvas px-3.5 py-2 text-xs leading-relaxed text-ink-secondary"
        >
          {displayedNotice}
        </div>
      )}
    </section>
  );
}
