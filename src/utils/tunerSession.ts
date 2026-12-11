import {
  TUNER_WINDOW_SIZE,
  TunerSmoother,
  detectPitchYin,
} from '../music/tuner';
import {
  MicCaptureError,
  audioCoordinator,
  type MicCaptureHandle,
} from './audioCoordinator';

export const TUNER_MIC_OWNER_ID = 'chromatic-tuner';
const ANALYSIS_INTERVAL_MS = 40; // ~25 Hz crisp meter updates without wasting battery

export type TunerSessionStatus =
  | 'idle'
  | 'requesting'
  | 'listening'
  | 'paused-hidden'
  | 'denied'
  | 'unavailable'
  | 'error';

export interface TunerSessionSnapshot {
  status: TunerSessionStatus;
  frequencyHz: number | null;
  clarity: number;
  held: boolean;
}

type StateListener = () => void;

type ExtendedAudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): ExtendedAudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: ExtendedAudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Lightweight singleton controller for Chromatic Tuner mic capture so `start()`
 * can invoke `audioCoordinator.claimMicCapture()` synchronously inside the user
 * click / `T` keydown gesture (preserving iOS Safari gesture activation).
 */
class TunerSessionController {
  private status: TunerSessionStatus = 'idle';
  private frequencyHz: number | null = null;
  private clarity = 0;
  private held = false;

  private generation = 0;
  private micHandle: MicCaptureHandle | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeBuffer: Float32Array<ArrayBuffer> | null = null;
  private rafId: number | null = null;
  private lastTickMs = 0;
  private readonly smoother = new TunerSmoother();
  private visibilityAttached = false;

  private readonly listeners = new Set<StateListener>();
  private snapshot: TunerSessionSnapshot;

  constructor() {
    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): TunerSessionSnapshot {
    return {
      status: this.status,
      frequencyHz: this.frequencyHz,
      clarity: this.clarity,
      held: this.held,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  private handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (this.status === 'listening' || this.status === 'requesting') {
        this.stop('paused-hidden');
      }
    }
  };

  private attachVisibility(): void {
    if (this.visibilityAttached || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityAttached = true;
  }

  private detachVisibility(): void {
    if (!this.visibilityAttached || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityAttached = false;
  }

  private teardownAudioGraph(): void {
    if (this.rafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.sourceNode = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.analyser = null;
    }
    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
        void Promise.resolve(ctx.close()).catch(() => {});
      }
    }
    this.timeBuffer = null;
  }

  private runAnalysisFrame = (frameTs: number): void => {
    if (this.status !== 'listening' || !this.analyser || !this.audioCtx || !this.timeBuffer) {
      this.rafId = null;
      return;
    }

    if (frameTs - this.lastTickMs >= ANALYSIS_INTERVAL_MS) {
      this.lastTickMs = frameTs;
      this.analyser.getFloatTimeDomainData(this.timeBuffer);
      const detected = detectPitchYin(this.timeBuffer, this.audioCtx.sampleRate);
      const smoothed = this.smoother.push(detected, frameTs);

      const nextFreq = smoothed?.frequencyHz ?? null;
      const nextClarity = smoothed?.clarity ?? 0;
      const nextHeld = smoothed?.held ?? false;

      if (
        nextFreq !== this.frequencyHz ||
        nextHeld !== this.held ||
        Math.abs(nextClarity - this.clarity) > 0.05
      ) {
        this.frequencyHz = nextFreq;
        this.clarity = nextClarity;
        this.held = nextHeld;
        this.emit();
      }
    }

    this.rafId = window.requestAnimationFrame(this.runAnalysisFrame);
  };

  subscribe = (listener: StateListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): TunerSessionSnapshot => this.snapshot;

  /**
   * Starts microphone listening directly inside the caller's user gesture.
   */
  start(): void {
    const gen = ++this.generation;
    this.teardownAudioGraph();
    if (this.micHandle) {
      const old = this.micHandle;
      this.micHandle = null;
      old.release();
    }

    this.smoother.reset();
    this.status = 'requesting';
    this.frequencyHz = null;
    this.clarity = 0;
    this.held = false;
    this.attachVisibility();
    this.emit();

    const Ctor = getAudioContextConstructor();
    if (!Ctor) {
      this.detachVisibility();
      this.status = 'unavailable';
      this.emit();
      return;
    }

    // Create & prime AudioContext synchronously inside user gesture before awaiting getUserMedia
    let ctx: AudioContext | null = null;
    try {
      ctx = new Ctor();
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void Promise.resolve(ctx.resume()).catch(() => {});
      }
    } catch {
      ctx = null;
    }

    void audioCoordinator
      .claimMicCapture(TUNER_MIC_OWNER_ID, () => {
        if (gen === this.generation) {
          this.stop('idle');
        }
      })
      .then(async (handle) => {
        if (gen !== this.generation) {
          handle.release();
          if (ctx && ctx.state !== 'closed') {
            void Promise.resolve(ctx.close()).catch(() => {});
          }
          return;
        }

        const activeCtx = ctx ?? new Ctor();
        if (activeCtx.state === 'suspended' && typeof activeCtx.resume === 'function') {
          await activeCtx.resume().catch(() => {});
        }
        if (gen !== this.generation) {
          handle.release();
          if (activeCtx.state !== 'closed') {
            void Promise.resolve(activeCtx.close()).catch(() => {});
          }
          return;
        }

        const fftSize =
          activeCtx.sampleRate > 64000 ? TUNER_WINDOW_SIZE * 2 : TUNER_WINDOW_SIZE;
        const source = activeCtx.createMediaStreamSource(handle.stream);
        const analyser = activeCtx.createAnalyser();
        analyser.fftSize = fftSize;
        analyser.smoothingTimeConstant = 0;
        source.connect(analyser);

        this.micHandle = handle;
        this.audioCtx = activeCtx;
        this.sourceNode = source;
        this.analyser = analyser;
        this.timeBuffer = new Float32Array(new ArrayBuffer(fftSize * 4));
        this.lastTickMs = 0;
        this.status = 'listening';
        this.emit();

        if (typeof window !== 'undefined') {
          this.rafId = window.requestAnimationFrame(this.runAnalysisFrame);
        }
      })
      .catch((err) => {
        if (ctx && ctx.state !== 'closed') {
          void Promise.resolve(ctx.close()).catch(() => {});
        }
        if (gen !== this.generation) return;
        this.detachVisibility();
        if (err instanceof MicCaptureError) {
          if (err.code === 'cancelled') {
            this.status = 'idle';
          } else if (err.code === 'denied') {
            this.status = 'denied';
          } else if (err.code === 'unavailable') {
            this.status = 'unavailable';
          } else {
            this.status = 'error';
          }
        } else {
          this.status = 'error';
        }
        this.frequencyHz = null;
        this.clarity = 0;
        this.held = false;
        this.emit();
      });
  }

  stop(nextStatus: 'idle' | 'paused-hidden' = 'idle'): void {
    this.generation += 1;
    this.detachVisibility();
    this.teardownAudioGraph();

    if (this.micHandle) {
      const handle = this.micHandle;
      this.micHandle = null;
      handle.release();
    } else if (audioCoordinator.getActiveMicOwnerId() === TUNER_MIC_OWNER_ID) {
      audioCoordinator.releaseMicCapture(TUNER_MIC_OWNER_ID);
    }

    this.smoother.reset();
    this.status = nextStatus;
    this.frequencyHz = null;
    this.clarity = 0;
    this.held = false;
    this.emit();
  }
}

export const tunerSession = new TunerSessionController();
