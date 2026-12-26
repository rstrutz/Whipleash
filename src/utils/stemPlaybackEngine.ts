import { unlockWebAudioContextSync } from './audioCoordinator';
import { clampAudioSpeed } from './audioSpeedPrefs';
import {
  PRACTICE_STEM_IDS,
  computeStemEffectiveGains,
  type PracticeStemId,
  type StemMixState,
} from './stemMixPrefs';

const GAIN_RAMP_TIME_CONSTANT_SEC = 0.015;
const DRIFT_NUDGE_MIN_SEC = 0.025;
const DRIFT_HARD_SEEK_SEC = 0.12;
const DRIFT_CHECK_INTERVAL_MS = 150;

function safeTime(val: number): number {
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function applyPitchPreservingRate(audio: HTMLAudioElement, rate: number): void {
  const clamped = clampAudioSpeed(rate);
  audio.playbackRate = clamped;
  audio.preservesPitch = true;
  (
    audio as HTMLAudioElement & {
      webkitPreservesPitch?: boolean;
      mozPreservesPitch?: boolean;
    }
  ).webkitPreservesPitch = true;
  (
    audio as HTMLAudioElement & {
      mozPreservesPitch?: boolean;
    }
  ).mozPreservesPitch = true;
}

export interface StemPlaybackEngineCallbacks {
  onTimeUpdate?: (seconds: number) => void;
  onEnded?: () => void;
  onError?: () => void;
}

export interface StemPlaybackEngineOptions {
  blobs: Record<PracticeStemId, Blob>;
  durationHint?: number;
  initialSpeed?: number;
  initialMix: StemMixState;
  callbacks?: StemPlaybackEngineCallbacks;
  /** Optional dependency injection for unit testing without real AudioContext / DOM media. */
  createAudioElement?: () => HTMLAudioElement;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  createAudioContext?: () => AudioContext | null;
}

function createDefaultAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  const Ctor = window.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Sample-locked 6-stem Web Audio playback engine:
 * - Drives 6 synchronized `<audio>` elements backed by local OPFS stem Blob Object URLs
 *   so native pitch-preserving speed (`0.5×`–`1.25×`) works seamlessly across all 6 stems.
 * - Routes `6× MediaElementAudioSourceNode -> 6× GainNode -> Master GainNode ->
 *   DynamicsCompressorNode (-2 dB safety limiter) -> destination` for click-free M/S/fader
 *   adjustments and zero harsh digital clipping when boosting multiple stems above `100%`.
 */
export class StemPlaybackEngine {
  private readonly elements: Record<PracticeStemId, HTMLAudioElement>;
  private readonly objectUrls: Record<PracticeStemId, string>;
  private readonly revokeObjectUrlFn: (url: string) => void;
  private readonly callbacks: StemPlaybackEngineCallbacks;
  private readonly durationHint: number;

  private audioCtx: AudioContext | null = null;
  private readonly createAudioContextFn: () => AudioContext | null;
  private graphInitialized = false;
  private gainNodes: Partial<Record<PracticeStemId, GainNode>> = {};
  private sourceNodes: Partial<Record<PracticeStemId, MediaElementAudioSourceNode>> = {};
  private masterGainNode: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;

  private mix: StemMixState;
  private baseSpeed: number;
  private lastDriftCheckMs = 0;
  private disposed = false;

  private readonly masterTimeUpdateHandler: () => void;
  private readonly masterEndedHandler: () => void;
  private readonly stemErrorHandler: () => void;

  constructor(options: StemPlaybackEngineOptions) {
    this.callbacks = options.callbacks ?? {};
    this.durationHint = safeTime(options.durationHint ?? 0);
    this.mix = options.initialMix;
    this.baseSpeed = clampAudioSpeed(options.initialSpeed ?? 1.0);
    this.createAudioContextFn = options.createAudioContext ?? createDefaultAudioContext;
    this.revokeObjectUrlFn =
      options.revokeObjectUrl ??
      ((url: string) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors
        }
      });

    const createEl =
      options.createAudioElement ??
      (() => {
        const el = document.createElement('audio');
        el.preload = 'auto';
        return el;
      });
    const createUrl = options.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));

    this.elements = {} as Record<PracticeStemId, HTMLAudioElement>;
    this.objectUrls = {} as Record<PracticeStemId, string>;

    this.masterTimeUpdateHandler = () => {
      if (this.disposed) return;
      this.callbacks.onTimeUpdate?.(this.getCurrentTime());
    };
    this.masterEndedHandler = () => {
      if (this.disposed) return;
      this.pause();
      this.callbacks.onEnded?.();
    };
    this.stemErrorHandler = () => {
      if (this.disposed) return;
      this.pause();
      this.callbacks.onError?.();
    };

    for (const id of PRACTICE_STEM_IDS) {
      const url = createUrl(options.blobs[id]);
      const el = createEl();
      el.preload = 'auto';
      el.src = url;
      applyPitchPreservingRate(el, this.baseSpeed);
      el.addEventListener('error', this.stemErrorHandler);
      this.objectUrls[id] = url;
      this.elements[id] = el;
    }

    const master = this.getMasterElement();
    master.addEventListener('timeupdate', this.masterTimeUpdateHandler);
    master.addEventListener('ended', this.masterEndedHandler);

    // Apply initial mix levels to element fallbacks (Web Audio graph binds lazily on first play)
    this.applyFallbackElementGains();
  }

  private getMasterElement(): HTMLAudioElement {
    return this.elements.vocals;
  }

  private ensureWebAudioGraph(): void {
    if (this.graphInitialized || this.disposed) return;
    this.graphInitialized = true;

    const ctx = this.createAudioContextFn();
    if (
      !ctx ||
      typeof ctx.createMediaElementSource !== 'function' ||
      typeof ctx.createGain !== 'function'
    ) {
      return;
    }

    try {
      const masterGain = ctx.createGain();
      const compressor =
        typeof ctx.createDynamicsCompressor === 'function'
          ? ctx.createDynamicsCompressor()
          : null;

      if (compressor) {
        compressor.threshold.value = -2;
        compressor.knee.value = 6;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.08;
        masterGain.connect(compressor);
        compressor.connect(ctx.destination);
      } else {
        masterGain.connect(ctx.destination);
      }

      for (const id of PRACTICE_STEM_IDS) {
        const el = this.elements[id];
        // Reset raw element gain to unity once Web Audio controls per-stem gain cleanly
        el.muted = false;
        el.volume = 1;
        const src = ctx.createMediaElementSource(el);
        const gain = ctx.createGain();
        src.connect(gain);
        gain.connect(masterGain);
        this.sourceNodes[id] = src;
        this.gainNodes[id] = gain;
      }

      this.audioCtx = ctx;
      this.masterGainNode = masterGain;
      this.limiterNode = compressor;
      this.applyMix(this.mix, true);
    } catch {
      // Fall back cleanly to HTMLMediaElement volume/muted control if MediaElementSource fails
      try {
        void ctx.close?.();
      } catch {
        // Ignore close errors
      }
      this.audioCtx = null;
      this.masterGainNode = null;
      this.limiterNode = null;
      this.gainNodes = {};
      this.sourceNodes = {};
      this.applyFallbackElementGains();
    }
  }

  private applyFallbackElementGains(): void {
    const { perStem, headroomGain } = computeStemEffectiveGains(this.mix);
    for (const id of PRACTICE_STEM_IDS) {
      const el = this.elements[id];
      const effective = perStem[id] * headroomGain;
      el.muted = effective <= 1e-6;
      el.volume = Math.max(0, Math.min(1, effective));
    }
  }

  applyMix(nextMix: StemMixState, immediate = false): void {
    this.mix = nextMix;
    if (this.disposed) return;

    if (!this.audioCtx || !this.masterGainNode) {
      this.applyFallbackElementGains();
      return;
    }

    const { perStem, headroomGain } = computeStemEffectiveGains(nextMix);
    const now = this.audioCtx.currentTime;

    if (immediate || typeof this.masterGainNode.gain.setTargetAtTime !== 'function') {
      this.masterGainNode.gain.value = headroomGain;
    } else {
      this.masterGainNode.gain.setTargetAtTime(headroomGain, now, GAIN_RAMP_TIME_CONSTANT_SEC);
    }

    for (const id of PRACTICE_STEM_IDS) {
      const node = this.gainNodes[id];
      if (!node) continue;
      const target = perStem[id];
      if (immediate || typeof node.gain.setTargetAtTime !== 'function') {
        node.gain.value = target;
      } else {
        node.gain.setTargetAtTime(target, now, GAIN_RAMP_TIME_CONSTANT_SEC);
      }
    }
  }

  getDuration(): number {
    const masterDur = this.getMasterElement().duration;
    if (Number.isFinite(masterDur) && masterDur > 0) return masterDur;
    return this.durationHint;
  }

  getCurrentTime(): number {
    return safeTime(this.getMasterElement().currentTime);
  }

  isPlaying(): boolean {
    if (this.disposed) return false;
    const master = this.getMasterElement();
    return !master.paused && !master.ended;
  }

  setSpeed(rate: number): void {
    this.baseSpeed = clampAudioSpeed(rate);
    if (this.disposed) return;
    for (const id of PRACTICE_STEM_IDS) {
      applyPitchPreservingRate(this.elements[id], this.baseSpeed);
    }
  }

  seek(seconds: number): void {
    if (this.disposed) return;
    const dur = this.getDuration();
    const clamped = dur > 0 ? Math.min(dur, safeTime(seconds)) : safeTime(seconds);
    for (const id of PRACTICE_STEM_IDS) {
      try {
        this.elements[id].currentTime = clamped;
      } catch {
        // Ignore seek before metadata ready
      }
      applyPitchPreservingRate(this.elements[id], this.baseSpeed);
    }
    this.lastDriftCheckMs = performance.now();
  }

  async play(atSeconds?: number): Promise<boolean> {
    if (this.disposed) return false;
    this.ensureWebAudioGraph();
    if (this.audioCtx) {
      unlockWebAudioContextSync(this.audioCtx);
    }

    const target = atSeconds !== undefined ? safeTime(atSeconds) : this.getCurrentTime();
    for (const id of PRACTICE_STEM_IDS) {
      const el = this.elements[id];
      applyPitchPreservingRate(el, this.baseSpeed);
      if (atSeconds !== undefined || Math.abs(safeTime(el.currentTime) - target) > 0.015) {
        try {
          el.currentTime = target;
        } catch {
          // Ignore seek errors on pre-ready media
        }
      }
    }

    try {
      await Promise.all(PRACTICE_STEM_IDS.map((id) => Promise.resolve(this.elements[id].play())));
      if (this.disposed) {
        this.pause();
        return false;
      }
      this.lastDriftCheckMs = performance.now();
      return this.isPlaying();
    } catch {
      this.pause();
      return false;
    }
  }

  pause(): void {
    for (const id of PRACTICE_STEM_IDS) {
      const el = this.elements[id];
      if (!el.paused) {
        try {
          el.pause();
        } catch {
          // Ignore pause errors
        }
      }
      applyPitchPreservingRate(el, this.baseSpeed);
    }
  }

  /**
   * Lightweight drift-correction watchdog called from the rAF loop while playing:
   * - `25–120 ms` drift: micro playback-rate nudge (`±1.5%`) pulls stem back silently
   * - `> 120 ms` drift: hard seek to master stem clock
   */
  syncDrift(nowMs = performance.now()): void {
    if (this.disposed || !this.isPlaying()) return;
    if (nowMs - this.lastDriftCheckMs < DRIFT_CHECK_INTERVAL_MS) return;
    this.lastDriftCheckMs = nowMs;

    const masterTime = this.getCurrentTime();
    for (const id of PRACTICE_STEM_IDS) {
      if (id === 'vocals') continue;
      const el = this.elements[id];
      if (el.paused || el.ended) continue;
      const drift = safeTime(el.currentTime) - masterTime;
      const absDrift = Math.abs(drift);

      if (absDrift > DRIFT_HARD_SEEK_SEC) {
        try {
          el.currentTime = masterTime;
        } catch {
          // Ignore seek error
        }
        applyPitchPreservingRate(el, this.baseSpeed);
      } else if (absDrift > DRIFT_NUDGE_MIN_SEC) {
        const nudge = drift > 0 ? 0.985 : 1.015;
        applyPitchPreservingRate(el, this.baseSpeed * nudge);
      } else if (Math.abs(el.playbackRate - this.baseSpeed) > 0.002) {
        applyPitchPreservingRate(el, this.baseSpeed);
      }
    }
  }

  /** Exposed primarily for unit verification of per-stem AudioElement sync state. */
  getElement(stemId: PracticeStemId): HTMLAudioElement {
    return this.elements[stemId];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pause();

    const master = this.getMasterElement();
    master.removeEventListener('timeupdate', this.masterTimeUpdateHandler);
    master.removeEventListener('ended', this.masterEndedHandler);

    for (const id of PRACTICE_STEM_IDS) {
      const el = this.elements[id];
      el.removeEventListener('error', this.stemErrorHandler);
      try {
        el.removeAttribute('src');
        el.load?.();
      } catch {
        // Ignore teardown errors
      }
      this.revokeObjectUrlFn(this.objectUrls[id]);
    }

    for (const node of Object.values(this.sourceNodes)) {
      try {
        node?.disconnect();
      } catch {
        // Ignore
      }
    }
    for (const node of Object.values(this.gainNodes)) {
      try {
        node?.disconnect();
      } catch {
        // Ignore
      }
    }
    try {
      this.masterGainNode?.disconnect();
      this.limiterNode?.disconnect();
    } catch {
      // Ignore
    }
    if (this.audioCtx && typeof this.audioCtx.close === 'function') {
      void Promise.resolve(this.audioCtx.close()).catch(() => {});
    }
    this.audioCtx = null;
    this.masterGainNode = null;
    this.limiterNode = null;
    this.gainNodes = {};
    this.sourceNodes = {};
  }
}
