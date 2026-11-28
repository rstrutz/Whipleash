import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import { useFolders, useSongs } from '../../db/hooks';
import type { Folder } from '../../db/schema';
import { filterSongs } from '../../utils/songFilter';
import { useOverlay } from '../../context/OverlayContext';

export function QuickSearchModal() {
  const navigate = useNavigate();
  const { quickSearchOpen, closeQuickSearch } = useOverlay();
  const songs = useSongs();
  const folders = useFolders();

  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!quickSearchOpen) return;
    setQuery('');
    setSelectedIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [quickSearchOpen]);

  const folderMap = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const results = useMemo(() => {
    if (!songs) return [];
    return filterSongs(songs, {
      activeFolderId: 'all',
      searchQuery: query,
      selectedTags: [],
      sortBy: 'title',
    }).slice(0, 30);
  }, [songs, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!quickSearchOpen) return null;

  const openSong = (songId: string) => {
    closeQuickSearch();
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
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[12dvh] backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[70dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#111113] shadow-2xl"
      >
        {/* Search Input Header */}
        <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800/80 px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-amber-400" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Quick Search songs by title, artist, or tags…"
            aria-label="Quick Search songs"
            className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none max-md:text-base [&::-webkit-search-cancel-button]:hidden"
          />
          <button
            type="button"
            onClick={closeQuickSearch}
            aria-label="Close Quick Search"
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results */}
        <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
          {results.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-500">
              No songs match “{query}”. Search checks title, artist, and tags only.
            </div>
          ) : (
            <ul role="listbox" aria-label="Matching songs">
              {results.map((song, idx) => {
                const active = idx === selectedIndex;
                const folder = song.folderId ? folderMap.get(song.folderId) : undefined;
                return (
                  <li key={song.id} role="option" aria-selected={active}>
                    <button
                      type="button"
                      onClick={() => openSong(song.id)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors ${
                        active ? 'bg-amber-500/15 text-zinc-50' : 'text-zinc-200 hover:bg-[#18181b]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13.5px] font-medium">
                            {song.title}
                          </span>
                          {song.metadata.artist && (
                            <span className="truncate text-xs text-zinc-500">
                              · {song.metadata.artist}
                            </span>
                          )}
                        </div>
                        {song.tags.length > 0 && (
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {song.tags.map((tag) => (
                              <span
                                key={tag.toLowerCase()}
                                className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-[10px] text-zinc-400"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {song.metadata.tuning && (
                          <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10.5px] text-zinc-400 ring-1 ring-zinc-800">
                            {song.metadata.tuning}
                          </span>
                        )}
                        {folder ? (
                          <span className="inline-flex items-center gap-1 rounded bg-zinc-900 px-1.5 py-0.5 text-[10.5px] text-zinc-400 ring-1 ring-zinc-800">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: folder.color }}
                            />
                            <span className="max-w-[70px] truncate">{folder.name}</span>
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-zinc-500">Unfiled</span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800/80 bg-[#0d0d10] px-3.5 py-1.5 text-[11px] text-zinc-500">
          <span>↑↓ Navigate · Enter Open</span>
          <span>Esc Blur / Close</span>
        </div>
      </div>
    </div>
  );
}
