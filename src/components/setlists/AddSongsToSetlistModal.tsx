import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus, Search, X } from 'lucide-react';
import { useSongs } from '../../db/hooks';
import type { Setlist, Song } from '../../db/schema';
import { addSongsToSetlist } from '../../db/mutations';
import { filterAndSortLibrarySongs } from '../../utils/libraryState';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';

interface AddSongsToSetlistModalProps {
  open: boolean;
  setlist: Setlist;
  onClose: () => void;
}

/**
 * Guardrail #6: `useSongs()` subscribes ONLY while this modal is mounted/open.
 */
function AddSongsToSetlistModalContent({
  setlist,
  onClose,
}: {
  setlist: Setlist;
  onClose: () => void;
}) {
  const songs = useSongs();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [sessionAddedCount, setSessionAddedCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setQuery('');
    setJustAddedId(null);
    setSessionAddedCount(0);
    setErrorMsg(null);
  }, [setlist.id]);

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
      filterAndSortLibrarySongs(songs ?? [], {
        activeFolderId: 'all',
        searchQuery: query,
        selectedTags: [],
        status: 'all',
        sort: 'titleAsc',
      }),
    [songs, query],
  );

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
    <Modal
      open
      onClose={onClose}
      title={`Add Songs to “${setlist.name}”`}
      description="Tap + Add to append songs (songs can be added more than once)."
      size="lg"
      mobileSheet
      modalId="add-songs-setlist-modal"
      initialFocusRef={inputRef}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-secondary tabular-nums">
            {sessionAddedCount > 0
              ? `Added ${sessionAddedCount} ${sessionAddedCount === 1 ? 'song' : 'songs'}`
              : `${matchingSongs.length} available`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px]"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title, artist, or tags…"
            aria-label="Search songs to add to setlist"
            className="w-full rounded-md border border-border-subtle bg-canvas py-1.5 pl-9 pr-8 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs text-danger">
            {errorMsg}
          </p>
        )}

        <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
          {songs === undefined ? (
            <div className="px-4 py-8 text-center text-xs text-ink-secondary">
              Loading library songs…
            </div>
          ) : matchingSongs.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-ink-secondary">
              No matching songs found.
            </div>
          ) : (
            matchingSongs.map((song) => {
              const existingCount = countInSetlist.get(song.id) ?? 0;
              const recentlyAdded = justAddedId === song.id;

              return (
                <div
                  key={song.id}
                  className="flex min-h-[48px] items-center justify-between gap-2 px-3 py-2 hover:bg-surface-1"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-ink-primary">
                        {song.title}
                      </span>
                      {song.metadata.artist && (
                        <span className="truncate text-xs text-ink-secondary">
                          · {song.metadata.artist}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {song.metadata.tuning && (
                        <span className="rounded-md bg-surface-1 px-1.5 py-0.5 text-[11px] text-ink-secondary ring-1 ring-border-subtle">
                          {song.metadata.tuning}
                        </span>
                      )}
                      {song.tags.map((tag) => (
                        <span
                          key={tag.toLowerCase()}
                          className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-secondary"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {existingCount > 0 && (
                      <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent tabular-nums ring-1 ring-accent-border">
                        ×{existingCount}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleAdd(song)}
                      aria-label={`Add ${song.title} to setlist`}
                      className={`inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors md:min-h-[32px] ${
                        recentlyAdded
                          ? 'bg-success-bg text-success-fg'
                          : 'bg-surface-2 text-ink-primary ring-1 ring-border-strong/70 hover:bg-accent-bg hover:text-accent-fg hover:ring-transparent'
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
      </div>
    </Modal>
  );
}

export function AddSongsToSetlistModal({
  open,
  setlist,
  onClose,
}: AddSongsToSetlistModalProps) {
  if (!open) return null;
  return <AddSongsToSetlistModalContent setlist={setlist} onClose={onClose} />;
}
