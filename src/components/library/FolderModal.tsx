import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { FOLDER_ICON_OPTIONS, type Folder } from '../../db/schema';
import { createFolder, deleteFolder, updateFolder } from '../../db/mutations';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';

interface FolderModalProps {
  open: boolean;
  folder: Folder | null;
  onClose: () => void;
  onSaved?: (folderId: string) => void;
}

export function FolderModal({ open, folder, onClose, onSaved }: FolderModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<string>(FOLDER_ICON_OPTIONS[0].id);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(folder?.name ?? '');
    setIcon(folder?.icon ?? FOLDER_ICON_OPTIONS[0].id);
    setSaving(false);
    setErrorMsg(null);
  }, [open, folder]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;

    setSaving(true);
    setErrorMsg(null);
    try {
      if (folder) {
        await updateFolder(folder.id, { name: trimmed, icon });
        onSaved?.(folder.id);
      } else {
        const created = await createFolder({ name: trimmed, icon });
        onSaved?.(created.id);
      }
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to save folder.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={folder ? 'Edit Folder' : 'New Folder'}
      size="sm"
      mobileSheet
      modalId="folder-modal"
      initialFocusRef={inputRef}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 md:min-h-[34px]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="folder-modal-form"
            disabled={!name.trim() || saving}
            className="min-h-[44px] rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[34px]"
          >
            {saving ? 'Saving…' : folder ? 'Save Changes' : 'Create Folder'}
          </button>
        </div>
      }
    >
      <form id="folder-modal-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div>
          <label
            htmlFor="folder-name-input"
            className="mb-1.5 block text-xs font-medium text-zinc-400"
          >
            Folder Name
          </label>
          <input
            ref={inputRef}
            id="folder-name-input"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Band, Covers, Acoustic…"
            className="w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
          />
        </div>

        <div>
          <span className="mb-2 block text-xs font-medium text-zinc-400">Icon</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {FOLDER_ICON_OPTIONS.map((option) => {
              const selected = icon === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setIcon(option.id)}
                  aria-pressed={selected}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/60'
                      : 'bg-[#18181b] text-zinc-400 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs text-red-400">
            {errorMsg}
          </p>
        )}
      </form>
    </Modal>
  );
}

interface DeleteFolderModalProps {
  folder: Folder | null;
  songCount: number;
  onClose: () => void;
  onDeleted?: (folderId: string) => void;
}

export function DeleteFolderModal({
  folder,
  songCount,
  onClose,
  onDeleted,
}: DeleteFolderModalProps) {
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setErrorMsg(null);
    setDeleting(false);
  }, [folder]);

  if (!folder) return null;

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      await deleteFolder(folder.id);
      onDeleted?.(folder.id);
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to delete folder.'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Delete folder “${folder.name}”?`}
      size="sm"
      mobileSheet
      modalId="delete-folder-modal"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 md:min-h-[34px]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={deleting}
            className="min-h-[44px] rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50 md:min-h-[34px]"
          >
            {deleting ? 'Moving to Bin…' : 'Move Folder to Bin'}
          </button>
        </div>
      }
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
          <AlertTriangle className="h-4 w-4" />
        </span>
        <div className="text-xs leading-relaxed text-zinc-400">
          {songCount === 0 ? (
            <p>This empty folder will be moved to the Bin and can be restored later.</p>
          ) : (
            <p>
              <strong className="font-medium text-zinc-200">
                {songCount} {songCount === 1 ? 'song' : 'songs'}
              </strong>{' '}
              in this folder will <strong className="font-medium text-emerald-400">NOT</strong> be
              deleted. They will stay safe in <strong className="text-zinc-200">All Songs</strong>{' '}
              as <strong className="text-zinc-200">Unfiled</strong>, and will automatically
              re-attach if you restore this folder from the Bin.
            </p>
          )}
          {errorMsg && (
            <p role="alert" className="mt-2 text-xs text-red-400">
              {errorMsg}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
