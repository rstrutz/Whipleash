// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftTabDocument } from '../../transcribe/draftDocument';
import type { TranscribeInstrument } from '../../transcribe/tunings';

interface EventEmitter<T> {
  listeners: Array<(payload: T) => void>;
  on: (cb: (payload: T) => void) => () => void;
  emit: (payload: T) => void;
}

function createEmitter<T>(): EventEmitter<T> {
  const listeners: Array<(payload: T) => void> = [];
  return {
    listeners,
    on(cb) {
      listeners.push(cb);
      return () => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
    emit(payload) {
      for (const cb of [...listeners]) {
        cb(payload);
      }
    },
  };
}

const mockState = vi.hoisted(() => ({
  calls: [] as Array<{ op: string; arg?: unknown; staveProfile?: string }>,
  lastApi: null as null | {
    settings: {
      core: Record<string, unknown>;
      display: {
        scale: number;
        staveProfile: string;
        resources: Record<string, unknown>;
      };
      player: Record<string, unknown>;
    };
    error: EventEmitter<unknown>;
    scoreLoaded: EventEmitter<unknown>;
    renderFinished: EventEmitter<void>;
    beatMouseDown: EventEmitter<unknown>;
    playerReady: EventEmitter<void>;
    playerStateChanged: EventEmitter<{ state: number }>;
    playerPositionChanged: EventEmitter<{ currentTime: number; currentTick: number }>;
    playerFinished: EventEmitter<void>;
    soundFontLoaded: EventEmitter<void>;
    updateSettings: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
    tex: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  },
}));

vi.mock('../../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'dark', setTheme: vi.fn(), toggleTheme: vi.fn() }),
}));

vi.mock('../../hooks/useMediaQuery', () => ({
  useIsDesktop: () => true,
}));

vi.mock('../../transcribe/engraverTheme', () => ({
  applyTranscribeEngraverTheme: vi.fn(),
}));

vi.mock('../../utils/alphaTabLoader', () => ({
  ALPHATAB_FONT_DIR: '/alphatab/font/',
  loadAlphaTab: vi.fn(async () => {
    class MockSettings {
      core: Record<string, unknown> = {};
      display = {
        scale: 1,
        staveProfile: 'Tab',
        resources: {},
      };
      player: Record<string, unknown> = {};
    }

    class MockAlphaTabApi {
      settings: MockSettings;
      error = createEmitter<unknown>();
      scoreLoaded = createEmitter<unknown>();
      renderFinished = createEmitter<void>();
      beatMouseDown = createEmitter<unknown>();
      playerReady = createEmitter<void>();
      playerStateChanged = createEmitter<{ state: number }>();
      playerPositionChanged = createEmitter<{ currentTime: number; currentTick: number }>();
      playerFinished = createEmitter<void>();
      soundFontLoaded = createEmitter<void>();

      updateSettings = vi.fn(() => {
        mockState.calls.push({
          op: 'updateSettings',
          staveProfile: this.settings.display.staveProfile,
        });
      });

      render = vi.fn(() => {
        mockState.calls.push({
          op: 'render',
          staveProfile: this.settings.display.staveProfile,
        });
      });

      tex = vi.fn((notation: string) => {
        mockState.calls.push({
          op: 'tex',
          arg: notation,
          staveProfile: this.settings.display.staveProfile,
        });
      });

      destroy = vi.fn();

      constructor(_mountEl: HTMLElement, settings: MockSettings) {
        this.settings = settings;
        mockState.lastApi = this;
      }
    }

    return {
      Settings: MockSettings,
      AlphaTabApi: MockAlphaTabApi,
      StaveProfile: {
        Tab: 'Tab',
        ScoreTab: 'ScoreTab',
        Score: 'Score',
      },
      PlayerMode: {
        Disabled: 0,
        EnabledSynthesizer: 2,
      },
      ScrollMode: {
        OffScreen: 2,
      },
      synth: {
        PlayerState: {
          Paused: 0,
          Playing: 1,
        },
      },
    };
  }),
}));

import { LiveTabPreviewCard } from './LiveTabPreviewCard';

function makeDraft(instrument: TranscribeInstrument, noteCount = 4): DraftTabDocument {
  return {
    title: 'Track Switch Test',
    instrument,
    tuningLabel: instrument === 'guitar-6' ? 'E Standard' : '',
    stringNames: instrument === 'guitar-6' ? ['E', 'B', 'G', 'D', 'A', 'E'] : [],
    capo: 0,
    bpm: 120,
    meter: { numerator: 4, denominator: 4 },
    keySignature: 'C',
    bars: [],
    totalNoteCount: noteCount,
  } as unknown as DraftTabDocument;
}

