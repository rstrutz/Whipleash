// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Folder, Song } from '../../db/schema';
import type { ItunesTrackCandidate, LrclibLyricsCandidate } from '../../utils/intake/onlineAutoFill';
import { isTemplateLookupPending, readTemplateLookupPending } from '../../utils/templateLookupPending';
import { OverlayProvider } from '../../context/OverlayContext';
import { MusicPrefsProvider } from '../../context/MusicPrefsContext';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

let mockIsNewSongOpen = true;
let mockInitialMode: 'blank' | 'template' = 'blank';
let mockActiveFolderId: 'all' | 'unfiled' | string = 'all';
const mockCloseNewSongModal = vi.fn(() => {
  mockIsNewSongOpen = false;
});

vi.mock('../../context/LibraryFilterContext', () => ({
  useLibraryFilter: () => ({
    isNewSongOpen: mockIsNewSongOpen,
    newSongInitialMode: mockInitialMode,
    activeFolderId: mockActiveFolderId,
    closeNewSongModal: mockCloseNewSongModal,
  }),
}));

let mockFolders: Folder[] = [];
const mockUseSongs = vi.fn(() => [] as Song[]);
vi.mock('../../db/hooks', () => ({
  useFolders: () => mockFolders,
  useSongs: () => mockUseSongs(),
  useAllTags: () => [],
}));

let mockOnline = true;
vi.mock('../../hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => mockOnline,
}));

const mockCreateSong = vi.fn();
const mockSetSongCover = vi.fn();
const mockSetSongProcessedCover = vi.fn();
vi.mock('../../db/mutations', () => ({
  createSong: (...args: unknown[]) => mockCreateSong(...args),
  setSongCover: (...args: unknown[]) => mockSetSongCover(...args),
  setSongProcessedCover: (...args: unknown[]) => mockSetSongProcessedCover(...args),
}));

const mockSearchItunesTracks = vi.fn();
const mockSearchLrclibLyrics = vi.fn();
const mockFetchAndDownscaleRemoteCover = vi.fn();
const mockAnalyzePreviewAudioUrl = vi.fn();
vi.mock('../../utils/intake/onlineAutoFill', async () => {
  const actual = await vi.importActual<typeof import('../../utils/intake/onlineAutoFill')>(
    '../../utils/intake/onlineAutoFill',
  );
  return {
    ...actual,
    searchItunesTracks: (...args: unknown[]) => mockSearchItunesTracks(...args),
    searchLrclibLyrics: (...args: unknown[]) => mockSearchLrclibLyrics(...args),
    fetchAndDownscaleRemoteCover: (...args: unknown[]) => mockFetchAndDownscaleRemoteCover(...args),
    analyzePreviewAudioUrl: (...args: unknown[]) => mockAnalyzePreviewAudioUrl(...args),
  };
});

import { NewSongModal } from './NewSongModal';

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeCandidate(overrides: Partial<ItunesTrackCandidate> = {}): ItunesTrackCandidate {
  return {
    id: 'track-1',
    trackName: 'Smells Like Teen Spirit',
    artistName: 'Nirvana',
    duration: '5:01',
    artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/cover/300x300bb.jpg',
    previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    ...overrides,
  };
}

