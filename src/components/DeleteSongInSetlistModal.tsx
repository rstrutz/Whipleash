import { useState } from 'react';
import { AlertTriangle, ListMusic, Trash2 } from 'lucide-react';
import type { Setlist, Song } from '../db/schema';
import { deleteSongWithSetlistChoice } from '../db/mutations';
import { formatUserError } from '../utils/errors';
import { Modal } from './ui/Modal';

interface DeleteSongInSetlistModalProps {
  open: boolean;
  song: Song;
  affectedSetlists: Setlist[];
  onClose: () => void;
  onDeleted: () => void;
}

export function DeleteSongInSetlistModal({
  open,
  song,
  affectedSetlists,
  onClose,
  onDeleted,
}: DeleteSongInSetlistModalProps) {
  const [busyMode, setBusyMode] = useState<'keep-placeholder' | 'remove-from-setlists' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleChoose = async (mode: 'keep-placeholder' | 'remove-from-setlists') => {
    if (busyMode) return;
    setBusyMode(mode);
    setErrorMsg(null);
    try {
      await deleteSongWithSetlistChoice(song.id, mode);
      onDeleted();
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to move song to Bin.'));
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Delete “${song.title}”?`}
      description={`This song is currently used in ${affectedSetlists.length} ${
        affectedSetlists.length === 1 ? 'setlist' : 'setlists'
      }. Choose how to handle those setlist entries before moving it to the Bin.`}
      size="sm"
      mobileSheet
      modalId="delete-song-in-setlist-modal"
      testId="delete-song-in-setlist-modal"
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={busyMode !== null}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40 md:min-h-[34px]"
          >
            Cancel
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
            <ListMusic className="h-3.5 w-3.5" />
            <span>Affected Setlists</span>
          </div>
          <ul className="mt-1.5 space-y-1 text-xs text-zinc-200">
            {affectedSetlists.map((sl) => (
              <li key={sl.id} className="truncate">
                • {sl.name}
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            data-testid="delete-song-keep-placeholder-btn"
            disabled={busyMode !== null}
            onClick={() => void handleChoose('keep-placeholder')}
            className="flex min-h-[44px] w-full flex-col items-start rounded-lg border border-zinc-700/90 bg-[#18181b] px-3.5 py-2.5 text-left transition-colors hover:border-amber-500/60 hover:bg-zinc-800 disabled:opacity-50"
          >
            <span className="text-xs font-semibold text-zinc-100">
              {busyMode === 'keep-placeholder'
                ? 'Moving to Bin…'
                : 'Keep title placeholder in setlist(s)'}
            </span>
            <span className="mt-0.5 text-[11px] text-zinc-400">
              Preserves “{song.title}” as a deleted slot so your setlist order stays intact.
            </span>
          </button>

          <button
            type="button"
            data-testid="delete-song-remove-setlists-btn"
            disabled={busyMode !== null}
            onClick={() => void handleChoose('remove-from-setlists')}
            className="flex min-h-[44px] w-full flex-col items-start rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-left transition-colors hover:bg-rose-500/20 disabled:opacity-50"
          >
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-200">
              <Trash2 className="h-3.5 w-3.5" />
              <span>
                {busyMode === 'remove-from-setlists'
                  ? 'Removing & moving to Bin…'
                  : 'Remove from setlist(s) completely'}
              </span>
            </span>
            <span className="mt-0.5 text-[11px] text-rose-200/80">
              Strips this song from every affected setlist and moves the song to the Bin.
            </span>
          </button>
        </div>

        {errorMsg && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-red-400">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </p>
        )}
      </div>
    </Modal>
  );
}
