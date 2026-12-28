// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioBlock as AudioBlockType, MediaMeta, Song } from '../../db/schema';
import { MemoryRouter } from 'react-router-dom';
import { OverlayProvider, useOverlay } from '../../context/OverlayContext';
import { SyncProvider } from '../../context/SyncContext';
import { ThemeProvider } from '../../context/ThemeContext';
import { useShortcuts } from '../../hooks/useShortcuts';
import * as SongAudioPoolModule from '../../context/SongAudioPoolContext';
import type { AudioChannelControls, AudioChannelSnapshot } from '../../context/SongAudioPoolContext';
import * as stemCapability from '../../utils/stemCapability';
import * as stemStorage from '../../utils/stemStorage';
import {
  PRACTICE_STEM_IDS,
  PRACTICE_STEM_LABELS,
  createDefaultStemMix,
  toggleStemMixMute,
} from '../../utils/stemMixPrefs';
import { AudioBlock } from './AudioBlock';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushEffects() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setViewportDesktop(isDesktop: boolean) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: isDesktop ? 1440 : 375,
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('min-width: 768px') ? isDesktop : query.includes('pointer: coarse') ? !isDesktop : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function makeSongAndBlock(): { song: Song; block: AudioBlockType } {
  const block: AudioBlockType = {
    id: 'blk-audio-1',
    type: 'audio',
    title: 'Backing Track',
    mediaId: 'media-1',
    fileName: 'backing.mp3',
    mimeType: 'audio/mpeg',
  };
  const song: Song = {
    id: 'song-1',
    folderId: null,
    previousFolderId: null,
    title: 'Practice Song',
    metadata: { bpm: 120 },
    blocks: [block],
    tags: [],
    updatedAt: 1000,
    deletedAt: null,
    localDirty: 0,
  };
  return { song, block };
}

function makeSnapshot(overrides: Partial<AudioChannelSnapshot> = {}): AudioChannelSnapshot {
  const baseMeta: MediaMeta = {
    mediaId: 'media-1',
    name: 'backing.mp3',
    mimeType: 'audio/mpeg',
    size: 4_000_000,
    syncStatus: 'synced',
  };
  return {
    url: 'blob:audio-1',
    mediaMeta: baseMeta,
    blobExists: true,
    loading: false,
    error: null,
    isPlaying: false,
    metadataLoaded: true,
    duration: 210,
    currentTime: 0,
    playbackRate: 1.0,
    codecError: false,
    loopA: null,
    loopB: null,
    loopEnabled: false,
    activeLoopId: null,
    stemState: {
      status: 'unseparated',
      splitPhase: null,
      splitPercent: 0,
      splitError: null,
      mix: createDefaultStemMix(),
      hasCustomMix: false,
      usingStemPlayback: false,
    },
    ...overrides,
  };
}

function makeControls(): AudioChannelControls {
  return {
    togglePlay: vi.fn(async () => {}),
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    scrub: vi.fn(),
    skipBy: vi.fn(),
    setSpeed: vi.fn(),
    setLoopA: vi.fn(),
    setLoopB: vi.fn(),
    nudgeLoopA: vi.fn(),
    nudgeLoopB: vi.fn(),
    toggleLoop: vi.fn(),
    clearLoop: vi.fn(),
    activateSavedLoop: vi.fn(async () => {}),
    disarmLoopKeepPlaying: vi.fn(),
    startStemSeparation: vi.fn(async () => {}),
    cancelStemSeparation: vi.fn(),
    setStemLevel: vi.fn(),
    toggleStemMute: vi.fn(),
    toggleStemSolo: vi.fn(),
    resetStemMix: vi.fn(),
    clearTrackStems: vi.fn(async () => {}),
    ensureStemPlaybackLoaded: vi.fn(async () => {}),
  };
}

function ShortcutHarness() {
  const { dismissTopLayer } = useOverlay();
  useShortcuts({ DISMISS_OVERLAY: dismissTopLayer });
  return null;
}

