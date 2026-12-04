import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, ListMusic, Pencil, Plus, Trash2 } from 'lucide-react';
import { useSetlists, useSongs } from '../db/hooks';
import type { Setlist, Song } from '../db/schema';
import { duplicateSetlist } from '../db/mutations';
import { formatUserError } from '../utils/errors';
import { DeleteSetlistModal, SetlistModal } from '../components/setlists/SetlistModal';

export function SetlistsPage() {
  const navigate = useNavigate();
  const setlists = useSetlists();
  const songs = useSongs();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingSetlist, setEditingSetlist] = useState<Setlist | null>(null);
  const [deletingSetlist, setDeletingSetlist] = useState<Setlist | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const handleDuplicate = async (setlistId: string) => {
    setPageError(null);
    try {
      const copy = await duplicateSetlist(setlistId);
      navigate(`/setlists/${copy.id}`);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to duplicate setlist.'));
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#09090b]">
      <div
        className="shrink-0 border-b border-zinc-800/80 bg-[#111113]/80 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3">
          <div>
            <h1 className="text-sm font-semibold text-zinc-100">Setlists</h1>
            <p className="text-xs text-zinc-400">
              Parallel gig orders referencing master Library songs.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setEditingSetlist(null);
              setModalOpen(true);
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
          >
            <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
            <span>New Setlist</span>
          </button>
        </div>
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6"
        style={{ paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))' }}
      >
        <div className="mx-auto w-full max-w-4xl">
          {pageError && (
            <div
              role="alert"
              className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              {pageError}
            </div>
          )}

          {setlists === undefined ? (
            <div className="flex h-40 items-center justify-center text-xs text-zinc-400">
              Loading setlists…
            </div>
          ) : setlists.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center justify-center px-6 py-16 text-center">
              <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-800 bg-[#111113] text-amber-400">
                <ListMusic className="h-5 w-5" />
              </span>
              <p className="text-sm font-medium text-zinc-200">No setlists yet</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                Create a setlist to arrange songs with set dividers and step through gigs
                using Prev/Next shortcuts.
              </p>
              <button
                type="button"
                onClick={() => {
                  setEditingSetlist(null);
                  setModalOpen(true);
                }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
              >
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                <span>New Setlist</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {setlists.map((setlist) => {
                let songCount = 0;
                let deletedCount = 0;
                let dividerCount = 0;
                for (const item of setlist.items) {
                  if (item.type === 'divider') {
                    dividerCount += 1;
                  } else if (activeSongMap.has(item.songId)) {
                    songCount += 1;
                  } else {
                    deletedCount += 1;
                  }
                }

                return (
                  <div
                    key={setlist.id}
                    onClick={() => navigate(`/setlists/${setlist.id}`)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        navigate(`/setlists/${setlist.id}`);
                      }
                    }}
                    className="group flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-[#111113] px-4 py-3 transition-colors hover:border-zinc-700 hover:bg-[#151519] focus:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-sm font-semibold text-zinc-100 group-hover:text-white">
                          {setlist.name}
                        </h2>
                        <span className="shrink-0 rounded bg-[#18181b] px-1.5 py-0.5 text-[11px] text-zinc-400 tabular-nums ring-1 ring-zinc-800">
                          {songCount} {songCount === 1 ? 'song' : 'songs'}
                        </span>
                        {dividerCount > 0 && (
                          <span className="hidden shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-300/90 tabular-nums ring-1 ring-amber-500/20 sm:inline">
                            {dividerCount} {dividerCount === 1 ? 'section' : 'sections'}
                          </span>
                        )}
                        {deletedCount > 0 && (
                          <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10.5px] text-zinc-400">
                            {deletedCount} deleted
                          </span>
                        )}
                      </div>
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSetlist(setlist);
                          setModalOpen(true);
                        }}
                        aria-label={`Edit setlist ${setlist.name}`}
                        title="Rename setlist"
                        className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDuplicate(setlist.id)}
                        aria-label={`Duplicate setlist ${setlist.name}`}
                        title="Duplicate setlist"
                        className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-amber-300"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingSetlist(setlist)}
                        aria-label={`Delete setlist ${setlist.name}`}
                        title="Delete setlist"
                        className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <SetlistModal
          open
          setlist={editingSetlist}
          onClose={() => setModalOpen(false)}
          onSaved={(id) => {
            if (!editingSetlist) navigate(`/setlists/${id}`);
          }}
        />
      )}

      {deletingSetlist && (
        <DeleteSetlistModal
          setlist={deletingSetlist}
          onClose={() => setDeletingSetlist(null)}
        />
      )}
    </div>
  );
}

export default SetlistsPage;
