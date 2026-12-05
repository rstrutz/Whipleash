import { MAX_METRONOME_BPM, MIN_METRONOME_BPM } from './metronomeMeter';

export const TAP_TEMPO_WINDOW_SIZE = 6;
export const TAP_TEMPO_RESET_MS = 2000;
export const TAP_TEMPO_BOUNCE_GUARD_MS = 120;

export interface TapTempoState {
  taps: readonly number[];
  lastBpm: number | null;
}

export interface TapTempoResult {
  state: TapTempoState;
  bpm: number | null;
  tapCount: number;
  ignored: boolean;
  reset: boolean;
}

export function createTapTempoState(): TapTempoState {
  return { taps: [], lastBpm: null };
}

/**
 * Pure Tap Tempo step function:
 * - Rolling window of up to 6 taps (5 inter-tap intervals)
 * - Resets window if inactivity gap exceeds 2,000 ms
 * - Ignores bounces faster than 120 ms
 * - Clamps computed BPM strictly to 30–300 integer
 */
export function recordTap(state: TapTempoState, nowMs: number): TapTempoResult {
  if (!Number.isFinite(nowMs)) {
    return {
      state,
      bpm: state.lastBpm,
      tapCount: state.taps.length,
      ignored: true,
      reset: false,
    };
  }

  let baseTaps = state.taps;
  let reset = false;

  if (baseTaps.length > 0) {
    const lastTap = baseTaps[baseTaps.length - 1];
    const delta = nowMs - lastTap;

    if (delta < 0 || delta < TAP_TEMPO_BOUNCE_GUARD_MS) {
      return {
        state,
        bpm: state.lastBpm,
        tapCount: baseTaps.length,
        ignored: true,
        reset: false,
      };
    }

    if (delta > TAP_TEMPO_RESET_MS) {
      baseTaps = [];
      reset = true;
    }
  }

  const nextTaps = [...baseTaps, nowMs].slice(-TAP_TEMPO_WINDOW_SIZE);

  if (nextTaps.length < 2) {
    const nextState: TapTempoState = { taps: nextTaps, lastBpm: null };
    return {
      state: nextState,
      bpm: null,
      tapCount: nextTaps.length,
      ignored: false,
      reset,
    };
  }

  const totalSpanMs = nextTaps[nextTaps.length - 1] - nextTaps[0];
  const intervalCount = nextTaps.length - 1;
  const avgIntervalMs = totalSpanMs / intervalCount;
  const rawBpm = avgIntervalMs > 0 ? Math.round(60_000 / avgIntervalMs) : MAX_METRONOME_BPM;
  const clampedBpm = Math.min(MAX_METRONOME_BPM, Math.max(MIN_METRONOME_BPM, rawBpm));

  const nextState: TapTempoState = { taps: nextTaps, lastBpm: clampedBpm };
  return {
    state: nextState,
    bpm: clampedBpm,
    tapCount: nextTaps.length,
    ignored: false,
    reset,
  };
}

export class TapTempoTracker {
  private state: TapTempoState = createTapTempoState();

  tap(nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()): TapTempoResult {
    const res = recordTap(this.state, nowMs);
    this.state = res.state;
    return res;
  }

  reset(): void {
    this.state = createTapTempoState();
  }

  getState(): TapTempoState {
    return this.state;
  }
}
