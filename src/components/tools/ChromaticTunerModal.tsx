import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Mic, MicOff, Minus, Plus } from 'lucide-react';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useOverlay } from '../../context/OverlayContext';
import {
  TUNER_DEFAULT_REF_HZ,
  TUNER_MAX_REF_HZ,
  TUNER_MIN_REF_HZ,
  clampTunerRefHz,
  formatCentsReadout,
  frequencyToTunerReading,
  readTunerRefHz,
  resolveTuningTargetStrings,
  writeTunerRefHz,
} from '../../music/tuner';
import { tunerSession } from '../../utils/tunerSession';
import { Modal } from '../ui/Modal';

const DOUBLE_TAP_WINDOW_MS = 320;

/**
 * Matte Studio Chromatic Tuner modal (`T` shortcut or Tools menu):
 * - 4096-sample YIN autocorrelation reaching down to 5-string bass low B0 (30.87 Hz)
 * - A4 calibration (430–450 Hz, double-tap/click readout snaps back to 440 Hz)
 * - Respects `whipleash:chordNotation` (`B/Bb` <-> `H/B`)
 * - Passive target-string tuning strip when opened from a song with a known tuning
 * - Releases mic stream and restores iOS `audioSession.type = 'playback'` on close/unmount
 */
export function ChromaticTunerModal() {
  const { closeTuner, activeSongContext } = useOverlay();
  const { chordNotation } = useMusicPrefs();
  const snap = useSyncExternalStore(
    tunerSession.subscribe,
    tunerSession.getSnapshot,
    tunerSession.getSnapshot,
  );

  const [refHz, setRefHz] = useState<number>(readTunerRefHz);
  const lastRefTapMsRef = useRef<number>(0);

  // Guarantee complete mic teardown & playback session restore on unmount
  useEffect(() => {
    return () => {
      tunerSession.stop('idle');
    };
  }, []);

  const reading = useMemo(() => {
    if (snap.frequencyHz === null) return null;
    return frequencyToTunerReading(snap.frequencyHz, refHz, chordNotation);
  }, [snap.frequencyHz, refHz, chordNotation]);

  const targetTuning = useMemo(() => {
    if (!activeSongContext?.tuning) return null;
    return resolveTuningTargetStrings(
      activeSongContext.tuning,
      activeSongContext.instrument,
      chordNotation,
    );
  }, [activeSongContext?.tuning, activeSongContext?.instrument, chordNotation]);

  const closestTargetMidi = useMemo(() => {
    if (!reading || !targetTuning || targetTuning.strings.length === 0) return null;
    let bestMidi = targetTuning.strings[0].midi;
    let bestDist = Math.abs(reading.midi - bestMidi);
    for (let i = 1; i < targetTuning.strings.length; i += 1) {
      const dist = Math.abs(reading.midi - targetTuning.strings[i].midi);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = targetTuning.strings[i].midi;
      }
    }
    return bestDist <= 3 ? bestMidi : null;
  }, [reading, targetTuning]);

  const updateRefHz = (next: number) => {
    const saved = writeTunerRefHz(clampTunerRefHz(next));
    setRefHz(saved);
  };

  const handleRefReadoutClick = () => {
    const now = performance.now();
    if (now - lastRefTapMsRef.current <= DOUBLE_TAP_WINDOW_MS) {
      lastRefTapMsRef.current = 0;
      updateRefHz(TUNER_DEFAULT_REF_HZ);
      return;
    }
    lastRefTapMsRef.current = now;
  };

  const isListening = snap.status === 'listening';
  const isRequesting = snap.status === 'requesting';
  const isErrorState =
    snap.status === 'denied' || snap.status === 'unavailable' || snap.status === 'error';

  const needlePct = reading ? Math.min(100, Math.max(0, 50 + reading.cents)) : 50;

  const statusLine = (() => {
    if (isRequesting) return 'Starting microphone...';
    if (!isListening) return null;
    if (!reading) return 'Listening...';
    if (snap.held) return 'Last note';
    if (reading.inTune) return 'In tune';
    return reading.cents < 0 ? 'Flat' : 'Sharp';
  })();

  const descriptionText = activeSongContext?.tuning
    ? `${activeSongContext.title} · ${activeSongContext.tuning}`
    : 'Play a single note';

  return (
    <Modal
      open
      onClose={closeTuner}
      title="Chromatic Tuner"
      description={descriptionText}
      size="sm"
      mobileSheet
      modalId="chromatic-tuner-modal"
      testId="chromatic-tuner-modal"
    >
      <div className="space-y-4">
        {/* Matte Studio Pitch Readout & Meter */}
        <div className="rounded-xl border border-border-subtle bg-inset px-4 py-4">
          {isErrorState || snap.status === 'paused-hidden' || snap.status === 'idle' ? (
            <div
              data-testid="tuner-fallback-state"
              className="flex flex-col items-center py-4 text-center"
            >
              <MicOff className="h-5 w-5 text-ink-muted" aria-hidden="true" />
              <p className="mt-2.5 text-xs leading-relaxed text-ink-secondary text-pretty">
                {snap.status === 'denied'
                  ? 'Microphone access is blocked. Allow microphone access in your browser settings to tune.'
                  : snap.status === 'unavailable'
                    ? 'No microphone was found on this device.'
                    : snap.status === 'paused-hidden'
                      ? 'Listening paused.'
                      : snap.status === 'error'
                        ? 'Could not start the microphone on this device.'
                        : 'Microphone is off.'}
              </p>
              <button
                type="button"
                data-testid="tuner-retry-btn"
                onClick={() => tunerSession.start()}
                className="mt-4 inline-flex min-h-[44px] select-none items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
              >
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {snap.status === 'denied' || snap.status === 'unavailable' || snap.status === 'error'
                    ? 'Try again'
                    : 'Start listening'}
                </span>
              </button>
            </div>
          ) : (
            <div data-testid="tuner-meter-panel" className="space-y-4">
              {/* Large Note + Octave Readout */}
              <div className="flex flex-col items-center text-center">
                <div
                  data-testid="tuner-note-readout"
                  className={`flex items-baseline justify-center gap-0.5 tabular-nums transition-opacity ${
                    snap.held ? 'opacity-55' : 'opacity-100'
                  }`}
                >
                  <span
                    className={`text-4xl font-semibold tracking-tight ${
                      reading
                        ? reading.inTune
                          ? 'text-success'
                          : 'text-ink-primary'
                        : 'text-ink-muted'
                    }`}
                  >
                    {reading ? reading.noteName : '--'}
                  </span>
                  {reading && (
                    <span className="text-xl font-medium text-ink-secondary">
                      {reading.octave}
                    </span>
                  )}
                </div>

                {/* Cents & Frequency Readout */}
                <div className="mt-1.5 flex items-center justify-center gap-2 text-xs tabular-nums">
                  <span
                    data-testid="tuner-cents-readout"
                    className={
                      reading
                        ? reading.inTune
                          ? 'font-semibold text-success'
                          : 'font-semibold text-accent'
                        : 'text-ink-secondary'
                    }
                  >
                    {reading ? formatCentsReadout(reading.cents) : '0¢'}
                  </span>
                  <span aria-hidden="true" className="text-ink-muted">
                    ·
                  </span>
                  <span data-testid="tuner-status-label" className="text-ink-secondary">
                    {statusLine}
                  </span>
                  {reading && (
                    <>
                      <span aria-hidden="true" className="text-ink-muted">
                        ·
                      </span>
                      <span className="font-mono text-[11px] text-ink-muted">
                        {reading.frequencyHz.toFixed(1)} Hz
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Matte -50c to +50c Studio Meter Bar with ±3c In-Tune Center Lock */}
              <div className="space-y-1.5">
                <div
                  role="meter"
                  aria-label="Pitch tuning meter"
                  aria-valuemin={-50}
                  aria-valuemax={50}
                  aria-valuenow={reading ? reading.cents : 0}
                  className="relative h-7 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface-1"
                >
                  {/* Center ±3c in-tune lock zone */}
                  <div
                    aria-hidden="true"
                    className={`absolute inset-y-0 left-[47%] w-[6%] border-x ${
                      reading?.inTune
                        ? 'border-success-border bg-success-soft'
                        : 'border-border-subtle bg-surface-2/60'
                    }`}
                  />

                  {/* Scale ticks at -25c, 0c, +25c */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-y-1.5 left-1/4 w-px bg-border-subtle"
                  />
                  <div
                    aria-hidden="true"
                    className="absolute inset-y-0 left-1/2 w-px bg-border-strong"
                  />
                  <div
                    aria-hidden="true"
                    className="absolute inset-y-1.5 left-3/4 w-px bg-border-subtle"
                  />

                  {/* Moving matte needle */}
                  <div
                    aria-hidden="true"
                    className={`absolute inset-y-0.5 w-1 -translate-x-1/2 rounded-full ${
                      !reading
                        ? 'bg-border-strong opacity-50'
                        : reading.inTune
                          ? 'bg-success-bg'
                          : 'bg-accent-bg'
                    } ${snap.held ? 'opacity-50' : 'opacity-100'}`}
                    style={{ left: `${needlePct}%` }}
                  />
                </div>

                <div className="flex items-center justify-between px-0.5 font-mono text-[11px] text-ink-muted tabular-nums">
                  <span>-50¢</span>
                  <span>-25</span>
                  <span>0</span>
                  <span>+25</span>
                  <span>+50¢</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Passive Target-String Tuning Strip (shown when opened from a song with known tuning) */}
        {targetTuning && (
          <div
            data-testid="tuner-target-tuning-strip"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-xs"
          >
            <span className="text-[11px] font-medium text-ink-secondary">
              {targetTuning.tuningLabel}
            </span>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-xs tabular-nums">
              {targetTuning.strings.map((str, idx) => {
                const isMatched = closestTargetMidi === str.midi;
                return (
                  <span key={`${str.label}-${idx}`} className="inline-flex items-center gap-1.5">
                    {idx > 0 && (
                      <span aria-hidden="true" className="text-ink-muted">
                        ·
                      </span>
                    )}
                    <span
                      className={
                        isMatched
                          ? reading?.inTune
                            ? 'font-semibold text-success'
                            : 'font-semibold text-accent'
                          : 'text-ink-primary'
                      }
                    >
                      {str.label}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Hairline Calibration & Mic Toggle Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="tuner-ref-dec-btn"
              disabled={refHz <= TUNER_MIN_REF_HZ}
              onClick={() => updateRefHz(refHz - 1)}
              aria-label="Decrease A4 reference frequency"
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-40 md:h-8 md:w-8"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              data-testid="tuner-ref-readout"
              onClick={handleRefReadoutClick}
              onDoubleClick={() => updateRefHz(TUNER_DEFAULT_REF_HZ)}
              title="Double-tap to reset to 440 Hz"
              className="inline-flex h-11 select-none touch-manipulation items-center rounded-lg border border-border-subtle bg-canvas px-2.5 font-mono text-xs font-medium text-ink-primary tabular-nums transition-colors hover:bg-surface-2 md:h-8"
            >
              A4 = {refHz} Hz
            </button>

            <button
              type="button"
              data-testid="tuner-ref-inc-btn"
              disabled={refHz >= TUNER_MAX_REF_HZ}
              onClick={() => updateRefHz(refHz + 1)}
              aria-label="Increase A4 reference frequency"
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-40 md:h-8 md:w-8"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {(isListening || isRequesting) && (
            <button
              type="button"
              data-testid="tuner-pause-btn"
              onClick={() => tunerSession.stop('idle')}
              className="inline-flex h-11 select-none items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:h-8"
            >
              <MicOff className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
              <span>Pause</span>
            </button>
          )}
        </div>

        <p className="text-[11px] text-ink-muted">
          Double-tap A4 readout to reset to 440 Hz.
        </p>
      </div>
    </Modal>
  );
}
