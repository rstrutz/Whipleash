import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { FOLDER_COLORS, type Folder } from '../../db/schema';
import { createFolder, deleteFolder, updateFolder } from '../../db/mutations';
import { useRegisterBlockingModal } from '../../context/OverlayContext';

interface FolderModalProps {
  open: boolean;
  folder: Folder | null; // null = create mode, Folder = edit mode
  onClose: () => void;
  onSaved?: (folderId: string) => void;
}

export function FolderModal({ open, folder, onClose, onSaved }: FolderModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(FOLDER_COLORS[0].hex);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(folder?.name ?? '');
    setColor(folder?.color ?? FOLDER_COLORS[0].hex);
    setSaving(false);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open, folder]);

  useRegisterBlockingModal('folder-modal', open, onClose);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;

    setSaving(true);
    try {
      if (folder) {
        await updateFolder(folder.id, { name: trimmed, color });
        onSaved?.(folder.id);
      } else {
        const created = await createFolder({ name: trimmed, color });
        onSaved?.(created.id);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-modal-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-xl border border-zinc-800 bg-[#111113] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id="folder-modal-title" className="text-sm font-semibold text-zinc-100">
            {folder ? 'Edit Folder' : 'New Folder'}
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

        <form onSubmit={handleSubmit} className="space-y-4">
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
            <span className="mb-2 block text-xs font-medium text-zinc-400">Color</span>
            <div className="flex flex-wrap items-center gap-2">
              {FOLDER_COLORS.map((swatch) => {
                const selected = color.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    onClick={() => setColor(swatch.hex)}
                    title={swatch.name}
                    aria-label={`Select color ${swatch.name}`}
                    className={`flex h-7 w-7 items-center justify-center rounded-full transition-transform ${
                      selected
                        ? 'scale-110 ring-2 ring-zinc-100 ring-offset-2 ring-offset-[#111113]'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                );
              })}
            </div>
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
              {folder ? 'Save Changes' : 'Create Folder'}
            </button>
          </div>
        </form>
      </div>
    </div>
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

  useRegisterBlockingModal('delete-folder-modal', Boolean(folder), onClose);

  if (!folder) return null;

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteFolder(folder.id);
      onDeleted?.(folder.id);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-folder-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-xl border border-zinc-800 bg-[#111113] p-5 shadow-2xl"
      >
        <div className="mb-3 flex items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div>
            <h2 id="delete-folder-title" className="text-sm font-semibold text-zinc-100">
              Delete folder “{folder.name}”?
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {songCount === 0 ? (
                'This folder is currently empty and will be removed.'
              ) : (
                <>
                  <strong className="font-medium text-zinc-200">
                    {songCount} {songCount === 1 ? 'song' : 'songs'}
                  </strong>{' '}
                  in this folder will <strong className="font-medium text-emerald-400">NOT</strong>{' '}
                  be deleted. They will remain safe in <strong className="text-zinc-200">All Songs</strong> as{' '}
                  <strong className="text-zinc-200">Unfiled</strong>.
                </>
              )}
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
            onClick={handleConfirm}
            disabled={deleting}
            className="rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
          >
            {deleting ? 'Deleting…' : 'Delete Folder'}
          </button>
        </div>
      </div>
    </div>
  );
}
