import { describe, expect, it, vi } from 'vitest';
import { ScoreLockstepBridge, type ScoreLockstepMasterCommands } from './scoreLockstep';

function createMockMasterCommands(): ScoreLockstepMasterCommands {
  return {
    togglePlayPause: vi.fn(),
    seekTick: vi.fn(),
    setSpeed: vi.fn(),
    toggleCountIn: vi.fn(),
    setLoopA: vi.fn(),
    setLoopB: vi.fn(),
    toggleLoop: vi.fn(),
    clearLoop: vi.fn(),
    setMasterVolume: vi.fn(),
    toggleMasterMute: vi.fn(),
    setTrackVolume: vi.fn(),
    toggleTrackMute: vi.fn(),
    toggleTrackSolo: vi.fn(),
    resetTrackMix: vi.fn(),
  };
}

describe('ScoreLockstepBridge single-synth linked playhead (Phase 2.3-2b)', () => {
  it('propagates master play/speed/loop/countInFrozen/position updates to visual-only follower', () => {
    const bridge = new ScoreLockstepBridge();
    const stateSpy = vi.fn();
    const posSpy = vi.fn();
    const offState = bridge.subscribeState(stateSpy);
    const offPos = bridge.subscribePosition(posSpy);

    bridge.publishState({
      isPlaying: true,
      countIn: true,
      countInFrozen: true,
      speed: 0.75,
      loopStartBar: 4,
      loopEndBar: 8,
      loopEnabled: true,
      playbackRange: { startTick: 11520, endTick: 26880 },
    });

    expect(stateSpy).toHaveBeenCalledTimes(1);
    expect(bridge.getSnapshot()).toMatchObject({
      isPlaying: true,
      countIn: true,
      countInFrozen: true,
      speed: 0.75,
      loopStartBar: 4,
      loopEndBar: 8,
      loopEnabled: true,
      playbackRange: { startTick: 11520, endTick: 26880 },
    });

    bridge.publishState({ countInFrozen: false });
    bridge.publishPosition({
      currentTimeMs: 4250,
      currentTick: 12480,
      isSeek: false,
      currentBar: 5,
    });

    expect(posSpy).toHaveBeenCalledWith({
      currentTimeMs: 4250,
      currentTick: 12480,
      isSeek: false,
      currentBar: 5,
    });
    expect(bridge.getSnapshot().currentBar).toBe(5);
    expect(bridge.getSnapshot().currentTick).toBe(12480);
    expect(bridge.getSnapshot().currentTimeMs).toBe(4250);
    expect(bridge.getSnapshot().countInFrozen).toBe(false);

    offState();
    offPos();
  });

  it('delegates follower Play/Pause, bar-click seek, Speed, Loop, Count-In, and Mix to Pane A master', () => {
    const bridge = new ScoreLockstepBridge();
    const cmds = createMockMasterCommands();
    const unreg = bridge.registerMasterCommands(cmds);

    bridge.requestPlayPause();
    bridge.requestSeekTick(7680, 3);
    bridge.requestSpeed(0.85);
    bridge.requestToggleCountIn();
    bridge.requestSetLoopA();
    bridge.requestSetLoopB();
    bridge.requestToggleLoop();
    bridge.requestClearLoop();
    bridge.requestMasterVolume(0.6);
    bridge.requestToggleMasterMute();
    bridge.requestTrackVolume(1, 1.4);
    bridge.requestToggleTrackMute(2);
    bridge.requestToggleTrackSolo(0);
    bridge.requestResetTrackMix();

    expect(cmds.togglePlayPause).toHaveBeenCalledTimes(1);
    expect(cmds.seekTick).toHaveBeenCalledWith(7680, 3);
    expect(cmds.setSpeed).toHaveBeenCalledWith(0.85);
    expect(cmds.toggleCountIn).toHaveBeenCalledTimes(1);
    expect(cmds.setLoopA).toHaveBeenCalledTimes(1);
    expect(cmds.setLoopB).toHaveBeenCalledTimes(1);
    expect(cmds.toggleLoop).toHaveBeenCalledTimes(1);
    expect(cmds.clearLoop).toHaveBeenCalledTimes(1);
    expect(cmds.setMasterVolume).toHaveBeenCalledWith(0.6);
    expect(cmds.toggleMasterMute).toHaveBeenCalledTimes(1);
    expect(cmds.setTrackVolume).toHaveBeenCalledWith(1, 1.4);
    expect(cmds.toggleTrackMute).toHaveBeenCalledWith(2);
    expect(cmds.toggleTrackSolo).toHaveBeenCalledWith(0);
    expect(cmds.resetTrackMix).toHaveBeenCalledTimes(1);

    // Negative ticks clamp to 0 safely
    bridge.requestSeekTick(-500, 1);
    expect(cmds.seekTick).toHaveBeenLastCalledWith(0, 1);

    unreg();
    // After master unregisters, requests become safe no-ops
    bridge.requestPlayPause();
    expect(cmds.togglePlayPause).toHaveBeenCalledTimes(1);
  });

  it('preserves full snapshot for late-mounting Pane B catch-up mid-playback', () => {
    const bridge = new ScoreLockstepBridge();
    bridge.publishState({ isPlaying: true, speed: 1.1, totalBars: 32 });
    bridge.publishPosition({
      currentTimeMs: 18500,
      currentTick: 46080,
      isSeek: false,
      currentBar: 13,
    });

    const lateFollowerSnap = bridge.getSnapshot();
    expect(lateFollowerSnap.isPlaying).toBe(true);
    expect(lateFollowerSnap.speed).toBe(1.1);
    expect(lateFollowerSnap.currentBar).toBe(13);
    expect(lateFollowerSnap.currentTick).toBe(46080);
    expect(lateFollowerSnap.currentTimeMs).toBe(18500);
  });
});
