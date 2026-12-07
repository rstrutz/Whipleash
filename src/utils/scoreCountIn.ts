export type ScorePlaybackPhase = 'idle' | 'pending-count-in' | 'counting-in' | 'playing';

export interface ScoreCountInState {
  readonly phase: ScorePlaybackPhase;
  /**
   * True when the alphaTab synth worker entered `_countInState` and has not yet
   * finished it. In `@coderline/alphatab@1.9.0`, `AlphaSynth.pause()` and
   * `AlphaSynth.stop()` do not call `sequencer.resetCountIn()`, so resuming still
   * plays through the worker's `_countInState` and emits the 2-event Playing
   * handshake before main score playback begins.
   */
  readonly workerHasUnfinishedCountIn: boolean;
}

export function createInitialScoreCountInState(): ScoreCountInState {
  return {
    phase: 'idle',
    workerHasUnfinishedCountIn: false,
  };
}

export function onPlayRequested(
  state: ScoreCountInState,
  countInEnabled: boolean,
): ScoreCountInState {
  if (countInEnabled || state.workerHasUnfinishedCountIn) {
    return {
      phase: 'pending-count-in',
      workerHasUnfinishedCountIn: true,
    };
  }
  return {
    phase: 'playing',
    workerHasUnfinishedCountIn: false,
  };
}

export function onPlayerStateChanged(
  state: ScoreCountInState,
  isPlaying: boolean,
  _stopped = false,
): ScoreCountInState {
  if (!isPlaying) {
    const stillInWorkerCountIn =
      state.phase === 'pending-count-in' ||
      state.phase === 'counting-in' ||
      state.workerHasUnfinishedCountIn;
    return {
      phase: 'idle',
      workerHasUnfinishedCountIn: stillInWorkerCountIn,
    };
  }

  if (state.phase === 'pending-count-in') {
    // First Playing event from AlphaSynth.play() right before startCountIn()
    return {
      phase: 'counting-in',
      workerHasUnfinishedCountIn: true,
    };
  }

  if (state.phase === 'counting-in') {
    // Second Playing event from AlphaSynth.checkForFinish() right after resetCountIn()
    return {
      phase: 'playing',
      workerHasUnfinishedCountIn: false,
    };
  }

  return {
    phase: 'playing',
    workerHasUnfinishedCountIn: false,
  };
}

/**
 * Safety net: non-seek `playerPositionChanged` events only fire when
 * `sequencer.isPlayingMain === true`. Promoting on `!isSeek` guarantees the
 * beat cursor can never remain stuck frozen.
 */
export function onPlayerPositionChanged(
  state: ScoreCountInState,
  isSeek: boolean,
): ScoreCountInState {
  if (!isSeek && (state.phase === 'pending-count-in' || state.phase === 'counting-in')) {
    return {
      phase: 'playing',
      workerHasUnfinishedCountIn: false,
    };
  }
  return state;
}

export function shouldFreezeBeatCursor(state: ScoreCountInState): boolean {
  return state.phase === 'pending-count-in' || state.phase === 'counting-in';
}

/**
 * In `@coderline/alphatab@1.9.0`, `AlphaSynth.updatePlaybackSpeed()` seeks
 * `_mainState` using the active `_timePosition`. Calling it while the worker
 * sequencer is on `_countInState` corrupts the main song start position.
 */
export function canApplyPlaybackSpeedNow(state: ScoreCountInState): boolean {
  return !shouldFreezeBeatCursor(state) && !state.workerHasUnfinishedCountIn;
}
