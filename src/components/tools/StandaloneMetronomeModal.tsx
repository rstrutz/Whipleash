import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Play, Square } from 'lucide-react';
import { useOverlay } from '../../context/OverlayContext';
import {
  TIME_SIGNATURE_PRESETS,
  clampBpm,
  parseTimeSignature,
} from '../../music/metronomeMeter';
import { TapTempoTracker } from '../../music/tapTempo';
import { metronomeEngine } from '../../utils/metronomeEngine';
import {
  readStandaloneMetronomeBpm,
  writeStandaloneMetronomeBpm,
} from '../../utils/metronomePrefs';
import { MetronomeVoiceControls } from '../song/MetronomeOptionsPanel';
import { Modal } from '../ui/Modal';

/**
 * Standalone Practice Metronome modal launched from Desktop/Mobile `Tools` on non-song routes:
 * - Persists tempo to `whipleash:standaloneMetronomeBpm` (default 100 BPM)
 * - Keeps playing while browsing Home / Library / Setlists until paused or handed off on entering a song
 * - Closing via Esc Layer 1, backdrop, or Close button NEVER stops an active click
 */
export function StandaloneMetronomeModal() {
  const { closeStandaloneMetronome } = useOverlay();
  const snap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );

  const [bpm, setBpm] = useState<number>(() =>
    snap.isPlaying ? snap.bpm : readStandaloneMetronomeBpm(),
  );
  const [timeSig, setTimeSig] = useState<string>(() =>
    parseTimeSignature(snap.timeSignature).label,
  );
  const [tapPulse, setTapPulse] = useState(false);

  const trackerRef = useRef<TapTempoTracker | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = new TapTempoTracker();
  }
  const beatDotRef = useRef<HTMLSpanElement>(null);

  // Imperative zero-re-render beat pulse dot
  useEffect(() => {
    return metronomeEngine.subscribeBeat((evt) => {
      const el = beatDotRef.current;
      if (!el || typeof el.animate !== 'function') return;
      const peakScale = evt.tier === 'strong' ? 1.35 : evt.tier === 'secondary' ? 1.2 : 1.1;
      el.animate(
        [
          { opacity: 1, transform: `scale(${peakScale})` },
          { opacity: 0.35, transform: 'scale(1)' },
        ],
        { duration: 190, easing: 'ease-out' },
      );
    });
  }, []);

  const commitBpm = (next: number) => {
    const saved = writeStandaloneMetronomeBpm(clampBpm(next, bpm));
    setBpm(saved);
    metronomeEngine.setLiveBpm(saved);
  };

  const handleTapPointerDown = () => {
    const tracker = trackerRef.current;
    if (!tracker) return;
    const res = tracker.tap(performance.now());
    if (res.ignored) return;
    setTapPulse(true);
    window.setTimeout(() => setTapPulse(false), 110);
    if (res.bpm !== null) {
      commitBpm(res.bpm);
    }
  };

  const handleTogglePlay = () => {
    if (snap.isPlaying) {
      metronomeEngine.stop();
      return;
    }
    const saved = writeStandaloneMetronomeBpm(bpm);
    setBpm(saved);
    void metronomeEngine.start(saved, timeSig);
  };

  const handleSelectMeter = (preset: string) => {
    setTimeSig(preset);
    metronomeEngine.setLiveMeter(preset);
  };

  return (
    <Modal
      open
      onClose={closeStandaloneMetronome}
      title="Metronome"
      description="Keeps playing while you browse. Closing never stops the click."
      size="sm"
      mobileSheet
      modalId="standalone-metronome-modal"
      testId="standalone-metronome-modal"
    >
      <div className="space-y-3.5">
        {/* Matte Readout + Start / Stop Row */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-inset px-4 py-3">
          <div className="flex items-baseline gap-2">
            <span
              ref={beatDotRef}
              aria-hidden="true"
              className={`mb-1 h-2.5 w-2.5 shrink-0 rounded-full ${
                snap.isPlaying ? 'bg-accent-bg' : 'bg-border-strong opacity-60'
              }`}
            />
            <span
              data-testid="standalone-metronome-bpm"
              className="text-xl font-semibold text-ink-primary tabular-nums"
            >
              {bpm}
            </span>
            <span className="text-xs font-medium text-ink-secondary">BPM</span>
            <span aria-hidden="true" className="text-ink-muted">
              ·
            </span>
            <span className="font-mono text-xs text-ink-secondary tabular-nums">{timeSig}</span>
          </div>

          <button
            type="button"
            data-testid="standalone-metronome-toggle-btn"
            aria-pressed={snap.isPlaying}
            onClick={handleTogglePlay}
            className={`inline-flex min-h-[44px] min-w-[92px] select-none items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px] ${
              snap.isPlaying
                ? 'border border-accent-border bg-accent-soft text-accent hover:opacity-90'
                : 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
            }`}
          >
            {snap.isPlaying ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </>
            ) : (
              <>
                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Start</span>
              </>
            )}
          </button>
        </div>

        {/* Tempo Nudge (-5 / -1 / +1 / +5) + Tap Tempo */}
        <div className="grid grid-cols-5 gap-1.5">
          {([-5, -1, 1, 5] as const).map((delta) => (
            <button
              key={delta}
              type="button"
              data-testid={`standalone-metronome-nudge-${delta > 0 ? `plus-${delta}` : `minus-${Math.abs(delta)}`}`}
              onClick={() => commitBpm(bpm + delta)}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas px-1.5 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px]"
            >
              {delta > 0 ? `+${delta}` : delta}
            </button>
          ))}

          <button
            type="button"
            data-testid="standalone-metronome-tap-btn"
            onPointerDown={(e) => {
              e.preventDefault();
              handleTapPointerDown();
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

        {/* Meter Preset Chips */}
        <div
          data-testid="standalone-metronome-meter-grid"
          className="grid grid-cols-4 gap-1.5 md:grid-cols-7 md:gap-1"
        >
          {TIME_SIGNATURE_PRESETS.map((preset) => {
            const active = timeSig === preset;
            return (
              <button
                key={preset}
                type="button"
                data-testid={`standalone-metronome-meter-${preset.replace('/', '-')}`}
                aria-pressed={active}
                onClick={() => handleSelectMeter(preset)}
                className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md px-1 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[28px] md:text-[11px] ${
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

        <MetronomeVoiceControls idPrefix="standalone-metronome" />
      </div>
    </Modal>
  );
}