describe('NewSongModal (Phase 2.4-2 Song Info Template Search)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let nextSongCounter = 1;

  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    vi.useFakeTimers();
    mockIsNewSongOpen = true;
    mockInitialMode = 'blank';
    mockActiveFolderId = 'all';
    mockFolders = [];
    mockOnline = true;
    nextSongCounter = 1;

    mockNavigate.mockReset();
    mockCloseNewSongModal.mockClear();
    mockUseSongs.mockClear();
    mockCreateSong.mockReset().mockImplementation(async (input: Record<string, unknown>) => ({
      id: `created-song-${nextSongCounter++}`,
      ...input,
    }));
    mockSetSongCover.mockReset().mockResolvedValue(undefined);
    mockSetSongProcessedCover.mockReset().mockResolvedValue(undefined);
    mockSearchItunesTracks.mockReset().mockResolvedValue([]);
    mockSearchLrclibLyrics.mockReset().mockResolvedValue([]);
    mockFetchAndDownscaleRemoteCover.mockReset().mockResolvedValue({
      data: new Blob(['img'], { type: 'image/jpeg' }),
      mimeType: 'image/jpeg',
      size: 1234,
      fileName: 'cover.jpg',
    });
    mockAnalyzePreviewAudioUrl.mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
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

  function mountModal() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <MemoryRouter>
          <OverlayProvider>
            <MusicPrefsProvider>
              <NewSongModal />
            </MusicPrefsProvider>
          </OverlayProvider>
        </MemoryRouter>,
      );
    });
  }

  it('holds zero useSongs() live queries while closed (Guardrail #6) and in Search template mode', () => {
    mockIsNewSongOpen = false;
    mountModal();
    expect(container!.querySelector('[data-testid="new-song-modal"]')).toBeNull();
    expect(mockUseSongs).not.toHaveBeenCalled();

    // Even when opened directly on Search template, useSongs() is still not subscribed
    mockIsNewSongOpen = true;
    mockInitialMode = 'template';
    act(() => {
      root?.render(
        <MemoryRouter>
          <OverlayProvider>
            <MusicPrefsProvider>
              <NewSongModal />
            </MusicPrefsProvider>
          </OverlayProvider>
        </MemoryRouter>,
      );
    });
    expect(container!.querySelector('[data-testid="new-song-modal"]')).not.toBeNull();
    expect(mockUseSongs).not.toHaveBeenCalled();
  });

  it('switches cleanly between Blank song default and Search template direct open', () => {
    mockInitialMode = 'blank';
    mountModal();

    expect(
      container!.querySelector('[data-testid="new-song-mode-blank"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    expect(container!.querySelector('#new-song-title')).not.toBeNull();

    // Switch to Search template
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="new-song-mode-template"]')?.click();
    });
    expect(
      container!
        .querySelector('[data-testid="new-song-mode-template"]')
        ?.getAttribute('aria-selected'),
    ).toBe('true');
    expect(container!.querySelector('[data-testid="template-search-input"]')).not.toBeNull();
  });

  it('shows offline plain notice in Search template with Blank song 1 tap away', () => {
    mockInitialMode = 'template';
    mockOnline = false;
    mountModal();

    expect(container!.querySelector('[data-testid="template-search-offline"]')?.textContent).toBe(
      'Song search needs an internet connection.',
    );
    expect(container!.querySelector('[data-testid="template-search-input"]')).toBeNull();

    // 1 tap back to Blank song works offline
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="new-song-mode-blank"]')?.click();
    });
    expect(container!.querySelector('#new-song-title')).not.toBeNull();
  });

  it('debounces search, shows one neutral skeleton while loading, renders empty state, and never fetches covers on search rows', async () => {
    mockInitialMode = 'template';
    let resolveSearch!: (val: ItunesTrackCandidate[]) => void;
    mockSearchItunesTracks.mockImplementationOnce(
      () =>
        new Promise<ItunesTrackCandidate[]>((resolve) => {
          resolveSearch = resolve;
        }),
    );

    mountModal();
    const input = container!.querySelector<HTMLInputElement>('[data-testid="template-search-input"]')!;

    act(() => {
      setInputValue(input, 'nirvana');
    });
    // Debounce has not fired yet
    expect(mockSearchItunesTracks).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    expect(mockSearchItunesTracks).toHaveBeenCalledTimes(1);
    expect(container!.querySelector('[data-testid="template-search-skeleton"]')).not.toBeNull();

    await act(async () => {
      resolveSearch([]);
      await Promise.resolve();
    });

    expect(container!.querySelector('[data-testid="template-search-skeleton"]')).toBeNull();
    expect(container!.querySelector('[data-testid="template-search-empty"]')?.textContent).toBe(
      'No matching songs found.',
    );
    expect(mockFetchAndDownscaleRemoteCover).not.toHaveBeenCalled();
  });

  it('runs inline Confirm step with Back to results, conditional Include lyrics, non-blocking BPM/Key, cover strictly on Create song, and templateLookupPending mark', async () => {
    mockInitialMode = 'template';
    const cand = makeCandidate();
    mockSearchItunesTracks.mockResolvedValue([cand]);

    const lyricsCandidate: LrclibLyricsCandidate = {
      id: 'lrc-1',
      trackName: 'Smells Like Teen Spirit',
      artistName: 'Nirvana',
      plainLyrics: 'Load up on guns\nBring your friends',
    };
    mockSearchLrclibLyrics.mockResolvedValue([lyricsCandidate]);

    let resolvePreview!: (val: { bpm?: number; key?: string } | null) => void;
    mockAnalyzePreviewAudioUrl.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
    );

    mountModal();
    const input = container!.querySelector<HTMLInputElement>('[data-testid="template-search-input"]')!;
    act(() => {
      setInputValue(input, 'smells like teen spirit');
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    const row = container!.querySelector<HTMLButtonElement>('[data-testid="template-search-row"]')!;
    expect(row.textContent).toContain('Smells Like Teen Spirit');
    expect(row.textContent).toContain('Nirvana');
    expect(row.textContent).toContain('5:01');
    // Zero cover fetches on search results
    expect(mockFetchAndDownscaleRemoteCover).not.toHaveBeenCalled();

    // Select row -> inline swap to Confirm step
    await act(async () => {
      row.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container!.querySelector('[data-testid="template-confirm-form"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="template-back-btn"]')?.textContent).toBe(
      '‹ Back to results',
    );
    // Cover STILL not downloaded on selection (only on Create song!)
    expect(mockFetchAndDownscaleRemoteCover).not.toHaveBeenCalled();

    // Include lyrics appears and defaults to checked
    const lyricsCheckbox = container!.querySelector<HTMLInputElement>(
      '[data-testid="template-include-lyrics-checkbox"]',
    );
    expect(lyricsCheckbox).not.toBeNull();
    expect(lyricsCheckbox?.checked).toBe(true);

    // Background preview BPM/Key arrives silently and pre-fills inputs
    await act(async () => {
      resolvePreview({ bpm: 117, key: 'Fm' });
      await Promise.resolve();
    });
    expect(container!.querySelector<HTMLInputElement>('#template-song-bpm')?.value).toBe('117');
    expect(container!.querySelector<HTMLInputElement>('#template-song-key')?.value).toBe('Fm');

    // Back to results restores search step cleanly
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="template-back-btn"]')?.click();
    });
    expect(container!.querySelector('[data-testid="template-search-results"]')).not.toBeNull();

    // Re-select and commit IMMEDIATELY while preview analysis is still pending (never blocks Create song)
    mockAnalyzePreviewAudioUrl.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="template-search-row"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const submitBtn = container!.querySelector<HTMLButtonElement>(
      '[data-testid="new-song-submit-btn"]',
    )!;
    expect(submitBtn.textContent).toContain('Create song');

    await act(async () => {
      container!
        .querySelector<HTMLFormElement>('#template-song-form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCreateSong).toHaveBeenCalledTimes(1);
    const createdArg = mockCreateSong.mock.calls[0][0] as {
      title: string;
      metadata: { artist?: string; duration?: string };
      blocks?: Array<{ type: string; content?: string }>;
    };
    expect(createdArg.title).toBe('Smells Like Teen Spirit');
    expect(createdArg.metadata.artist).toBe('Nirvana');
    expect(createdArg.metadata.duration).toBe('5:01');
    expect(createdArg.blocks).toHaveLength(1);
    expect(createdArg.blocks?.[0].type).toBe('lyrics');
    expect(createdArg.blocks?.[0].content).toBe('Load up on guns\nBring your friends');

    // Cover fetched and saved strictly on Create song
    expect(mockFetchAndDownscaleRemoteCover).toHaveBeenCalledTimes(1);
    expect(mockFetchAndDownscaleRemoteCover).toHaveBeenCalledWith(cand.artworkUrl);
    expect(mockSetSongProcessedCover).toHaveBeenCalledTimes(1);

    // Pending lookup marked for template-created song
    expect(isTemplateLookupPending('created-song-1')).toBe(true);
    expect(mockNavigate).toHaveBeenCalledWith('/songs/created-song-1');
  });

  it('omits Include lyrics checkbox completely when no lyrics are found', async () => {
    mockInitialMode = 'template';
    mockSearchItunesTracks.mockResolvedValue([makeCandidate({ previewUrl: undefined })]);
    mockSearchLrclibLyrics.mockResolvedValue([]);

    mountModal();
    const input = container!.querySelector<HTMLInputElement>('[data-testid="template-search-input"]')!;
    act(() => {
      setInputValue(input, 'instrumental');
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="template-search-row"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container!.querySelector('[data-testid="template-include-lyrics-checkbox"]')).toBeNull();
  });

  it('populates Folder defaultBlueprint Lyrics block in-place without duplicating Lyrics blocks', async () => {
    mockInitialMode = 'template';
    mockFolders = [
      {
        id: 'folder-band',
        name: 'Cover Band',
        sortOrder: 0,
        icon: 'folder',
        localDirty: 0,
        updatedAt: 1000,
        deletedAt: null,
        defaultBlueprint: {
          blockTypes: ['chords', 'lyrics', 'notes'],
          tuning: 'Eb Standard',
          timeSignature: '4/4',
        },
      },
    ];
    mockSearchItunesTracks.mockResolvedValue([makeCandidate({ artworkUrl: undefined, previewUrl: undefined })]);
    mockSearchLrclibLyrics.mockResolvedValue([
      {
        id: 'lrc-2',
        trackName: 'Smells Like Teen Spirit',
        artistName: 'Nirvana',
        plainLyrics: 'Hello, hello, hello',
      },
    ]);

    mountModal();
    const input = container!.querySelector<HTMLInputElement>('[data-testid="template-search-input"]')!;
    act(() => {
      setInputValue(input, 'nirvana');
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="template-search-row"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Pick folder with blueprint containing lyrics
    const folderSelect = container!.querySelector<HTMLSelectElement>('#template-song-folder')!;
    act(() => {
      setSelectValue(folderSelect, 'folder-band');
    });

    await act(async () => {
      container!
        .querySelector<HTMLFormElement>('#template-song-form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const createdArg = mockCreateSong.mock.calls[0][0] as {
      folderId: string | null;
      blocks?: Array<{ type: string; content?: string }>;
      metadata: { tuning?: string; timeSignature?: string };
    };
    expect(createdArg.folderId).toBe('folder-band');
    expect(createdArg.metadata.tuning).toBe('Eb Standard');
    expect(createdArg.metadata.timeSignature).toBe('4/4');
    // Exactly 3 blocks (chords, lyrics, notes) -> zero duplicate lyrics block!
    expect(createdArg.blocks?.map((b) => b.type)).toEqual(['chords', 'lyrics', 'notes']);
    expect(createdArg.blocks?.filter((b) => b.type === 'lyrics')).toHaveLength(1);
    expect(createdArg.blocks?.[1].content).toBe('Hello, hello, hello');
  });

  it('never marks whipleash:templateLookupPending when creating from Blank song mode', async () => {
    mockInitialMode = 'blank';
    mountModal();

    const titleInput = container!.querySelector<HTMLInputElement>('#new-song-title')!;
    act(() => {
      setInputValue(titleInput, 'My Original Song');
    });

    await act(async () => {
      container!
        .querySelector<HTMLFormElement>('#new-song-form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCreateSong).toHaveBeenCalledTimes(1);
    expect(readTemplateLookupPending()).toEqual([]);
    expect(isTemplateLookupPending('created-song-1')).toBe(false);
  });
});
