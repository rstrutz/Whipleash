import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Gauge,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Save,
  Square,
  VolumeX,
} from 'lucide-react';
import type { Song } from '../../db/schema';
import {
  formatFileSize,
  precheckStorageQuotaBytes,
  saveMediaFile,
} from '../../db/media';
import { addSongBlock } from '../../db/mutations';
import {
  MicCaptureError,
  audioCoordinator,
  type MicCaptureHandle,
} from '../../utils/audioCoordinator';
import { formatUserError } from '../../utils/errors';
import { metronomeEngine } from '../../utils/metronomeEngine';
import { readStandaloneMetronomeBpm } from '../../utils/metronomePrefs';
import {
  VOICE_MEMO_MAX_DURATION_SEC,
  buildVoiceMemoFileName,
  formatDefaultVoiceMemoTitle,
  formatRecordingTimer,
  resolveRecordedBlobMetadata,
  selectVoiceMemoMimeType,
  shouldAutoStopVoiceMemo,
  type VoiceMemoAutoStopReason,
  type VoiceMemoExt,
} from '../../utils/voiceMemo';
import { Modal } from '../ui/Modal';

const VOICE_MEMO_MIC_OWNER_ID = 'voice-memo';

type RecorderPhase =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'preview'
  | 'saving'
  | 'error'
  | 'unsupported';

interface RecordedTake {
  blob: Blob;
  url: string;
  durationSec: number;
  baseMime: string;
  ext: VoiceMemoExt;
}

interface VoiceMemoModalProps {
  song: Song;
  onClose: () => void;
  onSaved: (blockId: string) => void;
}

type ExtendedAudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): ExtendedAudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: ExtendedAudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

function isRecordingSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  );
}

/**
 * Safari-safe In-App Voice Memo Capture modal (launched strictly from SongPage `+ Add Element` -> `Record audio`):
 * - Prefers MP4/AAC (`m4a`) with WebM fallback + quiet single-line notice
 * - Pauses `'media'` channel while keeping optional Metronome click toggleable inside the recorder
 * - Enforces 15-minute / ~25 MB safety auto-stop & finalizes cleanly on `visibilitychange` (`hidden`)
 * - Saves as a standard `audio` block at Top-of-Stack (`index 0`) with quota pre-check
 */
