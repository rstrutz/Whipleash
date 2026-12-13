import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Music2, Trash2 } from 'lucide-react';
import { FolderIconGlyph } from '../config/folderIcons';
import { db } from '../db';
import {
  BIN_MAX_ITEMS,
  emptyBin,
  purgeFolderForever,
  purgeSongForever,
  restoreFolderFromBin,
  restoreSongFromBin,
} from '../db/mutations';
import type { EpochMs, Folder, Song } from '../db/schema';
import { formatUserError } from '../utils/errors';
import { Modal } from './ui/Modal';

interface BinModalProps {
  open: boolean;
  onClose: () => void;
}

type BinnedEntry =
  | { kind: 'song'; id: string; deletedAt: EpochMs; title: string; subtitle?: string; song: Song }
  | { kind: 'folder'; id: string; deletedAt: EpochMs; title: string; folder: Folder };

function formatDeletedAt(ms: EpochMs): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function BinModalContent({ onClose }: { onClose: () => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const items = useLiveQuery(async (): Promise<BinnedEntry[]> => {
    const [songs, folders] = await Promise.all([db.songs.toArray(), db.folders.toArray()]);
    const list: BinnedEntry[] = [];

    for (const song of songs) {
      if (song.deletedAt !== null && song.purgedAt == null) {
        list.push({
          kind: 'song',
          id: song.id,
          deletedAt: song.deletedAt,
          title: song.title || 'Untitled Song',
          subtitle: song.metadata.artist,
          song,
        });
      }
    }

    for (const folder of folders) {
      if (folder.deletedAt !== null && folder.purgedAt == null) {
        list.push({
          kind: 'folder',
          id: folder.id,
          deletedAt: folder.deletedAt,
          title: folder.name || 'Untitled Folder',
          folder,
        });
      }
    }

    list.sort((a, b) => b.deletedAt - a.deletedAt || a.id.localeCompare(b.id));
    return list;
  }, []);

  const count = items?.length ?? 0;

  const handleRestore = async (entry: BinnedEntry) => {
    if (busyId || emptying) return;
    setBusyId(entry.id);
    setNotice(null);
    try {
      if (entry.kind === 'song') {
        await restoreSongFromBin(entry.id);
        setNotice({ kind: 'success', text: `Restored “${entry.title}”.` });
      } else {
        const res = await restoreFolderFromBin(entry.id);
        setNotice({
          kind: 'success',
          text:
            res.reattachedSongCount > 0
              ? `Restored folder “${entry.title}” and re-attached ${res.reattachedSongCount} ${
                  res.reattachedSongCount === 1 ? 'song' : 'songs'
                }.`
              : `Restored folder “${entry.title}”.`,
        });
      }
    } catch (err) {
      setNotice({ kind: 'error', text: formatUserError(err, 'Failed to restore item.') });
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeForever = async (entry: BinnedEntry) => {
    if (busyId || emptying) return;
    setBusyId(entry.id);
    setNotice(null);
    try {
      if (entry.kind === 'song') {
        await purgeSongForever(entry.id);
      } else {
        await purgeFolderForever(entry.id);
      }
      setNotice({ kind: 'success', text: `Permanently deleted “${entry.title}”.` });
    } catch (err) {
      setNotice({ kind: 'error', text: formatUserError(err, 'Failed to permanently delete item.') });
    } finally {
      setBusyId(null);
    }
  };

  const handleEmptyBin = async () => {
    if (emptying) return;
    setEmptying(true);
    setNotice(null);
    try {
      const res = await emptyBin();
      setConfirmEmpty(false);
      setNotice({
        kind: 'success',
        text: `Cleared ${res.purgedSongs + res.purgedFolders} binned items.`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: formatUserError(err, 'Failed to empty Bin.') });
    } finally {
      setEmptying(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Bin (${count} / ${BIN_MAX_ITEMS})`}
      size="md"
      mobileSheet
      modalId="bin-modal"
      testId="bin-modal"
      footer={
        <div className="space-y-2.5">
          {count > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {confirmEmpty ? (
                <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2">
                  <span className="text-xs text-danger">
                    Permanently purge all {count} binned items?
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmEmpty(false)}
                      disabled={emptying}
                      className="min-h-[44px] rounded-md px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="bin-confirm-empty-btn"
                      onClick={() => void handleEmptyBin()}
                      disabled={emptying}
                      className="min-h-[44px] rounded-md bg-danger-bg px-3 py-1 text-xs font-semibold text-danger-fg hover:bg-danger-bg-hover disabled:opacity-50 md:min-h-[32px]"
                    >
                      {emptying ? 'Clearing…' : 'Empty Forever'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="bin-empty-btn"
                  onClick={() => setConfirmEmpty(true)}
                  className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-danger ring-1 ring-border-subtle transition-colors hover:bg-danger-soft md:min-h-[32px]"
                >
                  Empty Bin
                </button>
              )}
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-ink-secondary">
            Bin holds up to {BIN_MAX_ITEMS} deleted songs &amp; folders · Oldest items are
            permanently cleared automatically.
          </p>
        </div>
      }
    >
      <div className="space-y-3">
        {notice && (
          <p
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`text-xs ${notice.kind === 'error' ? 'text-danger' : 'text-success'}`}
          >
            {notice.text}
          </p>
        )}

        {items === undefined ? (
          <div className="py-10 text-center text-xs text-ink-secondary">Loading Bin…</div>
        ) : items.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong bg-canvas px-4 py-10 text-center">
            <Trash2 className="mx-auto mb-2 h-6 w-6 text-ink-muted" />
            <p className="text-xs font-medium text-ink-primary">Bin is empty</p>
            <p className="mt-1 text-[11px] text-ink-secondary">
              Deleted songs and folders appear here so you can restore them safely.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
            {items.map((entry) => {
              const isBusy = busyId === entry.id;
              return (
                <div
                  key={`${entry.kind}-${entry.id}`}
                  data-testid={`bin-item-${entry.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary">
                      {entry.kind === 'folder' ? (
                        <FolderIconGlyph
                          icon={entry.folder.icon}
                          color={entry.folder.color}
                          className={`h-4 w-4 ${entry.folder.color ? '' : 'text-accent'}`}
                        />
                      ) : (
                        <Music2 className="h-4 w-4 text-ink-primary" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-ink-primary">
                          {entry.title}
                        </span>
                        <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-ink-secondary">
                          {entry.kind}
                        </span>
                      </div>
                      <p className="truncate text-[11px] text-ink-secondary">
                        {entry.kind === 'song' && entry.subtitle ? `${entry.subtitle} · ` : ''}
                        Deleted {formatDeletedAt(entry.deletedAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy || emptying}
                      onClick={() => void handleRestore(entry)}
                      className="inline-flex min-h-[44px] items-center rounded-md bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 disabled:opacity-50 md:min-h-[32px]"
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || emptying}
                      onClick={() => void handlePurgeForever(entry)}
                      aria-label={`Delete ${entry.title} forever`}
                      className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:text-danger disabled:opacity-50 md:min-h-[32px]"
                    >
                      <span className="sm:hidden">Delete</span>
                      <span className="hidden sm:inline">Delete Forever</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function BinModal({ open, onClose }: BinModalProps) {
  if (!open) return null;
  return <BinModalContent onClose={onClose} />;
}
