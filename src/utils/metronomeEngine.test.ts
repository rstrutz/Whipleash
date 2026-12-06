import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audioCoordinator } from './audioCoordinator';
import { METRONOME_PLAYER_ID, metronomeEngine } from './metronomeEngine';

interface MockAudioContextInstance {
  state: AudioContextState;
  currentTime: number;
  destination: Record<string, never>;
  onstatechange: (() => void) | null;
  resume: ReturnType<typeof vi.fn<() => Promise<void>>>;
  suspend: ReturnType<typeof vi.fn<() => Promise<void>>>;
  createOscillator: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
}

function createDeferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockAudioContext(
  onResume?: (ctx: MockAudioContextInstance) => Promise<void>,
): MockAudioContextInstance {
  const ctx: MockAudioContextInstance = {
    state: 'suspended',
    currentTime: 10,
    destination: {},
    onstatechange: null,
    resume: vi.fn(async () => {
      if (onResume) {
        await onResume(ctx);
      } else {
        ctx.state = 'running';
        ctx.onstatechange?.();
      }
    }),
    suspend: vi.fn(async () => {
      ctx.state = 'suspended';
      ctx.onstatechange?.();
    }),
    createOscillator: vi.fn(() => ({
      type: 'sine',
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
    createGain: vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    })),
  };
  return ctx;
}

describe('Phase 6 M1: metronomeEngine async start/stop race & idle suspend', () => {
  let activeMockCtx: MockAudioContextInstance | null = null;
  let originalAudioContext: typeof AudioContext | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    originalAudioContext = window.AudioContext;
    activeMockCtx = null;
  });

  afterEach(() => {
    metronomeEngine.stop(false);
    if (activeMockCtx) {
      // Force metronomeEngine.ensureAudioContext() to allocate a fresh mock on the next test
      activeMockCtx.state = 'closed';
      activeMockCtx = null;
    }
    if (originalAudioContext) {
      window.AudioContext = originalAudioContext;
    } else {
      delete (window as { AudioContext?: typeof AudioContext }).AudioContext;
    }
    vi.useRealTimers();
  });

  it('never starts clicking when stop() is called during a slow AudioContext.resume()', async () => {
    const resumeGate = createDeferred();
    activeMockCtx = createMockAudioContext(async (ctx) => {
      await resumeGate.promise;
      ctx.state = 'running';
      ctx.onstatechange?.();
    });

    const MockCtor = vi.fn(function () {
      return activeMockCtx;
    });
    window.AudioContext = MockCtor as unknown as typeof AudioContext;

    const startPromise = metronomeEngine.start(124, '4/4');
    expect(metronomeEngine.getSnapshot().isPlaying).toBe(false);

    // User leaves /songs/* or double-taps M before iOS finishes resuming AudioContext
    metronomeEngine.stop(false);

    // Slow resume finally completes
    resumeGate.resolve();
    const started = await startPromise;

    expect(started).toBe(false);
    expect(metronomeEngine.getSnapshot().isPlaying).toBe(false);
    expect(audioCoordinator.getActiveId('click')).toBeNull();
    expect(activeMockCtx.createOscillator).not.toHaveBeenCalled();

    // Advancing scheduler intervals must still schedule zero audio
    vi.advanceTimersByTime(500);
    expect(activeMockCtx.createOscillator).not.toHaveBeenCalled();
  });

  it('aborts an in-flight start() if syncSongTempo(undefined) navigates to an unset-BPM song', async () => {
    const resumeGate = createDeferred();
    activeMockCtx = createMockAudioContext(async (ctx) => {
      await resumeGate.promise;
      ctx.state = 'running';
      ctx.onstatechange?.();
    });

    window.AudioContext = vi.fn(function () {
      return activeMockCtx;
    }) as unknown as typeof AudioContext;

    const startPromise = metronomeEngine.start(128, '4/4');
    metronomeEngine.syncSongTempo(undefined, '3/4');

    resumeGate.resolve();
    const started = await startPromise;

    expect(started).toBe(false);
    expect(metronomeEngine.getSnapshot().isPlaying).toBe(false);
    expect(metronomeEngine.getSnapshot().timeSignature).toBe('3/4');
    expect(activeMockCtx.createOscillator).not.toHaveBeenCalled();
  });

  it('drops stale rejected resume() promises without flagging interrupted on a newer stopped/running session', async () => {
    const firstGate = createDeferred();
    let callCount = 0;
    activeMockCtx = createMockAudioContext(async (ctx) => {
      callCount += 1;
      if (callCount === 1) {
        await firstGate.promise;
        throw new Error('Stale resume failed');
      }
      ctx.state = 'running';
      ctx.onstatechange?.();
    });

    window.AudioContext = vi.fn(function () {
      return activeMockCtx;
    }) as unknown as typeof AudioContext;

    const p1 = metronomeEngine.start(110, '4/4');
    const p2 = metronomeEngine.start(132, '6/8');

    expect(await p2).toBe(true);
    expect(metronomeEngine.getSnapshot().isPlaying).toBe(true);
    expect(metronomeEngine.getSnapshot().bpm).toBe(132);
    expect(audioCoordinator.getActiveId('click')).toBe(METRONOME_PLAYER_ID);

    // First stale resume rejects after second start already succeeded
    firstGate.resolve();
    expect(await p1).toBe(false);

    expect(metronomeEngine.getSnapshot().isPlaying).toBe(true);
    expect(metronomeEngine.getSnapshot().interrupted).toBe(false);
  });

  it('idle-suspends AudioContext ~5s after stop() and cancels suspension if restarted early', async () => {
    activeMockCtx = createMockAudioContext();
    window.AudioContext = vi.fn(function () {
      return activeMockCtx;
    }) as unknown as typeof AudioContext;

    expect(await metronomeEngine.start(120, '4/4')).toBe(true);
    metronomeEngine.stop(false);

    // Before 5s elapses, restarting must cancel the pending idle-suspend
    vi.advanceTimersByTime(3000);
    expect(activeMockCtx.suspend).not.toHaveBeenCalled();

    expect(await metronomeEngine.start(120, '4/4')).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(activeMockCtx.suspend).not.toHaveBeenCalled();

    // Stop again and wait full 5s -> AudioContext suspends cleanly without marking interrupted
    metronomeEngine.stop(false);
    vi.advanceTimersByTime(5000);
    expect(activeMockCtx.suspend).toHaveBeenCalledTimes(1);
    expect(metronomeEngine.getSnapshot().isPlaying).toBe(false);
    expect(metronomeEngine.getSnapshot().interrupted).toBe(false);
  });
});
