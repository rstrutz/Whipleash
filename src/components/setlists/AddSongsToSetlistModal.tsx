import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus, Search, X } from 'lucide-react';
import type { Setlist, Song } from '../../db/schema';
import { addSongsToSetlist } from '../../db/mutations';
import { filterSongs } from '../../utils/songFilter';
import { formatUserError } from '../../utils/errors';
import { useRegisterBlockingModal } from '../../context/OverlayContext';

interface AddSongsToSetlistModalProps {
  open: boolean;
  setlist: Setlist;
  songs: Song[];
  onClose: () => void;
}

export function AddSongsToSetlistModal({
  open,
  setlist,
  songs,
  onClose,
}: AddSongsToSetlistModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [sessionAddedCount, setSessionAddedCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useRegisterBlockingModal('add-songs-setlist-modal', open, onClose);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setJustAddedId(null);
    setSessionAddedCount(0);
    setErrorMsg(null);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const countInSetlist = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of setlist.items) {
      if (item.type === 'song') {
        map.set(item.songId, (map.get(item.songId) ?? 0) + 1);
      }
    }
    return map;
  }, [setlist.items]);

  const matchingSongs = useMemo(
    () =>
      filterSongs(songs, {
        activeFolderId: 'all',
        searchQuery: query,
        selectedTags: [],
        sortBy: 'title',
      }),
    [songs, query],
  );

  if (!open) return null;

  const handleAdd = async (song: Song) => {
    setErrorMsg(null);
    try {
      await addSongsToSetlist(setlist.id, [song.id], { [song.id]: song.title });
      setSessionAddedCount((c) => c + 1);
      setJustAddedId(song.id);
      window.setTimeout(() => {
        setJustAddedId((curr) => (curr === song.id ? null : curr));
      }, 600);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to add song to setlist.'));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-songs-picker-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[82dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#111113] shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-3">
          <div className="min-w-0">
            <h2 id="add-songs-picker-title" className="text-sm font-semibold text-zinc-100">
              Add Songs to “{setlist.name}”
            </h2>
            <p className="text-[11px] text-zinc-400">
              Tap + Add to append songs (songs can be added more than once).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Add Songs picker"
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="shrink-0 border-b border-zinc-800/70 px-4 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, artist, or tags…"
              aria-label="Search songs to add to setlist"
              className="w-full rounded-md border border-zinc-800 bg-[#09090b] py-1.5 pl-8.5 pr-8 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {errorMsg && (
            <p role="alert" className="mt-2 text-xs text-rose-400">
              {errorMsg}
            </p>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-zinc-800/60">
          {matchingSongs.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-zinc-400">
              No matching songs found.
            </div>
          ) : (
            matchingSongs.map((song) => {
              const existingCount = countInSetlist.get(song.id) ?? 0;
              const recentlyAdded = justAddedId === song.id;

              return (
                <div
                  key={song.id}
                  className="flex min-h-[48px] items-center justify-between gap-2 px-4 py-2 hover:bg-[#18181b]/70"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium text-zinc-100">
                        {song.title}
                      </span>
                      {song.metadata.artist && (
                        <span className="truncate text-xs text-zinc-400">
                          · {song.metadata.artist}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {song.metadata.tuning && (
                        <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                          {song.metadata.tuning}
                        </span>
                      )}
                      {song.tags.map((tag) => (
                        <span
                          key={tag.toLowerCase()}
                          className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-400"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {existingCount > 0 && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300 tabular-nums ring-1 ring-amber-500/30">
                        ×{existingCount}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleAdd(song)}
                      aria-label={`Add ${song.title} to setlist`}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                        recentlyAdded
                          ? 'bg-emerald-500 text-zinc-950'
                          : 'bg-[#18181b] text-zinc-100 ring-1 ring-zinc-700 hover:bg-amber-500 hover:text-zinc-950 hover:ring-amber-500'
                      }`}
                    >
                      {recentlyAdded ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          <span>Added</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5" />
                          <span>Add</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800/80 bg-[#0d0d10] px-4 py-2.5">
          <span className="text-xs text-zinc-400 tabular-nums">
            {sessionAddedCount > 0
              ? `Added ${sessionAddedCount} ${sessionAddedCount === 1 ? 'song' : 'songs'}`
              : `${matchingSongs.length} available`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
