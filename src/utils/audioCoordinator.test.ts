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
});
