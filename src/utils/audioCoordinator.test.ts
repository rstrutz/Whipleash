import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  audioCoordinator,
  ensurePlaybackAudioSession,
  resolveSpacePlaybackAction,
  unlockWebAudioContextSync,
  type SpaceResolverBlock,
} from './audioCoordinator';

describe('Phase 6 Module #8: 2-channel AudioCoordinator & 5-step Space resolver', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    audioCoordinator.stopAll();
  });

  it('enforces mutual exclusion within media channel without pausing click channel', () => {
    const pauseAudio = vi.fn();
    const pauseScore = vi.fn();
    const pauseClick = vi.fn();

    cleanups.push(audioCoordinator.register('audio-1', pauseAudio, 'media'));
    cleanups.push(audioCoordinator.register('score-1', pauseScore, 'media'));
    cleanups.push(audioCoordinator.register('metronome', pauseClick, 'click'));

    audioCoordinator.notifyPlay('metronome');
    audioCoordinator.notifyPlay('audio-1');
    expect(pauseClick).not.toHaveBeenCalled();
    expect(pauseScore).toHaveBeenCalledTimes(1);
    expect(audioCoordinator.getActiveId('media')).toBe('audio-1');
    expect(audioCoordinator.getActiveId('click')).toBe('metronome');

    audioCoordinator.notifyPlay('score-1');
    expect(pauseAudio).toHaveBeenCalledTimes(1);
    expect(pauseClick).not.toHaveBeenCalled();
    expect(audioCoordinator.getActiveId('media')).toBe('score-1');
    expect(audioCoordinator.getActiveId('click')).toBe('metronome');
  });

  it('pauses only media on pauseChannel("media") / pauseMedia() and pauses both on stopAll()', () => {
    const pauseAudio = vi.fn();
    const pauseClick = vi.fn();

    cleanups.push(audioCoordinator.register('audio-1', pauseAudio, 'media'));
    cleanups.push(audioCoordinator.register('metronome', pauseClick, 'click'));

    audioCoordinator.notifyPlay('audio-1');
    audioCoordinator.notifyPlay('metronome');

    audioCoordinator.pauseMedia();
    expect(pauseAudio).toHaveBeenCalledTimes(1);
    expect(pauseClick).not.toHaveBeenCalled();
    expect(audioCoordinator.getActiveId('media')).toBeNull();
    expect(audioCoordinator.getActiveId('click')).toBe('metronome');

    audioCoordinator.stopAll();
    expect(pauseAudio).toHaveBeenCalledTimes(2);
    expect(pauseClick).toHaveBeenCalledTimes(1);
    expect(audioCoordinator.getActiveId('click')).toBeNull();
  });

  it('toggles registered players by raw block.id and active channel without cross-channel interference', async () => {
    const pauseScore = vi.fn();
    const toggleScore = vi.fn(async () => {
      audioCoordinator.notifyPlay('block-score-42');
    });
    const pauseAudio = vi.fn();
    const toggleAudio = vi.fn();
    const pauseClick = vi.fn();
    const toggleClick = vi.fn();

    cleanups.push(
      audioCoordinator.register('block-score-42', pauseScore, 'media', toggleScore),
    );
    cleanups.push(
      audioCoordinator.register('block-audio-99', pauseAudio, 'media', toggleAudio),
    );
    cleanups.push(audioCoordinator.register('block-no-toggle', vi.fn(), 'media'));
    cleanups.push(
      audioCoordinator.register('metronome', pauseClick, 'click', toggleClick),
    );

    expect(audioCoordinator.toggle('missing-id')).toBe(false);
    expect(audioCoordinator.toggle('block-no-toggle')).toBe(false);
    expect(audioCoordinator.toggleActive('media')).toBe(false);

    expect(audioCoordinator.toggle('block-score-42')).toBe(true);
    await Promise.resolve();
    expect(toggleScore).toHaveBeenCalledTimes(1);
    expect(audioCoordinator.getActiveId('media')).toBe('block-score-42');

    expect(audioCoordinator.toggleActive('media')).toBe(true);
    expect(toggleScore).toHaveBeenCalledTimes(2);
    expect(toggleAudio).not.toHaveBeenCalled();
    expect(toggleClick).not.toHaveBeenCalled();

    audioCoordinator.notifyPlay('metronome');
    expect(audioCoordinator.toggleActive('click')).toBe(true);
    expect(toggleClick).toHaveBeenCalledTimes(1);
  });

  it('notifies subscribers on channel play/pause events and supports direct pause(id)', () => {
    const events: Array<{ type: string; channel: string; id: string }> = [];
    cleanups.push(audioCoordinator.subscribe((evt) => events.push(evt)));

    const pauseAudio = vi.fn();
    cleanups.push(audioCoordinator.register('audio-1', pauseAudio, 'media'));

    audioCoordinator.notifyPlay('audio-1');
    expect(audioCoordinator.pause('audio-1')).toBe(true);
    expect(pauseAudio).toHaveBeenCalledTimes(1);
    expect(audioCoordinator.getActiveId('media')).toBeNull();
    expect(events).toEqual([
      { type: 'play', channel: 'media', id: 'audio-1' },
      { type: 'pause', channel: 'media', id: 'audio-1' },
    ]);
  });

  it('resolves all 5 deterministic steps of Space playback priority accurately', () => {
    const blocks: SpaceResolverBlock[] = [
      { id: 'b-lyrics', type: 'lyrics' },
      { id: 'b-score', type: 'score' },
      { id: 'b-audio', type: 'audio' },
      { id: 'b-pdf', type: 'pdf' },
    ];

    // Step 1: Active playing media source always wins (pauses it even if another block is popped out)
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: 'b-audio',
        popOut: { mode: 'side', primaryId: 'b-score', secondaryId: null },
        lastTargetId: 'b-score',
        blocks,
      }),
    ).toEqual({ action: 'pause', targetId: 'b-audio', step: 1 });

    // Step 2a: Active Pop-Out / Fullscreen primary pane (Pane A)
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: null,
        popOut: { mode: 'fullscreen', primaryId: 'b-audio', secondaryId: null },
        lastTargetId: 'b-score',
        blocks,
      }),
    ).toEqual({ action: 'toggle', targetId: 'b-audio', step: 2 });

    // Step 2b: Dual Split checks Pane A -> Pane B (if Pane A is non-media, falls to Pane B)
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: null,
        popOut: { mode: 'dual', primaryId: 'b-lyrics', secondaryId: 'b-audio' },
        lastTargetId: 'b-score',
        blocks,
      }),
    ).toEqual({ action: 'toggle', targetId: 'b-audio', step: 2 });

    // Step 2c: Dual Split with BOTH Pane A and Pane B playable prefers Pane A
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: null,
        popOut: { mode: 'dual', primaryId: 'b-score', secondaryId: 'b-audio' },
        lastTargetId: 'b-audio',
        blocks,
      }),
    ).toEqual({ action: 'toggle', targetId: 'b-score', step: 2 });

    // Step 3: Last-interacted AudioBlock or ScoreBlock when Pop-Out has no playable media
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: null,
        popOut: { mode: 'side', primaryId: 'b-pdf', secondaryId: null },
        lastTargetId: 'b-audio',
        blocks,
      }),
    ).toEqual({ action: 'toggle', targetId: 'b-audio', step: 3 });

    // Step 4: First AudioBlock or ScoreBlock in stack order when lastTargetId is null or stale
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: null,
        popOut: { mode: 'closed', primaryId: null, secondaryId: null },
        lastTargetId: 'deleted-or-prev-song-id',
        blocks,
      }),
    ).toEqual({ action: 'toggle', targetId: 'b-score', step: 4 });

    // Step 5: Song with zero AudioBlock or ScoreBlock -> noop (never prevents default scroll)
    expect(
      resolveSpacePlaybackAction({
        activeMediaId: null,
        popOut: { mode: 'closed', primaryId: null, secondaryId: null },
        lastTargetId: null,
        blocks: [
          { id: 'b-lyrics', type: 'lyrics' },
          { id: 'b-notes', type: 'notes' },
          { id: 'b-yt', type: 'youtube' },
          { id: 'b-future', type: 'audio', __unknownRaw: true },
        ],
      }),
    ).toEqual({ action: 'noop', targetId: null, step: 5 });
  });
});

