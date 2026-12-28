// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OverlayProvider } from '../../context/OverlayContext';
import { ThemeProvider } from '../../context/ThemeContext';

const updateServiceWorkerMock = vi.fn().mockResolvedValue(undefined);
let mockNeedRefreshInitial = true;

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => {
    const [needRefresh, setNeedRefresh] = useState(mockNeedRefreshInitial);
    const [offlineReady, setOfflineReady] = useState(false);
    return {
      needRefresh: [needRefresh, setNeedRefresh] as const,
      offlineReady: [offlineReady, setOfflineReady] as const,
      updateServiceWorker: updateServiceWorkerMock,
    };
  },
}));

import { AudioToTabPage } from '../../pages/AudioToTabPage';
import { StandalonePwaUpdateToast } from './StandalonePwaUpdateToast';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Standalone /audio-to-tab zero-Dexie SW update prompt', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    mockNeedRefreshInitial = true;
    updateServiceWorkerMock.mockClear();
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

  it('renders SW update toast on cold /audio-to-tab with 0 indexedDB.open calls, triggers updateServiceWorker(true) on Reload, and unwinds Esc after Layer 1 modals', async () => {
    const idbOpenSpy = vi.fn();
    const originalIndexedDb = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: { open: idbOpenSpy },
    });

    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);

      await act(async () => {
        root?.render(
          <ThemeProvider>
            <MemoryRouter initialEntries={['/audio-to-tab']}>
              <AudioToTabPage />
            </MemoryRouter>
          </ThemeProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // Cold visit lands straight on Stage 1 (zero blocking Intro Modal) + renders standalone SW update toast with ZERO indexedDB.open calls
      expect(idbOpenSpy).not.toHaveBeenCalled();
      expect(container.querySelector('[data-testid="audio-to-tab-intro-modal"]')).toBeNull();
      const toast = container.querySelector('[data-testid="pwa-update-toast"]');
      expect(toast).not.toBeNull();

      // Open ? Intro Modal -> first Esc dismisses Layer 1 Intro Modal while preserving the update toast
      const helpBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="audio-to-tab-help-btn"]',
      )!;
      await act(async () => {
        helpBtn.click();
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="audio-to-tab-intro-modal"]')).not.toBeNull();

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="audio-to-tab-intro-modal"]')).toBeNull();
      expect(container.querySelector('[data-testid="pwa-update-toast"]')).not.toBeNull();

      // Clicking Reload calls updateServiceWorker(true) safely with zero Dexie opens
      const reloadBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="pwa-update-reload-btn"]',
      )!;
      expect(reloadBtn).not.toBeNull();
      expect(reloadBtn.disabled).toBe(false);
      await act(async () => {
        reloadBtn.click();
        await Promise.resolve();
      });
      expect(updateServiceWorkerMock).toHaveBeenCalledTimes(1);
      expect(updateServiceWorkerMock).toHaveBeenCalledWith(true);
      expect(idbOpenSpy).not.toHaveBeenCalled();

      // Second Esc dismisses the standalone SW update toast cleanly
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="pwa-update-toast"]')).toBeNull();
      expect(idbOpenSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: originalIndexedDb,
      });
    }
  });

  it('disables Reload while transcription is active and allows manual Dismiss without calling onReload', () => {
    const onReload = vi.fn();
    const onDismiss = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <OverlayProvider>
          <StandalonePwaUpdateToast
            open
            isTranscribing
            onReload={onReload}
            onDismiss={onDismiss}
          />
        </OverlayProvider>,
      );
    });

    const reloadBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="pwa-update-reload-btn"]',
    )!;
    const busyNote = container.querySelector('[data-testid="pwa-update-busy-note"]');
    expect(reloadBtn.disabled).toBe(true);
    expect(busyNote?.textContent).toContain('Reload once transcription finishes.');

    act(() => {
      reloadBtn.click();
    });
    expect(onReload).not.toHaveBeenCalled();

    const dismissBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="pwa-update-dismiss-btn"]',
    )!;
    act(() => {
      dismissBtn.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
