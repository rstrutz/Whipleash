// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryFilterProvider } from '../../context/LibraryFilterContext';
import { MusicPrefsProvider } from '../../context/MusicPrefsContext';
import { OverlayProvider } from '../../context/OverlayContext';
import { SyncProvider } from '../../context/SyncContext';
import { ThemeProvider } from '../../context/ThemeContext';
import * as transcriptionStorage from '../../transcribe/transcriptionStorage';
import * as stemStorage from '../../utils/stemStorage';
import { AudioToTabIntroModal } from './AudioToTabIntroModal';
import { SettingsPage } from '../../pages/SettingsPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushEffects() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('Unified Auto-Hidden Storage Cleanup UI (Lock 3B-1)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    if (typeof window.matchMedia !== 'function') {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
          matches: false,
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

  it('AudioToTabIntroModal auto-hides row at 0 MB, shows exact copy + tabular-nums when cached, and clears inline with zero nested modals', async () => {
    let currentBytes = 0;
    const statsSpy = vi
      .spyOn(transcriptionStorage, 'getTranscriptionToolsStorageStats')
      .mockImplementation(async () => ({
        totalBytes: currentBytes,
        fileCount: currentBytes > 0 ? 4 : 0,
        cacheBytes: currentBytes > 0 ? Math.floor(currentBytes / 2) : 0,
        opfsBytes: currentBytes > 0 ? Math.ceil(currentBytes / 2) : 0,
      }));
    const clearSpy = vi
      .spyOn(transcriptionStorage, 'clearTranscriptionToolsStorage')
      .mockImplementation(async () => {
        currentBytes = 0;
        return true;
      });
    const onClearedModels = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. At 0 MB -> row is strictly auto-hidden
    act(() => {
      root?.render(
        <OverlayProvider>
          <AudioToTabIntroModal open onClose={() => {}} recentDraftsCount={0} />
        </OverlayProvider>,
      );
    });
    await flushEffects();
    expect(statsSpy).toHaveBeenCalled();
    expect(container.querySelector('[data-testid="audio-to-tab-cached-models-row"]')).toBeNull();

    // 2. When populated (~48 MB combined Cache + OPFS) -> renders exact copy & clears inline
    currentBytes = 48_000_000;
    act(() => {
      root?.render(
        <OverlayProvider>
          <AudioToTabIntroModal
            open={false}
            onClose={() => {}}
            recentDraftsCount={0}
          />
        </OverlayProvider>,
      );
    });
    act(() => {
      root?.render(
        <OverlayProvider>
          <AudioToTabIntroModal
            open
            onClose={() => {}}
            recentDraftsCount={0}
            onClearedModels={onClearedModels}
          />
        </OverlayProvider>,
      );
    });
    await flushEffects();

    const row = container.querySelector('[data-testid="audio-to-tab-cached-models-row"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('Downloaded transcription tools');
    expect(row?.textContent).toContain('48 MB');
    expect(row?.innerHTML).toContain('tabular-nums');

    const clearBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="audio-to-tab-clear-models-btn"]',
    )!;
    expect(clearBtn.textContent?.trim()).toBe('Clear');

    await act(async () => {
      clearBtn.click();
      await Promise.resolve();
    });
    await flushEffects();

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(onClearedModels).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="audio-to-tab-cached-models-row"]')).toBeNull();
    // Zero nested confirmation modals opened
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
  });

  it('SettingsPage auto-hides Transcription tools at 0 MB, displays combined tabular-nums total when populated, and clears inline', async () => {
    let currentBytes = 0;
    vi.spyOn(transcriptionStorage, 'getTranscriptionToolsStorageStats').mockImplementation(
      async () => ({
        totalBytes: currentBytes,
        fileCount: currentBytes > 0 ? 5 : 0,
        cacheBytes: currentBytes > 0 ? 20_000_000 : 0,
        opfsBytes: currentBytes > 0 ? 44_000_000 : 0,
      }),
    );
    const clearSpy = vi
      .spyOn(transcriptionStorage, 'clearTranscriptionToolsStorage')
      .mockImplementation(async () => {
        currentBytes = 0;
        return true;
      });

    const renderSettings = () => (
      <MemoryRouter initialEntries={['/settings']}>
        <ThemeProvider>
          <MusicPrefsProvider>
            <LibraryFilterProvider>
              <OverlayProvider>
                <SyncProvider>
                  <SettingsPage />
                </SyncProvider>
              </OverlayProvider>
            </LibraryFilterProvider>
          </MusicPrefsProvider>
        </ThemeProvider>
      </MemoryRouter>
    );

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. At 0 MB -> row is strictly auto-hidden
    act(() => {
      root?.render(renderSettings());
    });
    await flushEffects();
    expect(container.querySelector('[data-testid="settings-transcription-tools-row"]')).toBeNull();

    // 2. When populated (64 MB combined Cache + OPFS) -> renders exact copy and clears inline
    currentBytes = 64_000_000;
    act(() => {
      root?.unmount();
    });
    root = createRoot(container);
    act(() => {
      root?.render(renderSettings());
    });
    await flushEffects();

    const row = container.querySelector('[data-testid="settings-transcription-tools-row"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('Transcription tools');
    expect(row?.textContent).toContain('61.0 MB');
    expect(row?.innerHTML).toContain('tabular-nums');

    const clearBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-transcription-tools-clear-btn"]',
    )!;
    expect(clearBtn.textContent?.trim()).toBe('Clear');

    await act(async () => {
      clearBtn.click();
      await Promise.resolve();
    });
    await flushEffects();

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="settings-transcription-tools-row"]')).toBeNull();
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
  });

  it('SettingsPage Practice stems row auto-hides at 0 MB, shows tabular-nums MB when cached, and clears stems without touching Transcription tools', async () => {
    let stemsBytes = 0;
    let toolsBytes = 52_000_000;

    vi.spyOn(transcriptionStorage, 'getTranscriptionToolsStorageStats').mockImplementation(
      async () => ({
        totalBytes: toolsBytes,
        fileCount: toolsBytes > 0 ? 3 : 0,
        cacheBytes: toolsBytes,
        opfsBytes: 0,
      }),
    );
    const clearToolsSpy = vi
      .spyOn(transcriptionStorage, 'clearTranscriptionToolsStorage')
      .mockImplementation(async () => {
        toolsBytes = 0;
        return true;
      });

    vi.spyOn(stemStorage, 'getPracticeStemsStorageStats').mockImplementation(async () => ({
      totalBytes: stemsBytes,
      songCount: stemsBytes > 0 ? 2 : 0,
      opfsBytes: stemsBytes,
      fallbackBytes: 0,
    }));
    const clearStemsSpy = vi
      .spyOn(stemStorage, 'clearAllCachedStems')
      .mockImplementation(async () => {
        stemsBytes = 0;
        return true;
      });

    const renderSettings = () => (
      <MemoryRouter initialEntries={['/settings']}>
        <ThemeProvider>
          <MusicPrefsProvider>
            <LibraryFilterProvider>
              <OverlayProvider>
                <SyncProvider>
                  <SettingsPage />
                </SyncProvider>
              </OverlayProvider>
            </LibraryFilterProvider>
          </MusicPrefsProvider>
        </ThemeProvider>
      </MemoryRouter>
    );

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. At 0 MB -> Practice stems row is strictly auto-hidden while Transcription tools is visible
    act(() => {
      root?.render(renderSettings());
    });
    await flushEffects();
    expect(container.querySelector('[data-testid="settings-practice-stems-row"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-transcription-tools-row"]')).not.toBeNull();

    // 2. When populated (34 MB) -> displays exact copy & clears stems inline without touching Transcription tools
    stemsBytes = 34_000_000;
    act(() => {
      root?.unmount();
    });
    root = createRoot(container);
    act(() => {
      root?.render(renderSettings());
    });
    await flushEffects();

    const stemsRow = container.querySelector('[data-testid="settings-practice-stems-row"]');
    expect(stemsRow).not.toBeNull();
    expect(stemsRow?.textContent).toContain('Practice stems');
    expect(stemsRow?.textContent).toContain('32.4 MB');
    expect(stemsRow?.innerHTML).toContain('tabular-nums');

    const clearStemsBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-practice-stems-clear-btn"]',
    )!;
    expect(clearStemsBtn.textContent?.trim()).toBe('Clear');

    await act(async () => {
      clearStemsBtn.click();
      await Promise.resolve();
    });
    await flushEffects();

    expect(clearStemsSpy).toHaveBeenCalledTimes(1);
    expect(clearToolsSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="settings-practice-stems-row"]')).toBeNull();
    // Transcription tools row remains completely intact
    expect(container.querySelector('[data-testid="settings-transcription-tools-row"]')).not.toBeNull();
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
  });
});
