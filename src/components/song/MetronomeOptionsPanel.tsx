import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Volume2, X } from 'lucide-react';
import type { Song } from '../../db/schema';
import { patchSongMetadata } from '../../db/mutations';
import {
  DEFAULT_METRONOME_BPM,
  TIME_SIGNATURE_PRESETS,
  clampBpm,
  parseTimeSignature,
  type MetronomeSubdivision,
} from '../../music/metronomeMeter';
import { useTapTempo, TAP_TEMPO_DEBOUNCE_MS } from '../../hooks/useTapTempo';
import { metronomeEngine } from '../../utils/metronomeEngine';
import type { MetronomeSound } from '../../utils/metronomePrefs';
import { Modal } from '../ui/Modal';

const SOUND_OPTIONS: Array<{ id: MetronomeSound; label: string }> = [
  { id: 'woodblock', label: 'Woodblock' },
  { id: 'click', label: 'Click' },
  { id: 'soft', label: 'Soft' },
];

const SUBDIVISION_OPTIONS: Array<{ value: MetronomeSubdivision; label: string }> = [
  { value: 1, label: '1×' },
  { value: 2, label: '2×' },
  { value: 3, label: '3×' },
];

/**
 * Shared device-local Metronome voice, subdivision, accent, and volume controls
 * used in both Song Metronome Options and Standalone Metronome.
 */
