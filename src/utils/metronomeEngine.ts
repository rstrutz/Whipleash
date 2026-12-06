import {
  DEFAULT_METRONOME_BPM,
  DEFAULT_TIME_SIGNATURE,
  clampBpm,
  getStepAccentTier,
  getStepDurationSeconds,
  parseTimeSignature,
  type BeatAccentTier,
  type ParsedTimeSignature,
} from '../music/metronomeMeter';
import { audioCoordinator } from './audioCoordinator';
import {
  readMetronomePrefs,
  sanitizeMetronomePrefs,
  writeMetronomePrefs,
  type MetronomePrefs,
} from './metronomePrefs';

export const METRONOME_PLAYER_ID = 'metronome';

const SCHEDULER_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.1;
const CATCHUP_CLAMP_SEC = 0.15;
const IDLE_SUSPEND_DELAY_MS = 5000;

export interface MetronomeBeatEvent {
  beatIndex: number;
  beatsPerBar: number;
  tier: BeatAccentTier;
}

export interface MetronomeSnapshot {
  isPlaying: boolean;
  bpm: number;
  timeSignature: string;
  meter: ParsedTimeSignature;
  prefs: MetronomePrefs;
  interrupted: boolean;
}

type StateListener = () => void;
type BeatListener = (event: MetronomeBeatEvent) => void;

type ExtendedAudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): ExtendedAudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: ExtendedAudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

function configureIosPlaybackAudioSession(): void {
  if (typeof navigator === 'undefined') return;
  try {
    const nav = navigator as Navigator & {
      audioSession?: { type: string };
    };
    if (nav.audioSession && 'type' in nav.audioSession) {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // Ignore unsupported or read-only audioSession implementations
  }
}

/**
 * Pure Web Audio synthesized click voices (zero bundled .wav files).
 */
function scheduleSynthesizedVoice(
  ctx: AudioContext,
  time: number,
  sound: MetronomePrefs['sound'],
  tier: BeatAccentTier,
  masterVolume: number,
): void {
  const vol = Math.min(1, Math.max(0, masterVolume));
  if (vol <= 0.001) return;

  const tierGain: Record<BeatAccentTier, number> = {
    strong: 1.0,
    secondary: 0.72,
    normal: 0.52,
    sub: 0.28,
  };
  const peak = Math.max(0.001, vol * tierGain[tier]);

  if (sound === 'woodblock') {
    const baseFreq: Record<BeatAccentTier, number> = {
      strong: 1080,
      secondary: 860,
      normal: 690,
      sub: 530,
    };
    const freq = baseFreq[tier];

    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const gain = ctx.createGain();
    const overtoneGain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 1.12, time);
    osc.frequency.exponentialRampToValueAtTime(freq, time + 0.012);

    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2.45, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peak * 0.85, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.042);

    overtoneGain.gain.setValueAtTime(0.0001, time);
    overtoneGain.gain.linearRampToValueAtTime(peak * 0.28, time + 0.0015);
    overtoneGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.02);

    osc.connect(gain);
    overtone.connect(overtoneGain);
    overtoneGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(time);
    overtone.start(time);
    osc.stop(time + 0.048);
    overtone.stop(time + 0.025);
    return;
  }

  if (sound === 'click') {
    const baseFreq: Record<BeatAccentTier, number> = {
      strong: 1750,
      secondary: 1320,
      normal: 1020,
      sub: 780,
    };
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(baseFreq[tier], time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peak * 0.55, time + 0.001);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.018);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(time);
    osc.stop(time + 0.022);
    return;
  }

  // 'soft': warm mellow sine pulse
  const baseFreq: Record<BeatAccentTier, number> = {
    strong: 660,
    secondary: 520,
    normal: 440,
    sub: 350,
  };
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(baseFreq[tier], time);

  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(peak * 0.75, time + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(time);
  osc.stop(time + 0.056);
}

/**
 * App-level offline Web Audio Metronome singleton:
 * - Zero bundled `.wav` samples
 * - 25ms interval / 100ms lookahead scheduler with -0.15s catch-up burst clamp
 * - Registers on AudioCoordinator 'click' channel (never paused by 'media' or Esc)
 * - Reconciles iOS AudioContext `interrupted`/`suspended` truthfully
 * - Imperative `subscribeBeat` keeps visual header pulse at ZERO React re-renders
 */
class MetronomeEngine {
  private ctx: AudioContext | null = null;
  private contextConfirmedRunning = false;
  private schedulerTimer: number | null = null;
  private idleSuspendTimer: number | null = null;
  private startGeneration = 0;
  private beatTimers = new Set<number>();

  private running = false;
  private interrupted = false;
  private bpm = DEFAULT_METRONOME_BPM;
  private meter: ParsedTimeSignature = DEFAULT_TIME_SIGNATURE;
  private prefs: MetronomePrefs = readMetronomePrefs();