describe('LiveTabPreviewCard track-switch stability & score labels', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockState.calls.length = 0;
    mockState.lastApi = null;
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver =
      class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function renderCard(
    activeTrack: TranscribeInstrument,
    scoreNotation: string,
    noteCount = 4,
  ) {
    const props = {
      draft: makeDraft(activeTrack, noteCount),
      scoreNotation,
      asciiTab: 'e|---0---|',
      selectionDurationSec: 30,
      activeTrack,
      availableTracks: ['guitar-6', 'piano', 'drums', 'vocals'] as const,
      onSelectTrack: vi.fn(),
      onBarClick: vi.fn(),
      onTabPositionChanged: vi.fn(),
      onTabPlaybackStateChanged: vi.fn(),
      onTabPlaybackFinished: vi.fn(),
      onSoundbankLoadingChanged: vi.fn(),
      onAudioNotice: vi.fn(),
    };
    act(() => {
      root.render(createElement(LiveTabPreviewCard, props));
    });
  }

  it('skips premature api.render() when switching between fretted and score-only tracks', async () => {
    renderCard('guitar-6', '\\track "Guitar"\n0.6.4', 4);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockState.lastApi).not.toBeNull();
    expect(mockState.calls.filter((c) => c.op === 'tex')).toHaveLength(1);
    expect(mockState.calls.filter((c) => c.op === 'render')).toHaveLength(0);

    // Clear initial mount calls and switch Guitar -> Piano -> Drums -> Vocals -> Guitar
    mockState.calls.length = 0;

    renderCard('piano', '\\track "Piano"\n\\staff { score }\nC4.4', 4);
    await act(async () => {
      await Promise.resolve();
    });

    renderCard('drums', '\\track "Drums"\n\\staff { score }\n36.4', 4);
    await act(async () => {
      await Promise.resolve();
    });

    renderCard('vocals', '\\track "Vocals"\n\\staff { score }\nC4.4', 4);
    await act(async () => {
      await Promise.resolve();
    });

    renderCard('guitar-6', '\\track "Guitar"\n2.6.4', 4);
    await act(async () => {
      await Promise.resolve();
    });

    // Zero premature api.render() calls on stale scores; every switch pushes staveProfile + api.tex atomically
    expect(mockState.calls.filter((c) => c.op === 'render')).toEqual([]);
    const texCalls = mockState.calls.filter((c) => c.op === 'tex');
    expect(texCalls).toHaveLength(4);
    expect(texCalls[0].staveProfile).toBe('Score');
    expect(texCalls[1].staveProfile).toBe('Score');
    expect(texCalls[2].staveProfile).toBe('Score');
    expect(texCalls[3].staveProfile).toBe('Tab');
  });

  it('clears renderError on subsequent notation push, scoreLoaded, and renderFinished', async () => {
    renderCard('piano', '\\track "Piano"\nC4.4', 4);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      mockState.lastApi?.error.emit(new TypeError("Cannot read properties of undefined (reading 'staves')"));
    });

    const errBox = container.querySelector('[data-testid="preview-render-error"]');
    expect(errBox).not.toBeNull();
    expect(errBox?.textContent).toContain('Could not render score preview');

    // Switching to another track clears renderError immediately on new api.tex()
    renderCard('guitar-6', '\\track "Guitar"\n0.6.4', 4);
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="preview-render-error"]')).toBeNull();

    // Error followed by scoreLoaded/renderFinished also clears renderError
    act(() => {
      mockState.lastApi?.error.emit(new Error('transient worker error'));
    });
    expect(container.querySelector('[data-testid="preview-render-error"]')).not.toBeNull();

    act(() => {
      mockState.lastApi?.scoreLoaded.emit({ masterBars: [] });
      mockState.lastApi?.renderFinished.emit();
    });
    expect(container.querySelector('[data-testid="preview-render-error"]')).toBeNull();
  });

  it('renders score-aware fallback and loading labels for piano, drums, and vocals vs tab for guitar', async () => {
    renderCard('piano', '', 0);
    expect(container.querySelector('[data-testid="preview-meta-summary"]')?.textContent).toContain(
      'Draft score',
    );
    expect(container.querySelector('[data-testid="preview-engraver-loading"]')?.textContent).toContain(
      'Preparing score preview...',
    );

    renderCard('drums', '', 0);
    expect(container.querySelector('[data-testid="preview-meta-summary"]')?.textContent).toContain(
      'Draft score',
    );

    renderCard('vocals', '', 0);
    expect(container.querySelector('[data-testid="preview-meta-summary"]')?.textContent).toContain(
      'Draft score',
    );

    renderCard('guitar-6', '', 0);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="preview-meta-summary"]')?.textContent).toContain(
      'Draft tab',
    );
    expect(container.querySelector('[data-testid="preview-engraver-loading"]')?.textContent).toContain(
      'Preparing tab preview...',
    );
  });
});
