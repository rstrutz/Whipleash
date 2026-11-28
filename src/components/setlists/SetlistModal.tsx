import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { Setlist } from '../../db/schema';
import { createSetlist, deleteSetlist, updateSetlist } from '../../db/mutations';
import { useRegisterBlockingModal } from '../../context/OverlayContext';

interface SetlistModalProps {
  open: boolean;
  setlist: Setlist | null; // null = create mode, Setlist = edit mode
  onClose: () => void;
  onSaved?: (setlistId: string) => void;
}

export function SetlistModal({
  open,
  setlist,
  onClose,
  onSaved,
}: SetlistModalProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  useRegisterBlockingModal('setlist-modal', open, onClose);

  useEffect(() => {
    if (!open) return;
    setName(setlist?.name ?? '');
    setDescription(setlist?.description ?? '');
    setSaving(false);
    const raf = window.requestAnimationFrame(() => nameRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open, setlist]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;

    setSaving(true);
    try {
      if (setlist) {
        await updateSetlist(setlist.id, { name: trimmed, description });
        onSaved?.(setlist.id);
      } else {
        const created = await createSetlist({ name: trimmed, description });
        onSaved?.(created.id);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="setlist-modal-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-[#111113] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id="setlist-modal-title" className="text-sm font-semibold text-zinc-100">
            {setlist ? 'Edit Setlist' : 'New Setlist'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="setlist-name-input"
              className="mb-1 block text-xs font-medium text-zinc-300"
            >
              Setlist Name <span className="text-amber-400">*</span>
            </label>
            <input
              ref={nameRef}
              id="setlist-name-input"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Friday Gig, Acoustic Set, Rehearsal…"
              className="w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
            />
          </div>

          <div>
            <label
              htmlFor="setlist-desc-input"
              className="mb-1 block text-xs font-medium text-zinc-400"
            >
              Description <span className="text-zinc-600">(optional)</span>
            </label>
            <textarea
              id="setlist-desc-input"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Venue, date, tuning flow notes…"
              className="w-full resize-none rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!name.trim() || saving}
              className="rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {setlist ? 'Save Changes' : 'Create Setlist'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface DeleteSetlistModalProps {
  setlist: Setlist | null;
  onClose: () => void;
  onDeleted?: (setlistId: string) => void;
}

export function DeleteSetlistModal({
  setlist,
  onClose,
  onDeleted,
}: DeleteSetlistModalProps) {
  const [deleting, setDeleting] = useState(false);

  useRegisterBlockingModal('delete-setlist-modal', Boolean(setlist), onClose);

  if (!setlist) return null;

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteSetlist(setlist.id);
      onDeleted?.(setlist.id);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-setlist-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-xl border border-zinc-800 bg-[#111113] p-5 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div>
            <h2 id="delete-setlist-title" className="text-sm font-semibold text-zinc-100">
              Delete setlist “{setlist.name}”?
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              Master songs in your Library will{' '}
              <strong className="font-medium text-emerald-400">NOT</strong> be deleted. Only
              this setlist arrangement will be removed.
            </p>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={deleting}
            className="rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
          >
            {deleting ? 'Deleting…' : 'Delete Setlist'}
          </button>
        </div>
      </div>
    </div>
  );
}
