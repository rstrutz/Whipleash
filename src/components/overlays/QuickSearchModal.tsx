import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ListMusic, Search, X } from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { useFolders, useSetlist, useSongs } from '../../db/hooks';
import type { Folder } from '../../db/schema';
import { filterAndSortLibrarySongs } from '../../utils/libraryState';
import { useOverlay, useRegisterBlockingModal } from '../../context/OverlayContext';

export function QuickSearchModal() {
  const navigate = useNavigate();
  const location = useLocation();
  const { quickSearchOpen, closeQuickSearch } = useOverlay();
  const songs = useSongs();
  const folders = useFolders();

  const fromSetlistId = useMemo(
    () => new URLSearchParams(location.search).get('fromSetlist'),
    [location.search],
  );
  const activeSetlist = useSetlist(fromSetlistId ?? undefined);

  const firstItemIdBySongId = useMemo(() => {
    const map = new Map<string, string>();
    if (!activeSetlist) return map;
    for (const item of activeSetlist.items) {
      if (item.type === 'song' && !map.has(item.songId)) {
        map.set(item.songId, item.id);
      }
    }
    return map;
  }, [activeSetlist]);

  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);
  const previousActiveRef = useRef<HTMLElement | null>(null);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Register on Layer 1 of centralized Esc stack (closes on 1st Esc even while input is focused)
  useRegisterBlockingModal('quick-search-modal', quickSearchOpen, closeQuickSearch);

  useEffect(() => {
    if (!quickSearchOpen) return;
    previousActiveRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setSelectedIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(raf);
      const prev = previousActiveRef.current;
      previousActiveRef.current = null;
      if (prev && prev.isConnected) {
        try {
          prev.focus({ preventScroll: true });
        } catch {
          prev.focus();
        }
      }
    };
  }, [quickSearchOpen]);

  const folderMap = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const results = useMemo(() => {
    if (!songs) return [];
    return filterAndSortLibrarySongs(songs, {
      activeFolderId: 'all',
      searchQuery: query,
      selectedTags: [],
      status: 'all',
      sort: 'titleAsc',
    }).slice(0, 30);
  }, [songs, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const activeNode = optionRefs.current[selectedIndex];
    if (activeNode && typeof activeNode.scrollIntoView === 'function') {
      activeNode.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  if (!quickSearchOpen) return null;

  const activeDescendantId =
    results[selectedIndex] ? `${listboxId}-opt-${selectedIndex}` : undefined;

  const openSong = (songId: string) => {
    closeQuickSearch();
    if (fromSetlistId) {
      const firstMatchItemId = firstItemIdBySongId.get(songId);
      const queryStr = firstMatchItemId
        ? `?fromSetlist=${encodeURIComponent(fromSetlistId)}&item=${encodeURIComponent(firstMatchItemId)}`
        : `?fromSetlist=${encodeURIComponent(fromSetlistId)}`;
      navigate(`/songs/${songId}${queryStr}`);
      return;
    }
    navigate(`/songs/${songId}`);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % results.length);
    } else if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      setSelectedIndex((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === 'Enter' && results[selectedIndex]) {
      e.preventDefault();
      openSong(results[selectedIndex].id);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick Search"
      data-testid="quick-search-overlay"
      onClick={closeQuickSearch}
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim px-4 pt-[12dvh]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="modal-panel-enter flex max-h-[70dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface-1 text-ink-primary shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={results.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={activeDescendantId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Quick Search songs by title, artist, or tags…"
            aria-label="Quick Search songs"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none max-md:text-base [&::-webkit-search-cancel-button]:hidden"
          />
          <button
            type="button"
            onClick={closeQuickSearch}
            aria-label="Close Quick Search"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
          {results.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-ink-secondary">
              No songs match “{query}”. Search checks title, artist, and tags only.
            </div>
          ) : (
            <ul id={listboxId} role="listbox" aria-label="Matching songs">
              {results.map((song, idx) => {
                const active = idx === selectedIndex;
                const folder = song.folderId ? folderMap.get(song.folderId) : undefined;
                return (
                  <li
                    key={song.id}
                    id={`${listboxId}-opt-${idx}`}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={active}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => openSong(song.id)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors ${
                        active
                          ? 'bg-accent-soft text-ink-primary'
                          : 'text-ink-primary hover:bg-surface-2'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{song.title}</span>
                          {song.metadata.artist && (
                            <span className="truncate text-xs text-ink-secondary">
                              · {song.metadata.artist}
                            </span>
                          )}
                        </div>
                        {song.tags.length > 0 && (
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {song.tags.map((tag) => (
                              <span
                                key={tag.toLowerCase()}
                                className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-secondary"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {fromSetlistId && firstItemIdBySongId.has(song.id) && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent ring-1 ring-accent-border">
                            <ListMusic className="h-2.5 w-2.5" />
                            <span>In set</span>
                          </span>
                        )}
                        {song.metadata.tuning && (
                          <span className="rounded-md bg-canvas px-1.5 py-0.5 text-[11px] text-ink-secondary ring-1 ring-border-subtle">
                            {song.metadata.tuning}
                          </span>
                        )}
                        {folder ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-canvas px-1.5 py-0.5 text-[11px] text-ink-secondary ring-1 ring-border-subtle">
                            <FolderIconGlyph
                              icon={folder.icon}
                              color={folder.color}
                              className={`h-2.5 w-2.5 ${folder.color ? '' : 'text-accent'}`}
                            />
                            <span className="max-w-[70px] truncate">{folder.name}</span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-ink-muted">Unfiled</span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-border-subtle bg-inset px-3.5 py-1.5 text-[11px] text-ink-secondary">
          <span>↑↓ Navigate · Enter Open</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  );
}
