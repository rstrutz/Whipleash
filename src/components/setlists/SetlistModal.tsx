import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Setlist } from '../../db/schema';
import { createSetlist, deleteSetlist, updateSetlist } from '../../db/mutations';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';

interface SetlistModalProps {
  open: boolean;
  setlist: Setlist | null;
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
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(setlist?.name ?? '');
    setSaving(false);
    setErrorMsg(null);
  }, [open, setlist]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;

    setSaving(true);
    setErrorMsg(null);
    try {
      if (setlist) {
        await updateSetlist(setlist.id, { name: trimmed });
        onSaved?.(setlist.id);
      } else {
        const created = await createSetlist({ name: trimmed });
        onSaved?.(created.id);
      }
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to save setlist.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={setlist ? 'Edit Setlist' : 'New Setlist'}
      size="md"
      mobileSheet
      modalId="setlist-modal"
      initialFocusRef={nameRef}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="setlist-modal-form"
            disabled={!name.trim() || saving}
            className="min-h-[44px] rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]"
          >
            {saving ? 'Saving…' : setlist ? 'Save Changes' : 'Create Setlist'}
          </button>
        </div>
      }
    >
      <form id="setlist-modal-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        <div>
          <label
            htmlFor="setlist-name-input"
            className="mb-1 block text-xs font-medium text-ink-primary"
          >
            Setlist Name <span className="text-accent">*</span>
          </label>
          <input
            ref={nameRef}
            id="setlist-name-input"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Friday Gig, Acoustic Set, Rehearsal…"
            className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
          />
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs text-danger">
            {errorMsg}
          </p>
        )}
      </form>
    </Modal>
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setDeleting(false);
    setErrorMsg(null);
  }, [setlist]);

  if (!setlist) return null;

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      await deleteSetlist(setlist.id);
      onDeleted?.(setlist.id);
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to delete setlist.'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Delete setlist “${setlist.name}”?`}
      size="sm"
      mobileSheet
      modalId="delete-setlist-modal"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={deleting}
            className="min-h-[44px] rounded-md bg-danger-bg px-3.5 py-1.5 text-xs font-semibold text-danger-fg transition-colors hover:bg-danger-bg-hover disabled:opacity-50 md:min-h-[32px]"
          >
            {deleting ? 'Deleting…' : 'Delete Setlist'}
          </button>
        </div>
      }
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger">
          <AlertTriangle className="h-4 w-4" />
        </span>
        <div>
          <p className="text-xs leading-relaxed text-ink-secondary">
            Master songs in your Library will{' '}
            <strong className="font-medium text-success">NOT</strong> be deleted. Only this setlist
            arrangement will be removed.
          </p>
          {errorMsg && (
            <p role="alert" className="mt-2 text-xs text-danger">
              {errorMsg}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