export function MetronomeVoiceControls({ idPrefix = 'metronome' }: { idPrefix?: string }) {
  const snap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );

  const volumeId = `${idPrefix}-volume-slider`;

  return (
    <>
      {/* Sound Voice */}
      <div className="border-t border-border-subtle pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
            Sound
          </span>
          <div
            role="radiogroup"
            aria-label="Metronome sound"
            className="inline-flex rounded-lg border border-border-subtle bg-canvas p-0.5"
          >
            {SOUND_OPTIONS.map((opt) => {
              const active = snap.prefs.sound === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`${idPrefix}-sound-${opt.id}`}
                  onClick={() => metronomeEngine.updatePrefs({ sound: opt.id })}
                  className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[28px] md:min-w-0 md:px-2 md:text-[11px] ${
                    active
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Subdivision (1x / 2x / 3x) + Accent Downbeat */}
      <div className="border-t border-border-subtle pt-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
              Subdiv
            </span>
            <div
              role="radiogroup"
              aria-label="Metronome subdivision"
              className="inline-flex rounded-lg border border-border-subtle bg-canvas p-0.5"
            >
              {SUBDIVISION_OPTIONS.map((opt) => {
                const active = snap.prefs.subdivision === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`${idPrefix}-subdiv-${opt.value}`}
                    onClick={() => metronomeEngine.updatePrefs({ subdivision: opt.value })}
                    className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[28px] md:min-w-[32px] md:text-[11px] ${
                      active
                        ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            data-testid={`${idPrefix}-accent-toggle`}
            aria-pressed={snap.prefs.accentDownbeat}
            onClick={() =>
              metronomeEngine.updatePrefs({ accentDownbeat: !snap.prefs.accentDownbeat })
            }
            className={`inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[30px] md:text-[11px] ${
              snap.prefs.accentDownbeat
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            <span>Accent 1</span>
            <span className="font-semibold">{snap.prefs.accentDownbeat ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {/* Volume Slider */}
      <div className="border-t border-border-subtle pt-2.5">
        <div className="flex items-center gap-2.5">
          <Volume2 className="h-4 w-4 shrink-0 text-ink-secondary" />
          <label htmlFor={volumeId} className="sr-only">
            Metronome volume
          </label>
          <input
            id={volumeId}
            data-testid={`${idPrefix}-volume-slider`}
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={snap.prefs.volume}
            onChange={(e) => metronomeEngine.updatePrefs({ volume: Number(e.target.value) })}
            style={{ accentColor: 'var(--color-accent-bg)' }}
            className="h-11 flex-1 cursor-pointer max-md:text-base md:h-6"
          />
          <span className="w-9 shrink-0 text-right font-mono text-[11px] font-medium text-ink-secondary tabular-nums">
            {Math.round(snap.prefs.volume * 100)}%
          </span>
        </div>
      </div>
    </>
  );
}

interface MetronomeOptionsBodyProps {
  song: Song;
  readOnly?: boolean;
  onClose?: () => void;
  showHeader?: boolean;
}

/**
 * Compact 4-row Metronome Options controls:
 * 1. Tempo Quick-Tune (-5 / -1 / +1 / +5 + Tap) & quick meter chips
 * 2. Sound voice (Woodblock / Click / Soft)
 * 3. Subdivision (1x / 2x / 3x) + Accent Downbeat toggle
 * 4. Volume slider
 *
 * Closing this panel NEVER stops a running Metronome.
 */
export function MetronomeOptionsBody({
  song,
  readOnly = false,
  onClose,
  showHeader = false,
}: MetronomeOptionsBodyProps) {
  const snap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );

  const [liveBpm, setLiveBpm] = useState<number>(
    readOnly
      ? snap.bpm
      : (song.metadata.bpm ?? DEFAULT_METRONOME_BPM),
  );
  const [tapPulse, setTapPulse] = useState(false);

  const quickTunePendingRef = useRef<{ songId: string; bpm: number } | null>(null);
  const quickTuneTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (readOnly) {
      setLiveBpm(metronomeEngine.getSnapshot().bpm);
    } else {
      setLiveBpm(song.metadata.bpm ?? DEFAULT_METRONOME_BPM);
    }
  }, [song.id, song.metadata.bpm, readOnly]);

  const flushQuickTune = useCallback(() => {
    if (quickTuneTimerRef.current !== null) {
      window.clearTimeout(quickTuneTimerRef.current);
      quickTuneTimerRef.current = null;
    }
    const pending = quickTunePendingRef.current;
    if (!pending) return;
    quickTunePendingRef.current = null;
    void patchSongMetadata(pending.songId, { bpm: pending.bpm }).catch((err) => {
      console.error('Failed to save quick-tuned BPM:', err);
    });
  }, []);

  useEffect(() => {
    return () => {
      flushQuickTune();
    };
  }, [song.id, flushQuickTune]);

  const nudgeBpm = (delta: number) => {
    const next = clampBpm(liveBpm + delta);
    setLiveBpm(next);
    metronomeEngine.setLiveBpm(next);
    if (readOnly) return;
    quickTunePendingRef.current = { songId: song.id, bpm: next };
    if (quickTuneTimerRef.current !== null) {
      window.clearTimeout(quickTuneTimerRef.current);
    }
    quickTuneTimerRef.current = window.setTimeout(() => {
      flushQuickTune();
    }, TAP_TEMPO_DEBOUNCE_MS);
  };

  const { handleTapPointerDown } = useTapTempo({
    songId: song.id,
    persistToSong: !readOnly,
    onBpmSample: (sampled) => {
      setLiveBpm(sampled);
    },
  });

  const activeMeter = readOnly
    ? snap.timeSignature
    : parseTimeSignature(song.metadata.timeSignature).label;

  const handleSelectMeter = (nextSig: string) => {
    if (readOnly) {
      metronomeEngine.setLiveMeter(nextSig);
      return;
    }

    if (song.metadata.bpm === undefined) {
      // Never silently stamp a stale/default BPM onto an unset-BPM song
      metronomeEngine.syncSongTempo(undefined, nextSig);
      void patchSongMetadata(song.id, {
        timeSignature: nextSig,
      }).catch((err) => {
        console.error('Failed to save time signature:', err);
      });
      return;
    }

    metronomeEngine.syncSongTempo(liveBpm, nextSig);
    void patchSongMetadata(song.id, {
      bpm: liveBpm,
      timeSignature: nextSig,
    }).catch((err) => {
      console.error('Failed to save time signature:', err);
    });
  };

  return (
    <div className="space-y-3" data-testid="metronome-options-body">
      {showHeader && (
        <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
          <div>
            <p className="text-xs font-semibold text-ink-primary">
              Metronome · <span className="tabular-nums text-accent">{liveBpm} BPM</span> ·{' '}
              <span className="tabular-nums">{activeMeter}</span>
            </p>
            <p className="text-[11px] text-ink-secondary">
              {readOnly
                ? "Stage Mode · Ephemeral (won't modify song)"
                : 'Closing options never stops the click'}
            </p>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close metronome options"
              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {/* Row 1: Tempo Quick-Tune (-5 / -1 / +1 / +5 + Tap) + compact meter selector */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
            Tempo Quick-Tune
          </span>
          <span
            data-testid="metronome-options-bpm-readout"
            className="font-mono text-xs font-semibold text-accent tabular-nums"
          >
            {liveBpm} BPM
          </span>
        </div>

        <div className="grid grid-cols-5 gap-1.5">
          {([-5, -1, 1, 5] as const).map((delta) => (
            <button
              key={delta}
              type="button"
              data-testid={`metronome-nudge-${delta > 0 ? `plus-${delta}` : `minus-${Math.abs(delta)}`}`}
              onClick={() => nudgeBpm(delta)}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas px-1.5 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px]"
            >
              {delta > 0 ? `+${delta}` : delta}
            </button>
          ))}

          <button
            type="button"
            data-testid="metronome-options-tap-btn"
            onPointerDown={(e) => {
              e.preventDefault();
              handleTapPointerDown();
              setTapPulse(true);
              window.setTimeout(() => setTapPulse(false), 110);
            }}
            className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px] ${
              tapPulse
                ? 'bg-accent-bg text-accent-fg'
                : 'bg-accent-soft text-accent ring-1 ring-accent-border hover:opacity-90'
            }`}
          >
            Tap
          </button>
        </div>

        <div
          data-testid="metronome-meter-grid"
          className="grid grid-cols-4 gap-1.5 pt-0.5 md:grid-cols-7 md:gap-1"
        >
          {TIME_SIGNATURE_PRESETS.map((preset) => {
            const active = activeMeter === preset;
            return (
              <button
                key={preset}
                type="button"
                data-testid={`metronome-meter-${preset.replace('/', '-')}`}
                aria-pressed={active}
                onClick={() => handleSelectMeter(preset)}
                className={`inline-flex min-h-[44px] items-center justify-center rounded-md px-1 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[28px] md:text-[11px] ${
                  active
                    ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                    : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>
      </div>

      <MetronomeVoiceControls idPrefix="metronome" />
    </div>
  );
}

interface MobileMetronomeOptionsSheetProps {
  song: Song;
  readOnly?: boolean;
  onClose: () => void;
}

/**
 * Conditionally mounted Mobile `<Modal mobileSheet>` for Metronome Options (Esc Layer 1).
 */
export function MobileMetronomeOptionsSheet({
  song,
  readOnly = false,
  onClose,
}: MobileMetronomeOptionsSheetProps) {
  return (
    <Modal
      open
      onClose={onClose}
      title="Metronome Options"
      description={
        readOnly
          ? `${song.title} · Stage Mode (ephemeral, won't modify song)`
          : `${song.title} · Closing never stops the click`
      }
      size="sm"
      mobileSheet
      modalId="metronome-options-sheet"
      testId="metronome-options-sheet"
    >
      <div className="pb-3 md:pb-0">
        <MetronomeOptionsBody song={song} readOnly={readOnly} />
      </div>
    </Modal>
  );
}
