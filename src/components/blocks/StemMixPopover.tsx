import { useEffect, useRef, type CSSProperties } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { AudioChannelStemState } from '../../context/SongAudioPoolContext';
import {
  DEFAULT_STEM_LEVEL,
  PRACTICE_STEM_IDS,
  PRACTICE_STEM_LABELS,
  formatStemLevelPercent,
  hasAnyStemSolo,
  snapStemLevelPercent,
  type PracticeStemId,
} from '../../utils/stemMixPrefs';

export const PRACTICE_STEM_MAX_SECONDS = 600;

interface StemMixPopoverProps {
  open: boolean;
  popoverId: string;
  blockId: string;
  durationSec: number;
  stemState: AudioChannelStemState;
  weightsCached: boolean;
  preferredModel?: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  isSlowCpuFallback: boolean;
  onClose: () => void;
  onStartSplit: () => void;
  onCancelSplit: () => void;
  onStemLevelChange: (stemId: PracticeStemId, nextLevel: number) => void;
  onToggleStemMute: (stemId: PracticeStemId) => void;
  onToggleStemSolo: (stemId: PracticeStemId) => void;
  onResetMix: () => void;
  onClearStems: () => void;
}

/**
 * Strictly anti-DAW 3-state matte inline popover for Desktop `AudioBlock`:
 * 1. Unseparated track (10-minute duration cap, cached vs first-download copy, slow-CPU note, Split stems CTA)
 * 2. Splitting in progress (calm linear progress bar + inline Cancel)
 * 3. Ready 6-stem rack (Vocals, Guitar, Bass, Piano, Drums, Other + Reset + inline Clear stems)
 *
 * Dismissed on Esc Layer 1 via parent `useRegisterDismissibleDropdown`. Zero nested modals.
 */