describe('iOS Silent-Mode bypass: ensurePlaybackAudioSession & unlockWebAudioContextSync', () => {
  const originalAudioSessionDesc = Object.getOwnPropertyDescriptor(navigator, 'audioSession');

  afterEach(() => {
    if (originalAudioSessionDesc) {
      Object.defineProperty(navigator, 'audioSession', originalAudioSessionDesc);
    } else {
      delete (navigator as Navigator & { audioSession?: unknown }).audioSession;
    }
  });

  it('sets navigator.audioSession.type to "playback" when supported', () => {
    const mockSession = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      writable: true,
      value: mockSession,
    });

    expect(ensurePlaybackAudioSession()).toBe(true);
    expect(mockSession.type).toBe('playback');
  });

  it('safely no-ops when navigator.audioSession is absent or read-only/throwing', () => {
    delete (navigator as Navigator & { audioSession?: unknown }).audioSession;
    expect(ensurePlaybackAudioSession()).toBe(false);

    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      value: {
        get type() {
          return 'ambient';
        },
        set type(_value: string) {
          throw new Error('Read-only audioSession');
        },
      },
    });
    expect(() => ensurePlaybackAudioSession()).not.toThrow();
    expect(ensurePlaybackAudioSession()).toBe(false);
  });

  it('synchronously resumes suspended/interrupted AudioContext and triggers silent unlock buffer', () => {
    const mockSession = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      writable: true,
      value: mockSession,
    });

    const start = vi.fn();
    const connect = vi.fn();
    const resume = vi.fn(async () => {});
    const createBuffer = vi.fn(() => ({ length: 1 }));
    const createBufferSource = vi.fn(() => ({
      buffer: null as unknown,
      connect,
      start,
    }));

    const interruptedCtx = {
      state: 'interrupted',
      sampleRate: 44100,
      destination: {},
      resume,
      createBuffer,
      createBufferSource,
    } as unknown as AudioContext;

    unlockWebAudioContextSync(interruptedCtx);

    expect(mockSession.type).toBe('playback');
    expect(resume).toHaveBeenCalledTimes(1);
    expect(createBuffer).toHaveBeenCalledWith(1, 1, 44100);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(0);
  });

  it('configures playback audio session automatically inside audioCoordinator.notifyPlay()', () => {
    const mockSession = { type: 'ambient' };
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      writable: true,
      value: mockSession,
    });

    const unregister = audioCoordinator.register('score-ios', vi.fn(), 'media');
    try {
      audioCoordinator.notifyPlay('score-ios');
      expect(mockSession.type).toBe('playback');
    } finally {
      unregister();
    }
  });
});