  private currentStep = 0;
  private nextStepTime = 0;

  private readonly stateListeners = new Set<StateListener>();
  private readonly beatListeners = new Set<BeatListener>();
  private snapshot: MetronomeSnapshot;

  constructor() {
    this.snapshot = this.buildSnapshot();
    audioCoordinator.register(
      METRONOME_PLAYER_ID,
      () => {
        this.stop();
      },
      'click',
      () => {
        if (this.running) {
          this.stop();
        } else {
          void this.start(this.bpm, this.meter.label);
        }
      },
    );
  }

  private buildSnapshot(): MetronomeSnapshot {
    return {
      isPlaying: this.running,
      bpm: this.bpm,
      timeSignature: this.meter.label,
      meter: this.meter,
      prefs: this.prefs,
      interrupted: this.interrupted,
    };
  }

  private emitState(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  private clearBeatTimers(): void {
    for (const id of this.beatTimers) {
      window.clearTimeout(id);
    }
    this.beatTimers.clear();
  }

  private clearIdleSuspendTimer(): void {
    if (this.idleSuspendTimer !== null) {
      window.clearTimeout(this.idleSuspendTimer);
      this.idleSuspendTimer = null;
    }
  }

  private scheduleIdleSuspend(): void {
    this.clearIdleSuspendTimer();
    if (typeof window === 'undefined' || !this.ctx) return;
    const ctx = this.ctx;
    if (ctx.state !== 'running' || typeof ctx.suspend !== 'function') return;

    this.idleSuspendTimer = window.setTimeout(() => {
      this.idleSuspendTimer = null;
      if (this.running || this.ctx !== ctx) return;
      if (ctx.state === 'running') {
        this.contextConfirmedRunning = false;
        void ctx.suspend().catch(() => {
          // Ignore transient suspend errors
        });
      }
    }, IDLE_SUSPEND_DELAY_MS);
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.ctx && this.ctx.state !== 'closed') {
      return this.ctx;
    }
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;

    configureIosPlaybackAudioSession();
    const ctx = new Ctor();
    ctx.onstatechange = () => {
      const state = ctx.state as AudioContextState | 'interrupted';
      if (state === 'running') {
        this.contextConfirmedRunning = true;
        return;
      }
      if (
        this.running &&
        this.contextConfirmedRunning &&
        (state === 'suspended' || state === 'interrupted' || state === 'closed')
      ) {
        this.stop(true);
      }
    };
    this.ctx = ctx;
    this.contextConfirmedRunning = ctx.state === 'running';
    return ctx;
  }

  private scheduleBeatVisual(
    audioTime: number,
    nowTime: number,
    beatIndex: number,
    beatsPerBar: number,
    tier: BeatAccentTier,
  ): void {
    if (this.beatListeners.size === 0 || typeof window === 'undefined') return;
    const delayMs = Math.max(0, Math.round((audioTime - nowTime) * 1000));
    const timerId = window.setTimeout(() => {
      this.beatTimers.delete(timerId);
      if (!this.running) return;
      const evt: MetronomeBeatEvent = { beatIndex, beatsPerBar, tier };
      for (const listener of this.beatListeners) {
        listener(evt);
      }
    }, delayMs);
    this.beatTimers.add(timerId);
  }

  private runSchedulerTick = (): void => {
    if (!this.running || !this.ctx) return;
    const ctx = this.ctx;
    const state = ctx.state as AudioContextState | 'interrupted';
    if (this.contextConfirmedRunning && (state === 'suspended' || state === 'interrupted')) {
      this.stop(true);
      return;
    }

    const now = ctx.currentTime;
    // Catch-up burst clamp (-0.15s): background tab resume never machine-guns clicks
    if (this.nextStepTime < now - CATCHUP_CLAMP_SEC) {
      this.nextStepTime = now + 0.02;
    }

    const sub = this.prefs.subdivision;
    const totalSteps = Math.max(1, this.meter.numerator * sub);

    while (this.nextStepTime < now + LOOKAHEAD_SEC) {
      const stepIdx = this.currentStep % totalSteps;
      const tier = getStepAccentTier(this.meter, stepIdx, sub, this.prefs.accentDownbeat);

      scheduleSynthesizedVoice(
        ctx,
        this.nextStepTime,
        this.prefs.sound,
        tier,
        this.prefs.volume,
      );

      if (stepIdx % sub === 0) {
        const beatIndex = Math.floor(stepIdx / sub);
        this.scheduleBeatVisual(
          this.nextStepTime,
          now,
          beatIndex,
          this.meter.numerator,
          tier,
        );
      }

      const stepDur = getStepDurationSeconds(this.bpm, sub);
      this.nextStepTime += stepDur;
      this.currentStep = (stepIdx + 1) % totalSteps;
    }
  };

