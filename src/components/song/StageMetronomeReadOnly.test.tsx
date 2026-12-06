// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Song } from '../../db/schema';
import { OverlayProvider } from '../../context/OverlayContext';
import { metronomeEngine } from '../../utils/metronomeEngine';

const patchSongMetadataMock = vi.fn().mockResolvedValue({});

vi.mock('../../db/mutations', () => ({
  patchSongMetadata: (...args: unknown[]) => patchSongMetadataMock(...args),
}));

import { MetronomeOptionsBody } from './MetronomeOptionsPanel';
import { SetSongTempoModal } from './SetSongTempoModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSong(overrides: Partial<Song['metadata']> = {}): Song {
  return {
    id: 'song-stage-ro',
    folderId: null,
    title: 'Stage Test Song',
    metadata: {
      bpm: 120,
      timeSignature: '4/4',
      ...overrides,
    },
    tags: [],
    blocks: [],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
  };
}

describe('Phase 7 Stage Mode read-only Metronome lockout', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    patchSongMetadataMock.mockClear();
    metronomeEngine.stop(false);
    metronomeEngine.syncSongTempo(120, '4/4');
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    metronomeEngine.stop(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps BPM nudges, Tap Tempo, and meter changes strictly ephemeral in MetronomeOptionsBody when readOnly=true', () => {
    const song = makeSong({ bpm: 120, timeSignature: '4/4' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(<MetronomeOptionsBody song={song} readOnly showHeader />);
    });

    // Nudge +5 BPM
    const plusFiveBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="metronome-nudge-plus-5"]',
    )!;
    act(() => {
      plusFiveBtn.click();
    });
    expect(metronomeEngine.getSnapshot().bpm).toBe(125);

    // Switch meter to 3/4
    const meter34Btn = container.querySelector<HTMLButtonElement>(
      '[data-testid="metronome-meter-3-4"]',
    )!;
    act(() => {
      meter34Btn.click();
    });
    expect(metronomeEngine.getSnapshot().timeSignature).toBe('3/4');
    expect(meter34Btn.getAttribute('aria-pressed')).toBe('true');

    // Tap Tempo twice (500ms apart -> 120 BPM)
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const tapBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="metronome-options-tap-btn"]',
    )!;
    act(() => {
      tapBtn.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    });
    nowMs = 1500;
    act(() => {
      tapBtn.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    });
    expect(metronomeEngine.getSnapshot().bpm).toBe(120);

    // Advance well past 700ms debounce and unmount
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      root?.unmount();
      root = null;
    });

    expect(patchSongMetadataMock).not.toHaveBeenCalled();
  });

  it('hides Save Only and starts an ephemeral click with zero Dexie writes in SetSongTempoModal when readOnly=true', async () => {
    const song = makeSong({ bpm: undefined, timeSignature: undefined });
    const startSpy = vi.spyOn(metronomeEngine, 'start').mockResolvedValue(true);
    const onClose = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <OverlayProvider>
          <SetSongTempoModal song={song} readOnly onClose={onClose} />
        </OverlayProvider>,
      );
    });

    expect(container.querySelector('[data-testid="set-tempo-save-only-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="set-tempo-save-start-btn"]')).toBeNull();

    const meter68Btn = container.querySelector<HTMLButtonElement>(
      '[data-testid="set-tempo-sig-6-8"]',
    )!;
    act(() => {
      meter68Btn.click();
    });

    const startClickBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="set-tempo-start-ephemeral-btn"]',
    )!;
    expect(startClickBtn).not.toBeNull();

    await act(async () => {
      startClickBtn.click();
      await Promise.resolve();
    });

    expect(startSpy).toHaveBeenCalledWith(120, '6/8');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(patchSongMetadataMock).not.toHaveBeenCalled();
  });
});
