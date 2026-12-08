import { useRef, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import {
  DEFAULT_SCORE_MASTER_VOLUME,
  DEFAULT_TRACK_VOLUME,
  formatVolumePercent,
  getTrackVolume,
  hasCustomTrackMix,
  isTrackMuted,
  isTrackSolo,
  type ScoreTrackMixState,
} from '../../music/scoreMix';
import { Modal } from '../ui/Modal';

const DOUBLE_TAP_WINDOW_MS = 350;

export interface ScoreMixTrackItem {
  index: number;
  name: string;
}

interface ScoreMixPanelProps {
  open: boolean;
  isDesktop: boolean;
  tracks: readonly ScoreMixTrackItem[];
  masterVolume: number;
  trackMix: ScoreTrackMixState;
  modalId: string;
  onClose: () => void;
  onMasterVolumeChange: (nextVolume: number) => void;
  onToggleMasterMute: () => void;
  onTrackVolumeChange: (trackIndex: number, nextVolume: number) => void;
  onToggleTrackMute: (trackIndex: number) => void;
  onToggleTrackSolo: (trackIndex: number) => void;
  onResetTrackMix: () => void;
}

function ScoreMixBody({
  tracks,
  masterVolume,
  trackMix,
  isDesktop,
  onMasterVolumeChange,
  onToggleMasterMute,
  onTrackVolumeChange,
  onToggleTrackMute,
  onToggleTrackSolo,
  onResetTrackMix,
}: Omit<ScoreMixPanelProps, 'open' | 'modalId' | 'onClose'>) {
  const masterMuted = masterVolume <= 0;
  const masterPercent = Math.round(masterVolume * 100);
  const masterModified = masterPercent !== 100;
  const customMixActive = hasCustomTrackMix(trackMix, tracks.length);
  const anySolo = tracks.some((t) => isTrackSolo(trackMix, t.index));
  const lastSliderTapRef = useRef<Map<string, { timeMs: number; value: number }>>(new Map());

  const handleSliderTouchTap = (key: string, currentVal: number, onReset: () => void) => {
    const now = Date.now();
    const prev = lastSliderTapRef.current.get(key);
    if (prev && now - prev.timeMs <= DOUBLE_TAP_WINDOW_MS && prev.value === currentVal) {
      lastSliderTapRef.current.delete(key);
      onReset();
      return;
    }
    lastSliderTapRef.current.set(key, { timeMs: now, value: currentVal });
  };

  return (
    <div className="divide-y divide-border-subtle" data-testid="score-mix-body">
      {/* Master Score Volume */}
      <div className="space-y-2 pb-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-ink-secondary">
            Master volume
          </span>
          <button
            type="button"
            data-testid="score-mix-master-value"
            disabled={!masterModified}
            onClick={() => onMasterVolumeChange(DEFAULT_SCORE_MASTER_VOLUME)}
            onDoubleClick={() => onMasterVolumeChange(DEFAULT_SCORE_MASTER_VOLUME)}
            title={masterModified ? 'Reset master volume to 100%' : 'Master volume at 100%'}
            aria-label={
              masterModified
                ? `Master volume ${formatVolumePercent(masterVolume)}, reset to 100%`
                : 'Master volume 100%'
            }
            className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-end rounded-md px-1.5 font-mono text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default md:min-h-[28px] md:min-w-0 ${
              masterModified
                ? 'text-accent hover:bg-surface-2'
                : 'text-ink-primary'
            }`}
          >
            {formatVolumePercent(masterVolume)}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="score-mix-master-mute"
            aria-pressed={masterMuted}
            aria-label={masterMuted ? 'Unmute score' : 'Mute score'}
            title={masterMuted ? 'Unmute score' : 'Mute score'}
            onClick={onToggleMasterMute}
            className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-8 md:w-8 ${
              masterMuted
                ? 'bg-danger-soft text-danger ring-1 ring-danger-border'
                : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            {masterMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>

          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={masterPercent}
            aria-label="Master score volume"
            data-testid="score-mix-master-slider"
            data-muted={String(masterMuted)}
            style={
              {
                '--slider-fill': `${Math.min(100, Math.max(0, masterPercent))}%`,
              } as CSSProperties
            }
            onChange={(e) => onMasterVolumeChange(Number(e.target.value) / 100)}
            onDoubleClick={() => onMasterVolumeChange(DEFAULT_SCORE_MASTER_VOLUME)}
            onTouchEnd={() =>
              handleSliderTouchTap('master', masterPercent, () =>
                onMasterVolumeChange(DEFAULT_SCORE_MASTER_VOLUME),
              )
            }
            className="studio-mix-slider h-11 flex-1 cursor-pointer max-md:text-base md:h-6"
          />
        </div>
      </div>

      {/* Per-Instrument Track Mixer */}
      <div className="pt-3">
        <div className="mb-1.5 flex min-h-[28px] items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-ink-secondary tabular-nums">
            Instruments{tracks.length > 0 ? ` (${tracks.length})` : ''}
          </span>

          {customMixActive && (
            <button
              type="button"
              data-testid="score-mix-reset-btn"
              onClick={onResetTrackMix}
              className="inline-flex min-h-[44px] shrink-0 select-none items-center gap-1 rounded-md px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[28px] md:px-2 md:text-[11px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset mix</span>
            </button>
          )}
        </div>

        {tracks.length === 0 ? (
          <p className="py-3 text-xs text-ink-muted">Loading instruments...</p>
        ) : (
          <div
            data-testid="score-mix-track-list"
            className={`divide-y divide-border-subtle ${
              isDesktop ? 'max-h-72 overflow-y-auto pr-0.5' : ''
            }`}
          >
            {tracks.map((track) => {
              const muted = isTrackMuted(trackMix, track.index);
              const solo = isTrackSolo(trackMix, track.index);
              const vol = getTrackVolume(trackMix, track.index);
              const volPercent = Math.round(vol * 100);
              const dimmed = muted || (anySolo && !solo);

              return (
                <div
                  key={track.index}
                  data-testid={`score-mix-track-row-${track.index}`}
                  className="space-y-1 py-2.5 first:pt-1 last:pb-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`min-w-0 flex-1 truncate text-xs font-medium ${
                        dimmed ? 'text-ink-muted' : 'text-ink-primary'
                      }`}
                    >
                      {track.name}
                    </span>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`score-mix-track-mute-${track.index}`}
                        aria-pressed={muted}
                        aria-label={muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
                        title={muted ? 'Unmute track' : 'Mute track'}
                        onClick={() => onToggleTrackMute(track.index)}
                        className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-8 md:w-8 md:text-[11px] ${
                          muted
                            ? 'bg-danger-soft text-danger ring-1 ring-danger-border'
                            : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                        }`}
                      >
                        M
                      </button>

                      <button
                        type="button"
                        data-testid={`score-mix-track-solo-${track.index}`}
                        aria-pressed={solo}
                        aria-label={solo ? `Unsolo ${track.name}` : `Solo ${track.name}`}
                        title={solo ? 'Unsolo track' : 'Solo track'}
                        onClick={() => onToggleTrackSolo(track.index)}
                        className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-8 md:w-8 md:text-[11px] ${
                          solo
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
                        data-testid={`score-mix-track-unity-mark-${track.index}`}
                        className="pointer-events-none absolute left-1/2 top-1/2 z-0 h-3.5 w-px -translate-x-1/2 -translate-y-1/2 bg-border-strong"
                      />
                      <input
                        type="range"
                        min={0}
                        max={200}
                        step={5}
                        value={volPercent}
                        aria-label={`${track.name} volume`}
                        title="Double-click to reset to 100%"
                        data-testid={`score-mix-track-slider-${track.index}`}
                        data-muted={String(dimmed)}
                        style={
                          {
                            '--slider-fill': `${Math.min(100, Math.max(0, volPercent / 2))}%`,
                          } as CSSProperties
                        }
                        onChange={(e) =>
                          onTrackVolumeChange(track.index, Number(e.target.value) / 100)
                        }
                        onDoubleClick={() =>
                          onTrackVolumeChange(track.index, DEFAULT_TRACK_VOLUME)
                        }
                        onTouchEnd={() =>
                          handleSliderTouchTap(`track-${track.index}`, volPercent, () =>
                            onTrackVolumeChange(track.index, DEFAULT_TRACK_VOLUME),
                          )
                        }
                        className="studio-mix-slider relative z-10 h-11 w-full cursor-pointer max-md:text-base md:h-6"
                      />
                    </div>
                    <button
                      type="button"
                      data-testid={`score-mix-track-value-${track.index}`}
                      disabled={volPercent === 100}
                      onClick={() => onTrackVolumeChange(track.index, DEFAULT_TRACK_VOLUME)}
                      onDoubleClick={() => onTrackVolumeChange(track.index, DEFAULT_TRACK_VOLUME)}
                      title={
                        volPercent === 100
                          ? `${track.name} at 100%`
                          : `Reset ${track.name} to 100%`
                      }
                      aria-label={
                        volPercent === 100
                          ? `${track.name} volume 100%`
                          : `Reset ${track.name} volume from ${formatVolumePercent(vol)} to 100%`
                      }
                      className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-end rounded-md px-1.5 font-mono text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default md:min-h-[28px] md:w-11 md:min-w-0 ${
                        volPercent !== 100
                          ? 'text-accent hover:bg-surface-2'
                          : 'text-ink-secondary'
                      }`}
                    >
                      {formatVolumePercent(vol)}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Conditionally mounted Score Mix popover (Desktop >= 768px) or portaled bottom sheet
 * (< 768px via shared Modal primitive), dismissed on Esc Layer 1.
 */
export function ScoreMixPanel({
  open,
  isDesktop,
  tracks,
  masterVolume,
  trackMix,
  modalId,
  onClose,
  onMasterVolumeChange,
  onToggleMasterMute,
  onTrackVolumeChange,
  onToggleTrackMute,
  onToggleTrackSolo,
  onResetTrackMix,
}: ScoreMixPanelProps) {
  if (!open) return null;

  if (isDesktop) {
    return (
      <div
        role="dialog"
        aria-label="Score Mix"
        data-testid="score-mix-popover"
        className="absolute right-0 top-full z-50 mt-1.5 w-[340px] max-w-full rounded-xl border border-border-subtle bg-surface-1 p-3 shadow-2xl"
      >
        <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
          <span className="text-xs font-semibold text-ink-primary">Score Mix</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Score Mix"
            className="inline-flex h-8 w-8 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ScoreMixBody
          tracks={tracks}
          masterVolume={masterVolume}
          trackMix={trackMix}
          isDesktop
          onMasterVolumeChange={onMasterVolumeChange}
          onToggleMasterMute={onToggleMasterMute}
          onTrackVolumeChange={onTrackVolumeChange}
          onToggleTrackMute={onToggleTrackMute}
          onToggleTrackSolo={onToggleTrackSolo}
          onResetTrackMix={onResetTrackMix}
        />
      </div>
    );
  }

  const sheet = (
    <Modal
      open
      onClose={onClose}
      title="Score Mix"
      size="sm"
      mobileSheet
      modalId={modalId}
      testId="score-mix-sheet"
    >
      <ScoreMixBody
        tracks={tracks}
        masterVolume={masterVolume}
        trackMix={trackMix}
        isDesktop={false}
        onMasterVolumeChange={onMasterVolumeChange}
        onToggleMasterMute={onToggleMasterMute}
        onTrackVolumeChange={onTrackVolumeChange}
        onToggleTrackMute={onToggleTrackMute}
        onToggleTrackSolo={onToggleTrackSolo}
        onResetTrackMix={onResetTrackMix}
      />
    </Modal>
  );

  return typeof document !== 'undefined' ? createPortal(sheet, document.body) : sheet;
}
