// @vitest-environment jsdom
import { act, useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PopOutMode } from '../../utils/popOutState';
import {
  dismissTemplateLookupPending,
  getTemplateLookupPendingSnapshot,
  isTemplateLookupPending,
  markTemplateLookupPending,
  subscribeTemplateLookupPending,
  TEMPLATE_LOOKUP_PENDING_KEY,
} from '../../utils/templateLookupPending';
import { TemplateTabLookupBar } from './TemplateTabLookupBar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('TemplateTabLookupBar', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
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
    window.localStorage.clear();
  });

  function mountSongBarHarness(options: {
    songId: string;
    title: string;
    artist?: string;
    initialBlocks?: string[];
    initialStageMode?: boolean;
    initialPopOutMode?: PopOutMode;
  }) {
    let setStageModeFn!: (v: boolean) => void;
    let setPopOutModeFn!: (m: PopOutMode) => void;
    let addBlockFn!: (type: string) => void;

    function Harness() {
      const [blocks, setBlocks] = useState<string[]>(options.initialBlocks ?? []);
      const [stageModeActive, setStageModeActive] = useState(options.initialStageMode ?? false);
      const [popOutMode, setPopOutMode] = useState<PopOutMode>(
        options.initialPopOutMode ?? 'closed',
      );
      setStageModeFn = setStageModeActive;
      setPopOutModeFn = setPopOutMode;
      addBlockFn = (type: string) => setBlocks((prev) => [type, ...prev]);

      const snapshot = useSyncExternalStore(
        subscribeTemplateLookupPending,
        getTemplateLookupPendingSnapshot,
        getTemplateLookupPendingSnapshot,
      );
      const isPending = Boolean(snapshot && isTemplateLookupPending(options.songId));
      const showBar = isPending && !stageModeActive && popOutMode === 'closed';

      return (
        <div>
          <div data-testid="block-count">{blocks.length}</div>
          {showBar && (
            <TemplateTabLookupBar
              songTitle={options.title}
              songArtist={options.artist}
              onDismiss={() => dismissTemplateLookupPending(options.songId)}
            />
          )}
        </div>
      );
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<Harness />);
    });

    return {
      getBar: () => container?.querySelector('[data-testid="template-tab-lookup-bar"]') ?? null,
      setStageMode: (v: boolean) => act(() => setStageModeFn(v)),
      setPopOutMode: (m: PopOutMode) => act(() => setPopOutModeFn(m)),
      addBlock: (t: string) => act(() => addBlockFn(t)),
    };
  }

  it('renders ONLY for songs present in whipleash:templateLookupPending', () => {
    const blankSong = mountSongBarHarness({
      songId: 'blank-song-1',
      title: 'Original Riff',
      artist: 'My Band',
    });
    expect(blankSong.getBar()).toBeNull();

    act(() => {
      markTemplateLookupPending('blank-song-1');
    });
    expect(blankSong.getBar()).not.toBeNull();

    const links = Array.from(
      container!.querySelectorAll<HTMLAnchorElement>('[data-testid^="template-lookup-link-"]'),
    );
    expect(links.map((a) => a.textContent?.trim())).toEqual([
      'Ultimate Guitar',
      'Songsterr',
      'MuseScore',
      'Písničky-Akordy',
      'YouTube',
    ]);
    for (const a of links) {
      expect(a.target).toBe('_blank');
      expect(a.rel).toBe('noopener noreferrer');
    }
    expect(container!.textContent).toContain('Find tabs');
    expect(
      container!.querySelector('[data-testid="template-lookup-dismiss-btn"]')?.getAttribute(
        'aria-label',
      ),
    ).toBe('Dismiss tab links');
  });

  it('persists across adding Lyrics, Tab, Score, and Chords blocks and dismisses permanently only on X', () => {
    markTemplateLookupPending('template-song-1');
    const harness = mountSongBarHarness({
      songId: 'template-song-1',
      title: 'Everlong',
      artist: 'Foo Fighters',
      initialBlocks: ['lyrics'],
    });

    expect(harness.getBar()).not.toBeNull();

    // Adding additional blocks never auto-dismisses the bar
    harness.addBlock('tab');
    harness.addBlock('score');
    harness.addBlock('chords');
    expect(container!.querySelector('[data-testid="block-count"]')?.textContent).toBe('4');
    expect(harness.getBar()).not.toBeNull();

    // Clicking X permanently dismisses it
    const dismissBtn = container!.querySelector<HTMLButtonElement>(
      '[data-testid="template-lookup-dismiss-btn"]',
    )!;
    act(() => {
      dismissBtn.click();
    });

    expect(harness.getBar()).toBeNull();
    expect(isTemplateLookupPending('template-song-1')).toBe(false);
    expect(window.localStorage.getItem(TEMPLATE_LOOKUP_PENDING_KEY)).toBeNull();
  });

  it('auto-hides in Stage Mode and Pop-Out (Side, Dual, Fullscreen) without clearing pending state', () => {
    markTemplateLookupPending('template-song-2');
    const harness = mountSongBarHarness({
      songId: 'template-song-2',
      title: 'Black',
      artist: 'Pearl Jam',
    });

    expect(harness.getBar()).not.toBeNull();

    // Stage Mode hides bar
    harness.setStageMode(true);
    expect(harness.getBar()).toBeNull();
    harness.setStageMode(false);
    expect(harness.getBar()).not.toBeNull();

    // Side, Dual, and Fullscreen Pop-Out hide bar
    harness.setPopOutMode('side');
    expect(harness.getBar()).toBeNull();
    harness.setPopOutMode('dual');
    expect(harness.getBar()).toBeNull();
    harness.setPopOutMode('fullscreen');
    expect(harness.getBar()).toBeNull();

    // Closing Pop-Out restores bar because manual dismiss never happened
    harness.setPopOutMode('closed');
    expect(harness.getBar()).not.toBeNull();
    expect(isTemplateLookupPending('template-song-2')).toBe(true);
  });
});
