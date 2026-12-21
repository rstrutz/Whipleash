import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Gauge, Loader2, Square, VolumeX } from 'lucide-react';
import {
  buildRecordedRiffFileName,
  getRiffRecorderLimits,
  isRiffRecordingSupported,
  shouldAutoStopRiffRecording,
  type RiffRecorderAutoStopReason,
} from '../../transcribe/riffRecorder';
import {
  MicCaptureError,
  audioCoordinator,
  type MicCaptureHandle,
} from '../../utils/audioCoordinator';
import { metronomeEngine } from '../../utils/metronomeEngine';
import { readStandaloneMetronomeBpm } from '../../utils/metronomePrefs';
import {
  formatRecordingTimer,
  resolveRecordedBlobMetadata,
  selectVoiceMemoMimeType,
} from '../../utils/voiceMemo';

const RIFF_RECORDER_MIC_OWNER_ID = 'audio-to-tab-riff-recorder';

type RecorderState = 'starting' | 'recording' | 'finalizing' | 'error' | 'unsupported';

interface Stage1RiffRecorderProps {
  onRecordedFile: (file: File) => void;
  onCancel: () => void;
}

type ExtendedAudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): ExtendedAudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: ExtendedAudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * In-place matte hardware recorder for Stage 1 `Record riff` capture on `/audio-to-tab`:
 * - Strictly zero Dexie imports (`0` `indexedDB.open()`)
 * - Reuses Safari-safe MP4/AAC-first recording, `AudioCoordinator` exclusive mic lifecycle,
 *   offline lookahead Metronome `Click` toggle, and `visibilitychange` safe finalization
 * - Hands captured `File` directly into Stage 2 Trimmer via `onRecordedFile`
 */