  subscribe = (listener: StateListener): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  getSnapshot = (): MetronomeSnapshot => this.snapshot;

  subscribeBeat = (listener: BeatListener): (() => void) => {
    this.beatListeners.add(listener);
    return () => {
      this.beatListeners.delete(listener);
    };
  };

  async start(bpm: number, timeSignature?: string): Promise<boolean> {
    const gen = ++this.startGeneration;
    this.clearIdleSuspendTimer();

    this.bpm = clampBpm(bpm, this.bpm);
    this.meter = parseTimeSignature(timeSignature ?? this.meter.label);
    this.interrupted = false;

    configureIosPlaybackAudioSession();
    const ctx = this.ensureAudioContext();
    if (!ctx) {
      this.stop(false);
      return false;
    }

    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        if (gen !== this.startGeneration) return false;
        this.stop(true);
        return false;
      }
    }

    if (gen !== this.startGeneration) {
      return false;
    }

    const stateAfterResume = ctx.state as AudioContextState | 'interrupted';
    if (stateAfterResume !== 'running') {
      // Reconcile truthfully: never pretend to tick when AudioContext is suspended/interrupted
      this.stop(true);
      return false;
    }

    this.contextConfirmedRunning = true;

    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.clearBeatTimers();

    this.running = true;
    this.currentStep = 0;
    this.nextStepTime = ctx.currentTime + 0.02;

    audioCoordinator.notifyPlay(METRONOME_PLAYER_ID);
    this.emitState();

    this.runSchedulerTick();
    this.schedulerTimer = window.setInterval(this.runSchedulerTick, SCHEDULER_INTERVAL_MS);
    return true;
  }

  stop(interrupted = false): void {
    this.startGeneration += 1;
    const wasRunning = this.running;
    const prevInterrupted = this.interrupted;

    this.running = false;
    this.interrupted = interrupted;

    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.clearBeatTimers();

    if (wasRunning) {
      audioCoordinator.notifyPause(METRONOME_PLAYER_ID);
    }
    if (wasRunning || prevInterrupted !== interrupted) {
      this.emitState();
    }

    this.scheduleIdleSuspend();
  }

  /**
   * Live-updates tempo immediately (e.g. Tap Tempo tap 2+ or Quick-Tune) without restarting AudioContext.
   */
  setLiveBpm(bpm: number): void {
    const clamped = clampBpm(bpm, this.bpm);
    if (clamped === this.bpm) return;
    this.bpm = clamped;
    this.emitState();
  }

  /**
   * Live-updates time signature immediately (e.g. ephemeral Stage Mode meter change)
   * without stopping an active click or requiring a persisted song BPM.
   */
  setLiveMeter(timeSignature?: string): void {
    const nextMeter = parseTimeSignature(timeSignature);
    if (nextMeter.label === this.meter.label) return;
    this.meter = nextMeter;
    const totalSteps = Math.max(1, nextMeter.numerator * this.prefs.subdivision);
    this.currentStep = this.currentStep % totalSteps;
    this.emitState();
  }

  /**
   * Synchronizes with the active song's BPM & Time Signature (including song-to-song switches):
   * - If running and next song has a BPM: smoothly adopts next BPM & meter on the next beat.
   * - If running and next song has NO BPM: stops cleanly.
   */
  syncSongTempo(bpm: number | undefined, timeSignature?: string): void {
    const nextMeter = parseTimeSignature(timeSignature);
    if (bpm === undefined || !Number.isFinite(bpm)) {
      this.startGeneration += 1;
      this.meter = nextMeter;
      if (this.running) {
        this.stop(false);
      } else {
        this.emitState();
      }
      return;
    }

    const nextBpm = clampBpm(bpm, this.bpm);
    const meterChanged = nextMeter.label !== this.meter.label;
    const bpmChanged = nextBpm !== this.bpm;
    this.bpm = nextBpm;
    this.meter = nextMeter;

    if (meterChanged) {
      const totalSteps = Math.max(1, nextMeter.numerator * this.prefs.subdivision);
      this.currentStep = this.currentStep % totalSteps;
    }

    if (bpmChanged || meterChanged) {
      this.emitState();
    }
  }

  updatePrefs(patch: Partial<MetronomePrefs>): void {
    const next = writeMetronomePrefs(
      sanitizeMetronomePrefs({
        ...this.prefs,
        ...patch,
      }),
    );
    const prevSub = this.prefs.subdivision;
    this.prefs = next;
    if (next.subdivision !== prevSub) {
      const beatIndex = Math.floor(this.currentStep / prevSub);
      const totalSteps = Math.max(1, this.meter.numerator * next.subdivision);
      this.currentStep = (beatIndex * next.subdivision) % totalSteps;
    }
    this.emitState();
  }
}

export const metronomeEngine = new MetronomeEngine();
