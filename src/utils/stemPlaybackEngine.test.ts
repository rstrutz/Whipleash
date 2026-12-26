// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audioCoordinator } from './audioCoordinator';
import {
  PRACTICE_STEM_IDS,
  createDefaultStemMix,
  setStemMixLevel,
  toggleStemMixMute,
  toggleStemMixSolo,
  type PracticeStemId,
} from './stemMixPrefs';
import { StemPlaybackEngine } from './stemPlaybackEngine';

class FakeAudioElement {
  src = '';
  preload = 'auto';
  currentTime = 0;
  duration = 120;
  playbackRate = 1.0;
  preservesPitch = true;
  webkitPreservesPitch = true;
  mozPreservesPitch = true;
  paused = true;
  ended = false;
  muted = false;
  volume = 1;
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, fn: () => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }

  async play() {
    this.paused = false;
    this.ended = false;
  }

  pause() {
    this.paused = true;
  }

  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }

  load() {}
}

function createFakeBlobs(): Record<PracticeStemId, Blob> {
  const out = {} as Record<PracticeStemId, Blob>;
  for (const id of PRACTICE_STEM_IDS) {
    out[id] = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' });
  }
  return out;
}

describe('StemPlaybackEngine lockstep sync, gain math, and AudioCoordinator parity', () => {
  const revokedUrls: string[] = [];
  let createdAudios: FakeAudioElement[] = [];

  beforeEach(() => {
    revokedUrls.length = 0;
    createdAudios = [];
    audioCoordinator.stopAll();
  });

  afterEach(() => {
    audioCoordinator.stopAll();
  });

  function makeEngine(initialMix = createDefaultStemMix()) {
    let urlCounter = 0;
    const engine = new StemPlaybackEngine({
      blobs: createFakeBlobs(),
      durationHint: 120,
      initialSpeed: 0.75,
      initialMix,
      createAudioElement: () => {
        const el = new FakeAudioElement();
        createdAudios.push(el);
        return el as unknown as HTMLAudioElement;
      },
      createObjectUrl: () => `blob:stem-${++urlCounter}`,
      revokeObjectUrl: (url) => revokedUrls.push(url),
      createAudioContext: () => null,
    });
    return engine;
  }

  it('keeps all 6 stem elements synchronized across play, seek, pitch-preserved speed, and pause', async () => {
    const engine = makeEngine();
    expect(createdAudios.length).toBe(6);

    for (const el of createdAudios) {
      expect(el.playbackRate).toBe(0.75);
      expect(el.preservesPitch).toBe(true);
      expect(el.webkitPreservesPitch).toBe(true);
    }

    const started = await engine.play(24.5);
    expect(started).toBe(true);
    expect(engine.isPlaying()).toBe(true);
    for (const el of createdAudios) {
      expect(el.paused).toBe(false);
      expect(el.currentTime).toBeCloseTo(24.5, 3);
    }

    // Speed change propagates to all 6 stems with pitch preservation locked
    engine.setSpeed(1.25);
    for (const el of createdAudios) {
      expect(el.playbackRate).toBe(1.25);
      expect(el.preservesPitch).toBe(true);
    }

    // Seek updates all 6 stems atomically
    engine.seek(60);
    for (const el of createdAudios) {
      expect(el.currentTime).toBe(60);
    }

    // Drift watchdog: small drift nudges rate; large drift (> 120 ms) hard-seeks to master
    const vocals = createdAudios[0];
    const guitar = createdAudios[1];
    const bass = createdAudios[2];
    vocals.currentTime = 60.0;
    guitar.currentTime = 60.06; // +60 ms -> nudge down slightly
    bass.currentTime = 60.25; // +250 ms -> hard resync

    engine.syncDrift(performance.now() + 500);
    expect(guitar.playbackRate).toBeLessThan(1.25);
    expect(bass.currentTime).toBe(60.0);

    engine.pause();
    expect(engine.isPlaying()).toBe(false);
    for (const el of createdAudios) {
      expect(el.paused).toBe(true);
    }

    engine.dispose();
    expect(revokedUrls.length).toBe(6);
  });

  it('applies Web Audio GainNodes + DynamicsCompressorNode limiter when AudioContext is available', async () => {
    const gainValues = new Map<string, number>();
    const setTargetSpy = vi.fn();
    let gainIdx = 0;

    const makeGainNode = () => {
      const label = gainIdx === 0 ? 'master' : PRACTICE_STEM_IDS[gainIdx - 1];
      gainIdx += 1;
      const gainObj = {
        _val: 1,
        get value() {
          return this._val;
        },
        set value(v: number) {
          this._val = v;
          gainValues.set(label, v);
        },
        setTargetAtTime: (target: number) => {
          gainValues.set(label, target);
          setTargetSpy(label, target);
        },
      };
      return {
        gain: gainObj,
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    };

    const compressor = {
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 1 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };

    const fakeCtx = {
      state: 'running',
      currentTime: 10,
      sampleRate: 44100,
      destination: {},
      createGain: () => makeGainNode(),
      createDynamicsCompressor: () => compressor,
      createMediaElementSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createBuffer: () => ({}),
      createBufferSource: () => ({ connect: vi.fn(), start: vi.fn() }),
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    } as unknown as AudioContext;

    const initial = toggleStemMixMute(
      setStemMixLevel(createDefaultStemMix(), 'guitar', 1.4),
      'vocals',
    );
    const engine = new StemPlaybackEngine({
      blobs: createFakeBlobs(),
      initialMix: initial,
      createAudioElement: () => new FakeAudioElement() as unknown as HTMLAudioElement,
      createObjectUrl: () => 'blob:test',
      revokeObjectUrl: () => {},
      createAudioContext: () => fakeCtx,
    });

    await engine.play(0);
    expect(compressor.threshold.value).toBe(-2);
    expect(compressor.ratio.value).toBe(12);
    expect(gainValues.get('vocals')).toBe(0);
    expect(gainValues.get('guitar')).toBe(1.4);

    // Solo drums -> smooth setTargetAtTime mutes non-soloed stems
    engine.applyMix(toggleStemMixSolo(createDefaultStemMix(), 'drums'));
    expect(gainValues.get('drums')).toBe(1);
    expect(gainValues.get('guitar')).toBe(0);
    expect(setTargetSpy).toHaveBeenCalled();

    engine.dispose();
    expect(fakeCtx.close).toHaveBeenCalled();
  });

  it('shares a single AudioCoordinator media channel without colliding with Metronome click channel', async () => {
    const engine = makeEngine(toggleStemMixMute(createDefaultStemMix(), 'vocals'));
    const pauseMetronome = vi.fn();

    const unregMedia = audioCoordinator.register('blk-audio-1', () => engine.pause(), 'media');
    const unregClick = audioCoordinator.register('metronome', pauseMetronome, 'click');

    try {
      audioCoordinator.notifyPlay('metronome');
      audioCoordinator.notifyPlay('blk-audio-1');
      await engine.play(0);

      expect(engine.isPlaying()).toBe(true);
      expect(audioCoordinator.getActiveId('media')).toBe('blk-audio-1');
      expect(audioCoordinator.getActiveId('click')).toBe('metronome');
      expect(pauseMetronome).not.toHaveBeenCalled();

      // Starting another media source pauses the stem engine but never stops Metronome
      const unregScore = audioCoordinator.register('blk-score-1', vi.fn(), 'media');
      audioCoordinator.notifyPlay('blk-score-1');
      expect(engine.isPlaying()).toBe(false);
      expect(pauseMetronome).not.toHaveBeenCalled();
      unregScore();
    } finally {
      unregMedia();
      unregClick();
      engine.dispose();
    }
  });
});