export function VoiceMemoModal({ song, onClose, onSaved }: VoiceMemoModalProps) {
  const supported = useMemo(() => isRecordingSupported(), []);
  const mimeChoice = useMemo(() => selectVoiceMemoMimeType(), []);

  const metronomeSnap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );

  const [phase, setPhase] = useState<RecorderPhase>(() => (supported ? 'idle' : 'unsupported'));
  const [elapsedSec, setElapsedSec] = useState(0);
  const [take, setTake] = useState<RecordedTake | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [defaultTitlePlaceholder, setDefaultTitlePlaceholder] = useState(() =>
    formatDefaultVoiceMemoTitle(),
  );
  const [autoStopNotice, setAutoStopNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Preview playback state
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);

  const levelBarRef = useRef<HTMLDivElement>(null);
  const previewAudioRef = useRef<HTMLAudioElement>(null);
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
  const phaseRef = useRef<RecorderPhase>(phase);
  const discardOnStopRef = useRef(false);
  const mountedRef = useRef(true);
  const previewUrlRef = useRef<string | null>(null);

  phaseRef.current = phase;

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

  const releaseMic = useCallback(() => {
    if (micHandleRef.current) {
      const h = micHandleRef.current;
      micHandleRef.current = null;
      h.release();
    } else if (audioCoordinator.getActiveMicOwnerId() === VOICE_MEMO_MIC_OWNER_ID) {
      audioCoordinator.releaseMicCapture(VOICE_MEMO_MIC_OWNER_ID);
    }
  }, []);

  const revokePreview = useCallback(() => {
    if (previewAudioRef.current && !previewAudioRef.current.paused) {
      previewAudioRef.current.pause();
    }
    setPreviewPlaying(false);
    setPreviewTime(0);
    setPreviewDuration(0);
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  const finalizeRecording = useCallback(
    (reason: VoiceMemoAutoStopReason = null) => {
      stopTimer();
      stopMeter();

      if (reason === 'duration') {
        setAutoStopNotice('Reached the 15-minute recording limit. Review and save your take below.');
      } else if (reason === 'size') {
        setAutoStopNotice('Reached the 25 MB recording limit. Review and save your take below.');
      }

      const rec = recorderRef.current;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
          return;
        } catch {
          // Fall through to mic teardown if stop throws
        }
      }
      releaseMic();
    },
    [stopTimer, stopMeter, releaseMic],
  );

  // Finalize cleanly on screen lock / tab switch so locking a screen never loses a take
  useEffect(() => {
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'hidden' &&
        (phaseRef.current === 'recording' || phaseRef.current === 'paused')
      ) {
        finalizeRecording(null);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [finalizeRecording]);

  // Guaranteed complete teardown on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardOnStopRef.current = true;
      stopTimer();
      stopMeter();
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          // Ignore stop errors on unmount
        }
      }
      releaseMic();
      revokePreview();
    };
  }, [stopTimer, stopMeter, releaseMic, revokePreview]);

  const startMeter = useCallback(
    (stream: MediaStream) => {
      const Ctor = getAudioContextConstructor();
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
          if (phaseRef.current === 'recording') {
            meterAnalyserRef.current.getFloatTimeDomainData(buf);
            let sumSq = 0;
            for (let i = 0; i < buf.length; i += 1) {
              sumSq += buf[i] * buf[i];
            }
            const rms = Math.sqrt(sumSq / buf.length);
            // Map musical input dynamics cleanly onto 0..1 matte bar
            const scaled = Math.min(1, Math.pow(rms * 5.2, 0.72));
            setMeterWidth(scaled);
          } else {
            setMeterWidth(0);
          }
          meterRafRef.current = window.requestAnimationFrame(tick);
        };
        meterRafRef.current = window.requestAnimationFrame(tick);
      } catch {
        // Meter is visual enhancement only; never block recording
      }
    },
    [setMeterWidth],
  );

  const startTimer = useCallback(() => {
    stopTimer();
    timerIdRef.current = window.setInterval(() => {
      if (phaseRef.current !== 'recording') return;
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
      const limit = shouldAutoStopVoiceMemo(elapsedRef.current, bytesRef.current);
      if (limit) {
        finalizeRecording(limit);
      }
    }, 1000);
  }, [stopTimer, finalizeRecording]);

  const handleStartRecording = () => {
    if (!supported) {
      setPhase('unsupported');
      return;
    }

    revokePreview();
    setTake(null);
    setErrorMsg(null);
    setAutoStopNotice(null);
    chunksRef.current = [];
    bytesRef.current = 0;
    elapsedRef.current = 0;
    setElapsedSec(0);
    discardOnStopRef.current = false;

    void audioCoordinator
      .claimMicCapture(VOICE_MEMO_MIC_OWNER_ID, () => {
        if (phaseRef.current === 'recording' || phaseRef.current === 'paused') {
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
            const limit = shouldAutoStopVoiceMemo(elapsedRef.current, bytesRef.current);
            if (limit && (phaseRef.current === 'recording' || phaseRef.current === 'paused')) {
              finalizeRecording(limit);
            }
          }
        };

        recorder.onerror = () => {
          stopTimer();
          stopMeter();
          releaseMic();
          if (mountedRef.current) {
            setErrorMsg('Recording stopped unexpectedly. Try recording again.');
            setPhase('error');
          }
        };

        recorder.onstop = () => {
          stopTimer();
          stopMeter();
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
            setPhase('error');
            return;
          }

          const url = URL.createObjectURL(blob);
          previewUrlRef.current = url;
          const nowTitle = formatDefaultVoiceMemoTitle();
          setDefaultTitlePlaceholder(nowTitle);
          setTake({
            blob,
            url,
            durationSec: Math.max(1, elapsedRef.current),
            baseMime: resolved.baseMime,
            ext: resolved.ext,
          });
          setPreviewTime(0);
          setPreviewDuration(Math.max(1, elapsedRef.current));
          setPhase('preview');
        };

        startMeter(handle.stream);
        recorder.start(1000);
        setPhase('recording');
        startTimer();
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        stopTimer();
        stopMeter();
        releaseMic();
        if (err instanceof MicCaptureError) {
          if (err.code === 'cancelled') {
            setPhase('idle');
            return;
          }
          if (err.code === 'denied') {
            setErrorMsg(
              'Microphone access is blocked. Allow microphone access in your browser settings to record.',
            );
            setPhase('error');
            return;
          }
          if (err.code === 'unavailable') {
            setErrorMsg('No microphone was found on this device.');
            setPhase('error');
            return;
          }
        }
        setErrorMsg('Could not start audio recording on this device.');
        setPhase('error');
      });
  };

  const handlePauseResume = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (phase === 'recording' && typeof rec.pause === 'function') {
      try {
        rec.pause();
        stopTimer();
        setMeterWidth(0);
        setPhase('paused');
      } catch {
        // Ignore unsupported pause
      }
    } else if (phase === 'paused' && typeof rec.resume === 'function') {
      try {
        rec.resume();
        setPhase('recording');
        startTimer();
      } catch {
        // Ignore unsupported resume
      }
    }
  };

  const handleToggleClick = () => {
    if (metronomeSnap.isPlaying) {
      metronomeEngine.stop();
      return;
    }
    const targetBpm = song.metadata.bpm ?? readStandaloneMetronomeBpm();
    void metronomeEngine.start(targetBpm, song.metadata.timeSignature);
  };

  const handleTogglePreviewPlay = async () => {
    const audio = previewAudioRef.current;
    if (!audio || !take) return;
    if (!audio.paused) {
      audio.pause();
      setPreviewPlaying(false);
      return;
    }
    audioCoordinator.pauseChannel('media');
    try {
      await audio.play();
      setPreviewPlaying(true);
    } catch {
      setPreviewPlaying(false);
    }
  };

  const handleRecordAgain = () => {
    revokePreview();
    setTake(null);
    setAutoStopNotice(null);
    setErrorMsg(null);
    setElapsedSec(0);
    elapsedRef.current = 0;
    setPhase('idle');
  };

  const handleSaveToSong = async () => {
    if (!take || phase === 'saving') return;
    if (previewAudioRef.current && !previewAudioRef.current.paused) {
      previewAudioRef.current.pause();
      setPreviewPlaying(false);
    }

    setPhase('saving');
    setErrorMsg(null);

    const displayTitle = titleDraft.trim() || defaultTitlePlaceholder;
    const fileName = buildVoiceMemoFileName(displayTitle, take.ext);

    try {
      await precheckStorageQuotaBytes(take.blob.size, fileName);
      const file = new File([take.blob], fileName, { type: take.baseMime });
      const meta = await saveMediaFile(file);
      const created = await addSongBlock(song.id, {
        type: 'audio',
        title: displayTitle,
        mediaId: meta.mediaId,
        fileName: meta.name,
        mimeType: meta.mimeType,
      });
      revokePreview();
      onSaved(created.id);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Could not save recording to this song.'));
      setPhase('preview');
    }
  };

  const canPauseResume =
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.prototype?.pause === 'function' &&
    typeof MediaRecorder.prototype?.resume === 'function';

  const clickBpmLabel = metronomeSnap.isPlaying
    ? metronomeSnap.bpm
    : (song.metadata.bpm ?? readStandaloneMetronomeBpm());

  const closeOnBackdrop = phase === 'idle' || phase === 'error' || phase === 'unsupported';

  return (
    <Modal
      open
      onClose={onClose}
      title="Record audio"
      description={song.title}
      size="sm"
      mobileSheet
      closeOnBackdrop={closeOnBackdrop}
      modalId="voice-memo-modal"
      testId="voice-memo-modal"
      footer={
        phase === 'preview' || phase === 'saving' ? (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="voice-memo-discard-btn"
              disabled={phase === 'saving'}
              onClick={handleRecordAgain}
              className="inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-45 md:min-h-[36px]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Record again</span>
            </button>

            <button
              type="button"
              data-testid="voice-memo-save-btn"
              disabled={phase === 'saving'}
              onClick={() => void handleSaveToSong()}
              className="inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg bg-accent-bg px-4 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-45 md:min-h-[36px]"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{phase === 'saving' ? 'Saving...' : 'Save to song'}</span>
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4">
        {errorMsg && (
          <div
            role="alert"
            data-testid="voice-memo-error"
            className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            {errorMsg}
          </div>
        )}

        {autoStopNotice && (
          <p
            role="status"
            data-testid="voice-memo-limit-notice"
            className="rounded-lg border border-border-strong bg-surface-2 px-3 py-2 text-xs text-ink-secondary"
          >
            {autoStopNotice}
          </p>
        )}

        {phase === 'unsupported' ? (
          <div
            data-testid="voice-memo-unsupported"
            className="rounded-xl border border-border-subtle bg-inset px-4 py-6 text-center text-xs text-ink-secondary"
          >
            Audio recording is not available in this browser.
          </div>
        ) : phase === 'preview' || phase === 'saving' ? (
          <div data-testid="voice-memo-preview-panel" className="space-y-3.5">
            {take && (
              <>
                <audio
                  ref={previewAudioRef}
                  src={take.url}
                  preload="metadata"
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 0) {
                      setPreviewDuration(dur);
                    }
                  }}
                  onTimeUpdate={(e) => {
                    setPreviewTime(e.currentTarget.currentTime);
                  }}
                  onEnded={() => {
                    setPreviewPlaying(false);
                    setPreviewTime(0);
                  }}
                  className="hidden"
                />

                {/* Matte Inline Preview Player */}
                <div className="rounded-xl border border-border-subtle bg-inset p-3.5">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      data-testid="voice-memo-preview-play-btn"
                      onClick={() => void handleTogglePreviewPlay()}
                      aria-label={previewPlaying ? 'Pause preview' : 'Play preview'}
                      className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 md:h-9 md:w-9"
                    >
                      {previewPlaying ? (
                        <Pause className="h-4 w-4 fill-current" />
                      ) : (
                        <Play className="ml-0.5 h-4 w-4 fill-current" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <input
                        type="range"
                        min={0}
                        max={previewDuration > 0 ? previewDuration : take.durationSec}
                        step={0.1}
                        value={Math.min(
                          previewTime,
                          previewDuration > 0 ? previewDuration : take.durationSec,
                        )}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          setPreviewTime(next);
                          if (previewAudioRef.current) {
                            previewAudioRef.current.currentTime = next;
                          }
                        }}
                        aria-label="Preview timeline"
                        style={{ accentColor: 'var(--color-accent-bg)' }}
                        className="h-6 w-full cursor-pointer max-md:text-base"
                      />
                      <div className="flex items-center justify-between font-mono text-[11px] text-ink-secondary tabular-nums">
                        <span>
                          {formatRecordingTimer(previewTime)} /{' '}
                          {formatRecordingTimer(
                            previewDuration > 0 ? previewDuration : take.durationSec,
                          )}
                        </span>
                        <span>
                          {take.ext.toUpperCase()} · {formatFileSize(take.blob.size)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Optional Title Input */}
                <div>
                  <label
                    htmlFor="voice-memo-title-input"
                    className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-ink-secondary"
                  >
                    Title (optional)
                  </label>
                  <input
                    id="voice-memo-title-input"
                    data-testid="voice-memo-title-input"
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    placeholder={defaultTitlePlaceholder}
                    maxLength={80}
                    className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40 max-md:text-base md:min-h-[36px]"
                  />
                </div>
              </>
            )}
          </div>
        ) : (
          <div data-testid="voice-memo-capture-panel" className="space-y-4">
            {/* Matte Timer, Status & Click Mute Toggle */}
            <div className="rounded-xl border border-border-subtle bg-inset px-4 py-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      phase === 'recording'
                        ? 'bg-danger-bg'
                        : phase === 'paused'
                          ? 'bg-accent-bg'
                          : 'bg-border-strong'
                    }`}
                  />
                  <span
                    data-testid="voice-memo-timer"
                    className="font-mono text-xl font-semibold text-ink-primary tabular-nums"
                  >
                    {formatRecordingTimer(elapsedSec)}
                  </span>
                  <span className="font-mono text-xs text-ink-muted tabular-nums">
                    / {formatRecordingTimer(VOICE_MEMO_MAX_DURATION_SEC)}
                  </span>
                </div>

                {/* Quiet 1-Tap Click Toggle */}
                <button
                  type="button"
                  data-testid="voice-memo-click-toggle"
                  aria-pressed={metronomeSnap.isPlaying}
                  onClick={handleToggleClick}
                  title={
                    metronomeSnap.isPlaying
                      ? 'Mute metronome click'
                      : `Start metronome click (${clickBpmLabel} BPM)`
                  }
                  className={`inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium tabular-nums transition-colors md:min-h-[32px] ${
                    metronomeSnap.isPlaying
                      ? 'border-accent-border bg-accent-soft text-accent'
                      : 'border-border-subtle bg-canvas text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                  }`}
                >
                  {metronomeSnap.isPlaying ? (
                    <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {metronomeSnap.isPlaying ? `Click · ${clickBpmLabel}` : 'Click'}
                  </span>
                </button>
              </div>

              {/* Matte Horizontal Input-Level Meter */}
              <div className="mt-4 space-y-1.5">
                <div
                  aria-hidden="true"
                  className="h-2.5 w-full overflow-hidden rounded-full border border-border-subtle bg-surface-1"
                >
                  <div
                    ref={levelBarRef}
                    data-testid="voice-memo-level-fill"
                    className="h-full w-full origin-left bg-accent-bg"
                    style={{ transform: 'scaleX(0)' }}
                  />
                </div>
                <p className="text-[11px] text-ink-muted">
                  {phase === 'recording'
                    ? 'Recording...'
                    : phase === 'paused'
                      ? 'Paused'
                      : 'Ready to record'}
                </p>
              </div>
            </div>

            {/* Capture Transport Controls */}
            <div className="flex items-center justify-center gap-2">
              {phase === 'idle' || phase === 'error' ? (
                <button
                  type="button"
                  data-testid="voice-memo-record-btn"
                  onClick={handleStartRecording}
                  className="inline-flex min-h-[44px] w-full select-none items-center justify-center gap-2 rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  <span>Record</span>
                </button>
              ) : (
                <>
                  {canPauseResume && (
                    <button
                      type="button"
                      data-testid="voice-memo-pause-btn"
                      onClick={handlePauseResume}
                      className="inline-flex min-h-[44px] flex-1 select-none items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[36px]"
                    >
                      {phase === 'paused' ? (
                        <>
                          <Play className="ml-0.5 h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          <span>Resume</span>
                        </>
                      ) : (
                        <>
                          <Pause className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          <span>Pause</span>
                        </>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="voice-memo-stop-btn"
                    onClick={() => finalizeRecording(null)}
                    className="inline-flex min-h-[44px] flex-1 select-none items-center justify-center gap-1.5 rounded-lg bg-danger-bg px-4 text-xs font-semibold text-danger-fg transition-colors hover:bg-danger-bg-hover md:min-h-[36px]"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>Stop</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Quiet Single-Line WebM Fallback Note (only when MP4 recording is unsupported) */}
        {supported && mimeChoice.isWebmFallback && (
          <p
            data-testid="voice-memo-webm-note"
            className="text-[11px] leading-snug text-ink-muted"
          >
            This browser records in WebM format, which may not play on iPhone or iPad.
          </p>
        )}
      </div>
    </Modal>
  );
}
