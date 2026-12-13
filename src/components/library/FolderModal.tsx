import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { FOLDER_COLOR_PICKER_SLOTS } from '../../config/folderColors';
import { FOLDER_ICON_LIST } from '../../config/folderIcons';
import type { Folder, FolderColorId } from '../../db/schema';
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
  const [icon, setIcon] = useState<string>('folder');
  const [color, setColor] = useState<FolderColorId | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(folder?.name ?? '');
    setIcon(folder?.icon ?? 'folder');
    setColor(folder?.color ?? null);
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
        await updateFolder(folder.id, { name: trimmed, icon, color });
        onSaved?.(folder.id);
      } else {
        const created = await createFolder({ name: trimmed, icon, color });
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
      testId="folder-modal"
      initialFocusRef={inputRef}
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
            form="folder-modal-form"
            disabled={!name.trim() || saving}
            className="min-h-[44px] rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]"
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
            className="mb-1.5 block text-xs font-medium text-ink-secondary"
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
            className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
          />
        </div>

        <div>
          <span className="mb-2 block text-xs font-medium text-ink-secondary">Color</span>
          <div
            data-testid="folder-color-picker"
            className="grid grid-cols-4 gap-1.5"
          >
            {FOLDER_COLOR_PICKER_SLOTS.map((slot) => {
              const selected = color === slot.id;
              const testKey = slot.id ?? 'default';
              return (
                <button
                  key={testKey}
                  type="button"
                  data-testid={`folder-color-opt-${testKey}`}
                  data-folder-color={selected && slot.id ? slot.id : undefined}
                  onClick={() => setColor(slot.id)}
                  aria-pressed={selected}
                  aria-label={`Color: ${slot.label}`}
                  className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors md:min-h-[36px] ${
                    selected
                      ? slot.id
                        ? 'folder-pill-active'
                        : 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'bg-surface-2 text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    data-folder-color={slot.id ?? undefined}
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      slot.id
                        ? 'folder-swatch-dot'
                        : 'border border-border-strong bg-transparent'
                    }`}
                  />
                  <span className="truncate">{slot.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <span className="mb-2 block text-xs font-medium text-ink-secondary">
            Icon ({FOLDER_ICON_LIST.length} choices)
          </span>
          <div
            data-testid="folder-icon-picker"
            className="grid grid-cols-5 gap-1.5"
          >
            {FOLDER_ICON_LIST.map(({ id, label, Icon }) => {
              const selected = icon === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`folder-icon-opt-${id}`}
                  data-folder-color={selected && color ? color : undefined}
                  onClick={() => setIcon(id)}
                  aria-pressed={selected}
                  aria-label={label}
                  title={label}
                  className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-medium transition-colors md:min-h-[42px] ${
                    selected
                      ? color
                        ? 'folder-pill-active'
                        : 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'bg-surface-2 text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="max-w-full truncate leading-none">{label}</span>
                </button>
              );
            })}
          </div>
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
            {deleting ? 'Moving to Bin…' : 'Move Folder to Bin'}
          </button>
        </div>
      }
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger">
          <AlertTriangle className="h-4 w-4" />
        </span>
        <div className="text-xs leading-relaxed text-ink-secondary">
          {songCount === 0 ? (
            <p>This empty folder will be moved to the Bin and can be restored later.</p>
          ) : (
            <p>
              <strong className="font-medium text-ink-primary">
                {songCount} {songCount === 1 ? 'song' : 'songs'}
              </strong>{' '}
              in this folder will <strong className="font-medium text-success">NOT</strong> be
              deleted. They will stay safe in <strong className="text-ink-primary">All Songs</strong>{' '}
              as <strong className="text-ink-primary">Unfiled</strong>, and will automatically
              re-attach if you restore this folder from the Bin.
            </p>
          )}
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
