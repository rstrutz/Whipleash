import { afterEach, describe, expect, it, vi } from 'vitest';
import { audioCoordinator } from './audioCoordinator';

describe('2-channel AudioCoordinator seam (media vs click)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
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
});