export function StemMixPopover({
  open,
  popoverId,
  blockId,
  durationSec,
  stemState,
  weightsCached,
  preferredModel = 'stem_bs_roformer_6s',
  isSlowCpuFallback,
  onClose,
  onStartSplit,
  onCancelSplit,
  onStemLevelChange,
  onToggleStemMute,
  onToggleStemSolo,
  onResetMix,
  onClearStems,
}: StemMixPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  // Visual Craft Law #14: focus the popover container on mount (never auto-focus Close)
  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;

  const exceedsDurationCap = durationSec > PRACTICE_STEM_MAX_SECONDS;
  const anySolo = hasAnyStemSolo(stemState.mix);

  const progressLabel =
    stemState.splitPhase === 'separating'
      ? `Separating stems… ${Math.max(0, Math.min(100, Math.round(stemState.splitPercent)))}%`
      : 'Preparing…';

  const progressBarPct =
    stemState.splitPhase === 'separating'
      ? Math.max(2, Math.min(100, Math.round(stemState.splitPercent)))
      : Math.max(4, Math.min(95, Math.round(stemState.splitPercent)));

  return (
    <div
      ref={panelRef}
      id={popoverId}
      tabIndex={-1}
      role="dialog"
      aria-label="Mix stems"
      data-testid={`stem-mix-popover-${blockId}`}
      className="absolute right-0 top-full z-50 mt-1.5 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-border-subtle bg-surface-1 p-3 shadow-2xl focus:outline-none"
    >
      {/* Header */}
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
        <span className="text-xs font-semibold text-ink-primary">Mix stems</span>
        <button
          type="button"
          data-testid={`stem-mix-close-${blockId}`}
          onClick={onClose}
          aria-label="Close Mix stems"
          className="inline-flex h-8 w-8 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* State 1: Unseparated */}
      {(stemState.status === 'unseparated' || stemState.status === 'checking') && (
        <div data-testid={`stem-mix-unseparated-${blockId}`} className="space-y-3">
          {exceedsDurationCap ? (
            <p
              data-testid={`stem-mix-duration-cap-${blockId}`}
              className="text-pretty text-xs leading-relaxed text-ink-secondary"
            >
              Stem mixing supports tracks up to 10 minutes.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <p
                  data-testid={`stem-mix-prompt-${blockId}`}
                  className="text-pretty text-xs leading-relaxed text-ink-secondary"
                >
                  {weightsCached
                    ? 'Split this track into 6 practice stems on this computer.'
                    : preferredModel === 'stem_htdemucs_6s'
                      ? 'Downloads separation tools once on this computer (~70 MB) and splits this track into 6 practice stems.'
                      : 'Downloads separation tools once on this computer (~350 MB) and splits this track into 6 practice stems.'}
                </p>
                {isSlowCpuFallback && (
                  <p
                    data-testid={`stem-mix-slow-note-${blockId}`}
                    className="text-pretty text-[11px] leading-relaxed text-ink-muted"
                  >
                    Splitting runs slower on this computer and may take a few minutes.
                  </p>
                )}
              </div>

              {stemState.splitError && (
                <p
                  role="alert"
                  data-testid={`stem-mix-error-${blockId}`}
                  className="text-xs text-danger"
                >
                  {stemState.splitError}
                </p>
              )}

              <button
                type="button"
                data-testid={`stem-mix-split-cta-${blockId}`}
                onClick={onStartSplit}
                className="inline-flex h-9 w-full select-none items-center justify-center rounded-lg bg-accent-bg px-3 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Split stems
              </button>
            </>
          )}
        </div>
      )}

      {/* State 2: Splitting in progress */}
      {stemState.status === 'splitting' && (
        <div data-testid={`stem-mix-splitting-${blockId}`} className="space-y-3">
          <div className="space-y-2">
            <p
              data-testid={`stem-mix-progress-label-${blockId}`}
              className="text-xs font-medium text-ink-primary tabular-nums"
            >
              {progressLabel}
            </p>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(stemState.splitPercent)}
              aria-label="Stem separation progress"
              className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
            >
              <div
                className="h-full rounded-full bg-accent-bg transition-all duration-150"
                style={{ width: `${progressBarPct}%` }}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              data-testid={`stem-mix-cancel-${blockId}`}
              onClick={onCancelSplit}
              className="inline-flex h-8 select-none items-center justify-center rounded-md bg-surface-2 px-3 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* State 3: Ready (6-Stem Hairline Mixer Rack) */}
      {stemState.status === 'ready' && (
        <div data-testid={`stem-mix-ready-${blockId}`} className="space-y-2.5">
          <div
            data-testid={`stem-mix-rack-${blockId}`}
            className="divide-y divide-border-subtle"
          >
            {PRACTICE_STEM_IDS.map((stemId) => {
              const label = PRACTICE_STEM_LABELS[stemId];
              const ch = stemState.mix.stems[stemId];
              const levelPercent = Math.round(ch.level * 100);
              const dimmed = ch.muted || (anySolo && !ch.solo);
              const fillPct = Math.min(100, Math.max(0, (levelPercent / 150) * 100));

              return (
                <div
                  key={stemId}
                  data-testid={`stem-row-${stemId}`}
                  className="space-y-1 py-2 first:pt-0.5 last:pb-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`min-w-0 flex-1 truncate text-xs font-medium ${
                        dimmed ? 'text-ink-muted' : 'text-ink-primary'
                      }`}
                    >
                      {label}
                    </span>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`stem-mute-${stemId}`}
                        aria-pressed={ch.muted}
                        aria-label={ch.muted ? `Unmute ${label}` : `Mute ${label}`}
                        title={ch.muted ? `Unmute ${label}` : `Mute ${label}`}
                        onClick={() => onToggleStemMute(stemId)}
                        className={`inline-flex h-8 w-8 shrink-0 select-none items-center justify-center rounded-md text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          ch.muted
                            ? 'bg-danger-soft text-danger ring-1 ring-danger-border'
                            : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                        }`}
                      >
                        M
                      </button>

                      <button
                        type="button"
                        data-testid={`stem-solo-${stemId}`}
                        aria-pressed={ch.solo}
                        aria-label={ch.solo ? `Unsolo ${label}` : `Solo ${label}`}
                        title={ch.solo ? `Unsolo ${label}` : `Solo ${label}`}
                        onClick={() => onToggleStemSolo(stemId)}
                        className={`inline-flex h-8 w-8 shrink-0 select-none items-center justify-center rounded-md text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          ch.solo
                            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                            : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                        }`}
                      >
                        S
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="relative flex flex-1 items-center">
                      <span
                        aria-hidden="true"
                        data-testid={`stem-unity-mark-${stemId}`}
                        style={{ left: '66.6667%' }}
                        className="pointer-events-none absolute top-1/2 z-0 h-3.5 w-px -translate-x-1/2 -translate-y-1/2 bg-border-strong"
                      />
                      <input
                        type="range"
                        min={0}
                        max={150}
                        step={1}
                        value={levelPercent}
                        aria-label={`${label} level`}
                        title="Double-click to reset to 100%"
                        data-testid={`stem-slider-${stemId}`}
                        data-muted={String(dimmed)}
                        style={{ '--slider-fill': `${fillPct}%` } as CSSProperties}
                        onChange={(e) => {
                          const snapped = snapStemLevelPercent(
                            Number(e.target.value),
                            levelPercent,
                          );
                          onStemLevelChange(stemId, snapped / 100);
                        }}
                        onDoubleClick={() => onStemLevelChange(stemId, DEFAULT_STEM_LEVEL)}
                        className="studio-mix-slider relative z-10 h-6 w-full cursor-pointer"
                      />
                    </div>

                    <button
                      type="button"
                      data-testid={`stem-value-${stemId}`}
                      disabled={levelPercent === 100}
                      onClick={() => onStemLevelChange(stemId, DEFAULT_STEM_LEVEL)}
                      title={
                        levelPercent === 100
                          ? `${label} at 100%`
                          : `Reset ${label} to 100%`
                      }
                      aria-label={
                        levelPercent === 100
                          ? `${label} level 100%`
                          : `Reset ${label} level from ${formatStemLevelPercent(ch.level)} to 100%`
                      }
                      className={`inline-flex h-7 w-11 shrink-0 select-none items-center justify-end rounded-md px-1 font-mono text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default ${
                        levelPercent !== 100
                          ? 'text-accent hover:bg-surface-2'
                          : 'text-ink-secondary'
                      }`}
                    >
                      {formatStemLevelPercent(ch.level)}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Utility Footer */}
          <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
            <button
              type="button"
              data-testid={`stem-mix-reset-${blockId}`}
              disabled={!stemState.hasCustomMix}
              onClick={onResetMix}
              className="inline-flex h-8 select-none items-center gap-1 rounded-md px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>

            <button
              type="button"
              data-testid={`stem-mix-clear-${blockId}`}
              onClick={onClearStems}
              className="inline-flex h-8 select-none items-center rounded-md px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Clear stems
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