export function Stage1RiffRecorder({ onRecordedFile, onCancel }: Stage1RiffRecorderProps) {
  const supported = useMemo(() => isRiffRecordingSupported(), []);
  const mimeChoice = useMemo(() => selectVoiceMemoMimeType(), []);
  const limits = useMemo(() => getRiffRecorderLimits(), []);

  const metronomeSnap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );

  const [state, setState] = useState<RecorderState>(() => (supported ? 'starting' : 'unsupported'));
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [limitNotice, setLimitNotice] = useState<string | null>(null);

  const levelBarRef = useRef<HTMLDivElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const micHandleRef = useRef<MicCaptureHandle | null>(null);
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const meterAnalyserRef = useRef<AnalyserNode | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const timerIdRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bytesRef = useRef(0);
  const elapsedRef = useRef(0);
  const stateRef = useRef<RecorderState>(state);
  const discardOnStopRef = useRef(false);
  const mountedRef = useRef(true);
  const startedClickRef = useRef(false);
  const onRecordedFileRef = useRef(onRecordedFile);
  onRecordedFileRef.current = onRecordedFile;

  stateRef.current = state;

  const setMeterWidth = useCallback((ratio: number) => {
    const el = levelBarRef.current;
    if (!el) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    el.style.transform = `scaleX(${clamped})`;
  }, []);

  const stopMeter = useCallback(() => {
    if (meterRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (meterSourceRef.current) {
      try {
        meterSourceRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      meterSourceRef.current = null;
    }
    if (meterAnalyserRef.current) {
      try {
        meterAnalyserRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      meterAnalyserRef.current = null;
    }
    if (meterCtxRef.current) {
      const ctx = meterCtxRef.current;
      meterCtxRef.current = null;
      if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
        void Promise.resolve(ctx.close()).catch(() => {});
      }
    }
    setMeterWidth(0);
  }, [setMeterWidth]);

  const stopTimer = useCallback(() => {
    if (timerIdRef.current !== null && typeof window !== 'undefined') {
      window.clearInterval(timerIdRef.current);
      timerIdRef.current = null;
    }
  }, []);

  const stopOwnedClick = useCallback(() => {
    if (startedClickRef.current) {
      startedClickRef.current = false;
      metronomeEngine.stop();
    }
  }, []);

  const releaseMic = useCallback(() => {
    if (micHandleRef.current) {
      const h = micHandleRef.current;
      micHandleRef.current = null;
      h.release();
    } else if (audioCoordinator.getActiveMicOwnerId() === RIFF_RECORDER_MIC_OWNER_ID) {
      audioCoordinator.releaseMicCapture(RIFF_RECORDER_MIC_OWNER_ID);
    }
  }, []);

  const finalizeRecording = useCallback(
    (reason: RiffRecorderAutoStopReason = null) => {
      if (stateRef.current !== 'recording') return;
      stopTimer();
      stopMeter();
      stopOwnedClick();
      setState('finalizing');
      stateRef.current = 'finalizing';

      if (reason === 'duration') {
        setLimitNotice('Reached the 3:00 recording limit. Opening trimmer...');
      } else if (reason === 'size') {
        setLimitNotice('Reached the 25 MB recording limit. Opening trimmer...');
      }

      const rec = recorderRef.current;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
          return;
        } catch {
          // Fall through to mic release
        }
      }
      releaseMic();
    },
    [stopTimer, stopMeter, stopOwnedClick, releaseMic],
  );

  const startMeter = useCallback(
    (stream: MediaStream) => {
      const Ctor = getAudioContextCtor();
      if (!Ctor) return;
      try {
        const ctx = new Ctor();
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          void Promise.resolve(ctx.resume()).catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;
        source.connect(analyser);

        meterCtxRef.current = ctx;
        meterSourceRef.current = source;
        meterAnalyserRef.current = analyser;

        const buf = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (!meterAnalyserRef.current) {
            meterRafRef.current = null;
            return;
          }
          if (stateRef.current === 'recording') {
            meterAnalyserRef.current.getFloatTimeDomainData(buf);
            let sumSq = 0;
            for (let i = 0; i < buf.length; i += 1) {
              sumSq += buf[i] * buf[i];
            }
            const rms = Math.sqrt(sumSq / buf.length);
            const scaled = Math.min(1, Math.pow(rms * 5.2, 0.72));
            setMeterWidth(scaled);
          } else {
            setMeterWidth(0);
          }
          meterRafRef.current = window.requestAnimationFrame(tick);
        };
        meterRafRef.current = window.requestAnimationFrame(tick);
      } catch {
        // Level meter is visual feedback only; never block capture
      }
    },
    [setMeterWidth],
  );

  const startTimer = useCallback(() => {
    stopTimer();
    timerIdRef.current = window.setInterval(() => {
      if (stateRef.current !== 'recording') return;
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
      const hitLimit = shouldAutoStopRiffRecording(elapsedRef.current, bytesRef.current, limits);
      if (hitLimit) {
        finalizeRecording(hitLimit);
      }
    }, 1000);
  }, [stopTimer, limits, finalizeRecording]);

  const beginCapture = useCallback(() => {
    if (!supported) {
      setState('unsupported');
      return;
    }

    setErrorMsg(null);
    setLimitNotice(null);
    setState('starting');
    stateRef.current = 'starting';
    chunksRef.current = [];
    bytesRef.current = 0;
    elapsedRef.current = 0;
    setElapsedSec(0);
    discardOnStopRef.current = false;

    void audioCoordinator
      .claimMicCapture(RIFF_RECORDER_MIC_OWNER_ID, () => {
        if (stateRef.current === 'recording') {
          finalizeRecording(null);
        }
      })
      .then((handle) => {
        if (!mountedRef.current) {
          handle.release();
          return;
        }

        micHandleRef.current = handle;

        let recorder: MediaRecorder;
        try {
          recorder = mimeChoice.mimeType
            ? new MediaRecorder(handle.stream, { mimeType: mimeChoice.mimeType })
            : new MediaRecorder(handle.stream);
        } catch {
          recorder = new MediaRecorder(handle.stream);
        }

        recorderRef.current = recorder;

        recorder.ondataavailable = (evt: BlobEvent) => {
          if (evt.data && evt.data.size > 0) {
            chunksRef.current.push(evt.data);
            bytesRef.current += evt.data.size;
            const hitLimit = shouldAutoStopRiffRecording(
              elapsedRef.current,
              bytesRef.current,
              limits,
            );
            if (hitLimit && stateRef.current === 'recording') {
              finalizeRecording(hitLimit);
            }
          }
        };

        recorder.onerror = () => {
          stopTimer();
          stopMeter();
          stopOwnedClick();
          releaseMic();
          if (mountedRef.current) {
            setErrorMsg('Recording stopped unexpectedly. Try recording again.');
            setState('error');
          }
        };

        recorder.onstop = () => {
          stopTimer();
          stopMeter();
          stopOwnedClick();
          recorderRef.current = null;
          releaseMic();

          if (discardOnStopRef.current || !mountedRef.current) {
            chunksRef.current = [];
            return;
          }

          const resolved = resolveRecordedBlobMetadata(recorder.mimeType, mimeChoice);
          const blob = new Blob(chunksRef.current, { type: resolved.baseMime });
          chunksRef.current = [];

          if (blob.size === 0) {
            setErrorMsg('No audio was captured. Try recording again.');
            setState('error');
            return;
          }

          const fileName = buildRecordedRiffFileName(resolved.ext);
          const file = new File([blob], fileName, { type: resolved.baseMime });
          onRecordedFileRef.current(file);
        };

        startMeter(handle.stream);
        recorder.start(1000);
        setState('recording');
        stateRef.current = 'recording';
        startTimer();
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        stopTimer();
        stopMeter();
        stopOwnedClick();
        releaseMic();
        if (err instanceof MicCaptureError) {
          if (err.code === 'cancelled') {
            onCancel();
            return;
          }
          if (err.code === 'denied') {
            setErrorMsg(
              'Microphone access is blocked. Allow microphone access in your browser settings to record.',
            );
            setState('error');
            return;
          }
          if (err.code === 'unavailable') {
            setErrorMsg('No microphone was found on this device.');
            setState('error');
            return;
          }
        }
        setErrorMsg('Could not start audio recording on this device.');
        setState('error');
      });
  }, [
    supported,
    mimeChoice,
    limits,
    finalizeRecording,
    stopTimer,
    stopMeter,
    stopOwnedClick,
    releaseMic,
    startMeter,
    startTimer,
    onCancel,
  ]);

  // Start capturing immediately on mount (entered directly from the user's `Record riff` tap)
  useEffect(() => {
    mountedRef.current = true;
    if (supported) {
      beginCapture();
    }
    return () => {
      mountedRef.current = false;
      discardOnStopRef.current = true;
      stopTimer();
      stopMeter();
      stopOwnedClick();
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          // Ignore stop errors during unmount
        }
      }
      releaseMic();
    };
  }, [supported, beginCapture, stopTimer, stopMeter, stopOwnedClick, releaseMic]);

  // Finalize cleanly on screen lock / tab switch so mobile lock never drops a riff
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && stateRef.current === 'recording') {
        finalizeRecording(null);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [finalizeRecording]);

  const handleCancelClick = () => {
    discardOnStopRef.current = true;
    stopTimer();
    stopMeter();
    stopOwnedClick();
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // Ignore stop error on cancel
      }
    }
    releaseMic();
    onCancel();
  };

  const handleToggleClick = () => {
    if (metronomeSnap.isPlaying) {
      startedClickRef.current = false;
      metronomeEngine.stop();
      return;
    }
    startedClickRef.current = true;
    void metronomeEngine.start(readStandaloneMetronomeBpm(), '4/4');
  };

  const clickBpmLabel = metronomeSnap.isPlaying
    ? metronomeSnap.bpm
    : readStandaloneMetronomeBpm();

  return (
    <div
      data-testid="stage1-riff-recorder"
      className="rounded-xl border border-border-strong bg-surface-1 px-4 py-5 sm:px-6 sm:py-6"
    >
      {state === 'unsupported' ? (
        <div className="space-y-4 text-center">
          <p
            role="alert"
            data-testid="riff-recorder-unsupported"
            className="text-xs leading-relaxed text-ink-secondary"
          >
            Audio recording is not available in this browser. Choose an audio file instead.
          </p>
          <div className="flex justify-center">
            <button
              type="button"
              data-testid="riff-recorder-back-btn"
              onClick={handleCancelClick}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-strong bg-surface-2 px-4 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px]"
            >
              Back
            </button>
          </div>
        </div>
      ) : state === 'error' ? (
        <div className="space-y-4 text-center">
          <div
            role="alert"
            data-testid="riff-recorder-error"
            className="mx-auto max-w-md rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger"
          >
            {errorMsg ?? 'Could not start audio recording on this device.'}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              data-testid="riff-recorder-cancel-btn"
              onClick={handleCancelClick}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-4 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px]"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="riff-recorder-retry-btn"
              onClick={beginCapture}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-strong bg-surface-2 px-4 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px]"
            >
              Try again
            </button>
          </div>
        </div>
      ) : (
        <div className="mx-auto max-w-lg space-y-4">
          {/* Top Hardware Strip: Live Status + Elapsed Timer + Optional Click Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  state === 'recording' ? 'bg-danger-bg' : 'bg-border-strong'
                }`}
              />
              <span
                data-testid="riff-recorder-timer"
                className="font-mono text-xl font-semibold text-ink-primary tabular-nums"
              >
                {formatRecordingTimer(elapsedSec)}
              </span>
              {limits.maxDurationSec !== null && (
                <span
                  data-testid="riff-recorder-cap"
                  className="font-mono text-xs text-ink-muted tabular-nums"
                >
                  / {formatRecordingTimer(limits.maxDurationSec)}
                </span>
              )}
            </div>

            <button
              type="button"
              data-testid="riff-recorder-click-toggle"
              aria-pressed={metronomeSnap.isPlaying}
              disabled={state === 'finalizing'}
              onClick={handleToggleClick}
              title={
                metronomeSnap.isPlaying
                  ? 'Mute metronome click'
                  : `Start metronome click (${clickBpmLabel} BPM)`
              }
              className={`inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg border px-3 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45 fine-md:min-h-[34px] ${
                metronomeSnap.isPlaying
                  ? 'border-border-strong bg-surface-2 text-ink-primary'
                  : 'border-border-subtle bg-canvas text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
              }`}
            >
              {metronomeSnap.isPlaying ? (
                <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{metronomeSnap.isPlaying ? `Click · ${clickBpmLabel}` : 'Click'}</span>
            </button>
          </div>

          {/* Live Horizontal Input Level Meter */}
          <div className="space-y-1.5">
            <div
              aria-hidden="true"
              className="h-2.5 w-full overflow-hidden rounded-full border border-border-subtle bg-canvas"
            >
              <div
                ref={levelBarRef}
                data-testid="riff-recorder-level-fill"
                className="h-full w-full origin-left bg-accent-bg"
                style={{ transform: 'scaleX(0)' }}
              />
            </div>
            <p
              data-testid="riff-recorder-status"
              className="text-left text-xs text-ink-secondary"
            >
              {limitNotice ??
                (state === 'starting'
                  ? 'Starting microphone...'
                  : state === 'finalizing'
                    ? 'Preparing recording...'
                    : 'Recording riff... Play cleanly into your mic.')}
            </p>
          </div>

          {/* Action Row: Cancel + Single Solid Amber Primary CTA `Stop & trim` */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              data-testid="riff-recorder-cancel-btn"
              disabled={state === 'finalizing'}
              onClick={handleCancelClick}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-4 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45 fine-md:min-h-[36px]"
            >
              Cancel
            </button>

            <button
              type="button"
              data-testid="riff-recorder-stop-btn"
              disabled={state !== 'recording'}
              onClick={() => finalizeRecording(null)}
              className="inline-flex min-h-[44px] select-none items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-4 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-1 disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px]"
            >
              {state === 'starting' || state === 'finalizing' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              )}
              <span>Stop &amp; trim</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
