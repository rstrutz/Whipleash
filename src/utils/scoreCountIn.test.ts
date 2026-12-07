import { describe, expect, it } from 'vitest';
import {
  canApplyPlaybackSpeedNow,
  createInitialScoreCountInState,
  onPlayRequested,
  onPlayerPositionChanged,
  onPlayerStateChanged,
  shouldFreezeBeatCursor,
} from './scoreCountIn';

describe('scoreCountIn state machine', () => {
  it('freezes beat cursor throughout Count-In and releases on the second Playing event', () => {
    let state = createInitialScoreCountInState();
    expect(shouldFreezeBeatCursor(state)).toBe(false);
    expect(canApplyPlaybackSpeedNow(state)).toBe(true);

    // User clicks Play with Count-In ON
    state = onPlayRequested(state, true);
    expect(state.phase).toBe('pending-count-in');
    expect(shouldFreezeBeatCursor(state)).toBe(true);
    expect(canApplyPlaybackSpeedNow(state)).toBe(false);

    // Racing seek positionChanged right before/during count-in start keeps cursor frozen
    state = onPlayerPositionChanged(state, true);
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    // Worker AlphaSynth.play() emits Playing #1 (count-in begins)
    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('counting-in');
    expect(shouldFreezeBeatCursor(state)).toBe(true);
    expect(canApplyPlaybackSpeedNow(state)).toBe(false);

    // Worker checkForFinish() emits seek to startTick, then Playing #2 (real playback begins)
    state = onPlayerPositionChanged(state, true);
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('playing');
    expect(state.workerHasUnfinishedCountIn).toBe(false);
    expect(shouldFreezeBeatCursor(state)).toBe(false);
    expect(canApplyPlaybackSpeedNow(state)).toBe(true);
  });

  it('never freezes beat cursor when Count-In is OFF', () => {
    let state = createInitialScoreCountInState();
    state = onPlayRequested(state, false);
    expect(state.phase).toBe('playing');
    expect(shouldFreezeBeatCursor(state)).toBe(false);

    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('playing');
    expect(shouldFreezeBeatCursor(state)).toBe(false);
  });

  it('handles pausing mid-count-in and resuming with Count-In ON', () => {
    let state = createInitialScoreCountInState();
    state = onPlayRequested(state, true);
    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('counting-in');

    // Pause mid-count-in
    state = onPlayerStateChanged(state, false, false);
    expect(state.phase).toBe('idle');
    expect(state.workerHasUnfinishedCountIn).toBe(true);
    expect(shouldFreezeBeatCursor(state)).toBe(false);
    expect(canApplyPlaybackSpeedNow(state)).toBe(false);

    // Resume with Count-In ON: starts a fresh count-in cleanly
    state = onPlayRequested(state, true);
    expect(state.phase).toBe('pending-count-in');
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('counting-in');
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('playing');
    expect(state.workerHasUnfinishedCountIn).toBe(false);
    expect(shouldFreezeBeatCursor(state)).toBe(false);
    expect(canApplyPlaybackSpeedNow(state)).toBe(true);
  });

  it('keeps cursor pinned through leftover worker count-in if user pauses mid-count-in and toggles Count-In OFF', () => {
    let state = createInitialScoreCountInState();
    state = onPlayRequested(state, true);
    state = onPlayerStateChanged(state, true, false);
    state = onPlayerStateChanged(state, false, false);
    expect(state.workerHasUnfinishedCountIn).toBe(true);

    // User toggles Count-In OFF and presses Play
    state = onPlayRequested(state, false);
    expect(state.phase).toBe('pending-count-in');
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    // Worker Playing #1 resumes remaining _countInState
    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('counting-in');
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    // Worker Playing #2 exits _countInState into main playback
    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('playing');
    expect(state.workerHasUnfinishedCountIn).toBe(false);
    expect(shouldFreezeBeatCursor(state)).toBe(false);
  });

  it('keeps cursor unlocked during A-B loop wraps after count-in completes', () => {
    let state = createInitialScoreCountInState();
    state = onPlayRequested(state, true);
    state = onPlayerStateChanged(state, true, false);
    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('playing');

    // Loop wrap fires a seek positionChanged back to Set A without pausing
    state = onPlayerPositionChanged(state, true);
    expect(state.phase).toBe('playing');
    expect(shouldFreezeBeatCursor(state)).toBe(false);
  });

  it('releases cursor immediately on any non-seek playback position update as a safety net', () => {
    let state = createInitialScoreCountInState();
    state = onPlayRequested(state, true);
    state = onPlayerStateChanged(state, true, false);
    expect(shouldFreezeBeatCursor(state)).toBe(true);

    // Non-seek positionChanged proves main playback is running
    state = onPlayerPositionChanged(state, false);
    expect(state.phase).toBe('playing');
    expect(state.workerHasUnfinishedCountIn).toBe(false);
    expect(shouldFreezeBeatCursor(state)).toBe(false);
  });

  it('resets workerHasUnfinishedCountIn cleanly when pausing after normal playback', () => {
    let state = createInitialScoreCountInState();
    state = onPlayRequested(state, true);
    state = onPlayerStateChanged(state, true, false);
    state = onPlayerStateChanged(state, true, false);
    expect(state.phase).toBe('playing');

    state = onPlayerStateChanged(state, false, false);
    expect(state.phase).toBe('idle');
    expect(state.workerHasUnfinishedCountIn).toBe(false);
    expect(canApplyPlaybackSpeedNow(state)).toBe(true);

    // Next play with Count-In OFF starts playing immediately
    state = onPlayRequested(state, false);
    expect(state.phase).toBe('playing');
    expect(shouldFreezeBeatCursor(state)).toBe(false);
  });
});