describe('AudioBlock Mix stems trigger & 3-state popover', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let controls: AudioChannelControls;
  let currentSnapshot: AudioChannelSnapshot;

  beforeEach(() => {
    setViewportDesktop(true);
    controls = makeControls();
    currentSnapshot = makeSnapshot();

    vi.spyOn(SongAudioPoolModule, 'useSongAudioPool').mockReturnValue({
      getSnapshot: () => currentSnapshot,
      subscribe: () => () => {},
      getControls: () => controls,
      disposeChannel: () => {},
      reportStemPopoverOpen: () => {},
      pendingLoopUndo: null,
      recordDeletedLoopUndo: () => {},
      undoDeletedLoop: async () => {},
      dismissLoopUndo: () => {},
    });
    vi.spyOn(SongAudioPoolModule, 'useSongAudioChannel').mockImplementation(() => ({
      snapshot: currentSnapshot,
      controls,
    }));
    vi.spyOn(stemCapability, 'isMobileOrTouchStemExcluded').mockReturnValue(false);
    vi.spyOn(stemCapability, 'inspectPracticeStemDesktopTier').mockResolvedValue({
      tier: 'T2',
      preferredModel: 'stem_bs_roformer_6s',
    });
    vi.spyOn(stemStorage, 'isPracticeStemWeightsCached').mockResolvedValue(false);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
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
    vi.restoreAllMocks();
  });

  function renderBlock(readOnly = false) {
    const { song, block } = makeSongAndBlock();
    act(() => {
      root?.render(
        <MemoryRouter>
          <ThemeProvider>
            <OverlayProvider>
              <SyncProvider>
                <ShortcutHarness />
                <AudioBlock song={song} block={block} readOnly={readOnly} />
              </SyncProvider>
            </OverlayProvider>
          </ThemeProvider>
        </MemoryRouter>,
      );
    });
  }

  it('completely hides Mix stems on Mobile (< 768px / touch) and in Stage Mode readOnly', async () => {
    setViewportDesktop(false);
    vi.spyOn(stemCapability, 'isMobileOrTouchStemExcluded').mockReturnValue(true);
    renderBlock(false);
    await flushEffects();
    expect(container?.querySelector('[data-testid="audio-mix-stems-trigger-blk-audio-1"]')).toBeNull();

    // Desktop Stage Mode (readOnly=true) hides Mix stems trigger while audio stays active
    setViewportDesktop(true);
    vi.spyOn(stemCapability, 'isMobileOrTouchStemExcluded').mockReturnValue(false);
    renderBlock(true);
    await flushEffects();
    expect(container?.querySelector('[data-testid="audio-mix-stems-trigger-blk-audio-1"]')).toBeNull();
  });

  it('disables Mix stems when audio media syncStatus is remote-only', async () => {
    currentSnapshot = makeSnapshot({
      blobExists: false,
      url: null,
      mediaMeta: {
        mediaId: 'media-1',
        name: 'backing.mp3',
        mimeType: 'audio/mpeg',
        size: 30_000_000,
        syncStatus: 'remote-only',
      },
    });
    renderBlock(false);
    await flushEffects();

    const trigger = container?.querySelector<HTMLButtonElement>(
      '[data-testid="audio-mix-stems-trigger-blk-audio-1"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.disabled).toBe(true);
  });

  it('blocks tracks over 10 minutes with exact duration cap copy and no Split CTA', async () => {
    currentSnapshot = makeSnapshot({ duration: 615 });
    renderBlock(false);
    await flushEffects();

    const trigger = container!.querySelector<HTMLButtonElement>(
      '[data-testid="audio-mix-stems-trigger-blk-audio-1"]',
    )!;
    act(() => trigger.click());
    await flushEffects();

    expect(
      container?.querySelector('[data-testid="stem-mix-duration-cap-blk-audio-1"]')?.textContent,
    ).toBe('Stem mixing supports tracks up to 10 minutes.');
    expect(container?.querySelector('[data-testid="stem-mix-split-cta-blk-audio-1"]')).toBeNull();
  });

  it('shows exact first-download vs cached copy + T1 CPU slow note and dismisses via Esc Layer 1', async () => {
    vi.spyOn(stemCapability, 'inspectPracticeStemDesktopTier').mockResolvedValue({
      tier: 'T1',
      preferredModel: 'stem_htdemucs_6s',
    });
    vi.spyOn(stemStorage, 'isPracticeStemWeightsCached').mockResolvedValue(false);

    renderBlock(false);
    await flushEffects();

    const trigger = container!.querySelector<HTMLButtonElement>(
      '[data-testid="audio-mix-stems-trigger-blk-audio-1"]',
    )!;
    expect(trigger.textContent?.trim()).toBe('Mix stems');
    // Resting track has zero active dot
    expect(container?.querySelector('[data-testid="audio-mix-stems-active-dot-blk-audio-1"]')).toBeNull();

    act(() => trigger.click());
    await flushEffects();

    expect(container?.querySelector('[data-testid="stem-mix-prompt-blk-audio-1"]')?.textContent).toBe(
      'Downloads separation tools once on this computer (~70 MB) and splits this track into 6 practice stems.',
    );
    expect(
      container?.querySelector('[data-testid="stem-mix-slow-note-blk-audio-1"]')?.textContent,
    ).toBe('Splitting runs slower on this computer and may take a few minutes.');

    // Clicking Split stems invokes controls.startStemSeparation
    const splitBtn = container!.querySelector<HTMLButtonElement>(
      '[data-testid="stem-mix-split-cta-blk-audio-1"]',
    )!;
    expect(splitBtn.textContent?.trim()).toBe('Split stems');
    act(() => splitBtn.click());
    expect(controls.startStemSeparation).toHaveBeenCalledTimes(1);

    // Esc Layer 1 dismisses popover cleanly
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushEffects();
    expect(container?.querySelector('[data-testid="stem-mix-popover-blk-audio-1"]')).toBeNull();

    // Now simulate uncached weights on fast Desktop (T2 / stem_bs_roformer_6s) -> ~350 MB copy & no T1 slow note
    vi.spyOn(stemCapability, 'inspectPracticeStemDesktopTier').mockResolvedValue({
      tier: 'T2',
      preferredModel: 'stem_bs_roformer_6s',
    });
    vi.spyOn(stemStorage, 'isPracticeStemWeightsCached').mockResolvedValue(false);

    act(() => trigger.click());
    await flushEffects();

    expect(container?.querySelector('[data-testid="stem-mix-prompt-blk-audio-1"]')?.textContent).toBe(
      'Downloads separation tools once on this computer (~350 MB) and splits this track into 6 practice stems.',
    );
    expect(container?.querySelector('[data-testid="stem-mix-slow-note-blk-audio-1"]')).toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushEffects();

    // Now simulate cached weights on fast Desktop (T2) -> exact cached copy & no T1 slow note
    vi.spyOn(stemStorage, 'isPracticeStemWeightsCached').mockResolvedValue(true);

    act(() => trigger.click());
    await flushEffects();

    expect(container?.querySelector('[data-testid="stem-mix-prompt-blk-audio-1"]')?.textContent).toBe(
      'Split this track into 6 practice stems on this computer.',
    );
    expect(container?.querySelector('[data-testid="stem-mix-slow-note-blk-audio-1"]')).toBeNull();
  });

  it('shows inline splitting progress on trigger when closed and inside popover with inline Cancel', async () => {
    currentSnapshot = makeSnapshot({
      stemState: {
        status: 'splitting',
        splitPhase: 'separating',
        splitPercent: 42,
        splitError: null,
        mix: createDefaultStemMix(),
        hasCustomMix: false,
        usingStemPlayback: false,
      },
    });
    renderBlock(false);
    await flushEffects();

    const trigger = container!.querySelector<HTMLButtonElement>(
      '[data-testid="audio-mix-stems-trigger-blk-audio-1"]',
    )!;
    expect(trigger.textContent).toContain('Splitting… 42%');

    act(() => trigger.click());
    await flushEffects();

    expect(
      container?.querySelector('[data-testid="stem-mix-progress-label-blk-audio-1"]')?.textContent,
    ).toBe('Separating stems… 42%');

    const cancelBtn = container!.querySelector<HTMLButtonElement>(
      '[data-testid="stem-mix-cancel-blk-audio-1"]',
    )!;
    expect(cancelBtn.textContent?.trim()).toBe('Cancel');
    act(() => cancelBtn.click());
    expect(controls.cancelStemSeparation).toHaveBeenCalledTimes(1);
  });

  it('renders Ready 6-stem rack in exact order with M/S/level, active dot only when custom, Reset, and inline Clear stems with zero nested modal', async () => {
    const customMix = toggleStemMixMute(createDefaultStemMix(), 'vocals');
    currentSnapshot = makeSnapshot({
      stemState: {
        status: 'ready',
        splitPhase: null,
        splitPercent: 100,
        splitError: null,
        mix: customMix,
        hasCustomMix: true,
        usingStemPlayback: true,
      },
    });
    renderBlock(false);
    await flushEffects();

    // Subtle active dot visible ONLY when mix differs from default
    expect(
      container?.querySelector('[data-testid="audio-mix-stems-active-dot-blk-audio-1"]'),
    ).not.toBeNull();

    const trigger = container!.querySelector<HTMLButtonElement>(
      '[data-testid="audio-mix-stems-trigger-blk-audio-1"]',
    )!;
    act(() => trigger.click());
    await flushEffects();

    const rows = Array.from(container?.querySelectorAll('[data-testid^="stem-row-"]') ?? []);
    expect(rows.length).toBe(6);
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(
      PRACTICE_STEM_IDS.map((id) => `stem-row-${id}`),
    );
    for (let i = 0; i < PRACTICE_STEM_IDS.length; i += 1) {
      expect(rows[i].textContent).toContain(PRACTICE_STEM_LABELS[PRACTICE_STEM_IDS[i]]);
    }

    act(() => {
      container?.querySelector<HTMLButtonElement>('[data-testid="stem-mute-guitar"]')?.click();
      container?.querySelector<HTMLButtonElement>('[data-testid="stem-solo-bass"]')?.click();
      container?.querySelector<HTMLButtonElement>('[data-testid="stem-mix-reset-blk-audio-1"]')?.click();
      container?.querySelector<HTMLButtonElement>('[data-testid="stem-mix-clear-blk-audio-1"]')?.click();
    });

    expect(controls.toggleStemMute).toHaveBeenCalledWith('guitar');
    expect(controls.toggleStemSolo).toHaveBeenCalledWith('bass');
    expect(controls.resetStemMix).toHaveBeenCalledTimes(1);
    expect(controls.clearTrackStems).toHaveBeenCalledTimes(1);
    // Zero nested confirmation modal opened
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
  });
});
