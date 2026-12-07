import { useState, type FormEvent } from 'react';
import { Check, ListMusic, Plus } from 'lucide-react';
import { useSetlists } from '../../db/hooks';
import { addSongsToSetlist, createSetlist } from '../../db/mutations';
import type { Setlist, Song } from '../../db/schema';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';

interface AddSongToSetlistModalProps {
  song: Song;
  onClose: () => void;
  onAdded?: (setlistName: string) => void;
}

/**
 * Lazy-mounted picker modal for adding a Song (from Library SongRow or SongPage)
 * to any existing or newly created Setlist.
 * Guardrail #6: `useSetlists()` executes ONLY while this modal is mounted/open.
 */
export function AddSongToSetlistModal({
  song,
  onClose,
  onAdded,
}: AddSongToSetlistModalProps) {
  const setlists = useSetlists();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Record<string, number>>({});

  const handleAddToExisting = async (setlist: Setlist) => {
    if (busyId) return;
    setBusyId(setlist.id);
    setErrorMsg(null);
    try {
      await addSongsToSetlist(setlist.id, [song.id], { [song.id]: song.title });
      setAddedIds((prev) => ({ ...prev, [setlist.id]: (prev[setlist.id] ?? 0) + 1 }));
      onAdded?.(setlist.name);
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to add song to setlist.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateAndAdd = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || busyId) return;
    setBusyId('__new__');
    setErrorMsg(null);
    try {
      const created = await createSetlist({ name: trimmed });
      await addSongsToSetlist(created.id, [song.id], { [song.id]: song.title });
      onAdded?.(created.name);
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to create setlist.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Add “${song.title}” to Setlist`}
      description="Songs can be added to a setlist more than once."
      size="sm"
      mobileSheet
      modalId="add-song-to-setlist-modal"
      testId="add-song-to-setlist-modal"
    >
      <div className="space-y-3">
        {errorMsg && (
          <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger">
            {errorMsg}
          </p>
        )}

        {setlists === undefined ? (
          <p className="py-4 text-center text-xs text-ink-secondary">Loading setlists…</p>
        ) : setlists.length === 0 ? (
          <p className="py-2 text-center text-xs text-ink-secondary">
            No setlists yet. Create one below to add this song right away.
          </p>
        ) : (
          <div className="space-y-1.5">
            {setlists.map((sl) => {
              const occurrences = sl.items.filter(
                (i) => i.type === 'song' && i.songId === song.id,
              ).length;
              const songTotal = sl.items.filter((i) => i.type === 'song').length;
              const justAdded = (addedIds[sl.id] ?? 0) > 0;

              return (
                <button
                  key={sl.id}
                  type="button"
                  disabled={busyId !== null}
                  data-testid={`add-to-setlist-opt-${sl.id}`}
                  onClick={() => void handleAddToExisting(sl)}
                  className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-50"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ListMusic className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span className="truncate">{sl.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                    {occurrences > 0 && (
                      <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent ring-1 ring-accent-border">
                        ×{occurrences}
                      </span>
                    )}
                    <span className="text-[11px] text-ink-secondary">
                      {songTotal} {songTotal === 1 ? 'song' : 'songs'}
                    </span>
                    {justAdded && <Check className="h-3.5 w-3.5 text-success" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="border-t border-border-subtle pt-2.5">
          {creating || (setlists && setlists.length === 0) ? (
            <form onSubmit={(e) => void handleCreateAndAdd(e)} className="space-y-2">
              <label
                htmlFor="quick-new-setlist-name"
                className="block text-[11px] font-semibold uppercase tracking-wider text-ink-secondary"
              >
                New Setlist Name
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="quick-new-setlist-name"
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Saturday Club Gig"
                  className="min-h-[44px] min-w-0 flex-1 rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base md:min-h-[32px]"
                />
                <button
                  type="submit"
                  disabled={!newName.trim() || busyId !== null}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-45 md:min-h-[32px]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create &amp; Add</span>
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-strong bg-canvas px-3 py-2 text-xs font-medium text-ink-secondary transition-colors hover:border-accent hover:text-accent md:min-h-[36px]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create New Setlist &amp; Add</span>
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
