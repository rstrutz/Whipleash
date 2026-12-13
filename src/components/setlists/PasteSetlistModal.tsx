import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useFolders, useSongs } from '../../db/hooks';
import {
  commitPastedSetlist,
  type PastedSetlistCommitRow,
} from '../../db/mutations';
import type { Setlist } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useSync } from '../../context/SyncContext';
import { formatUserError } from '../../utils/errors';
import {
  parsePastedSetlist,
  type ParsedSetlistRow,
} from '../../utils/intake/setlistParser';
import { Modal } from '../ui/Modal';

interface PasteSetlistModalProps {
  open: boolean;
  setlist: Setlist;
  onClose: () => void;
  onCommitted: (summary: string) => void;
}

function PasteSetlistModalContent({
  setlist,
  onClose,
  onCommitted,
}: Omit<PasteSetlistModalProps, 'open'>) {
  const songs = useSongs();
  const folders = useFolders();
  const { chordNotation } = useMusicPrefs();
  const { isConnected, isOnline, syncNow } = useSync();

  const [rawText, setRawText] = useState('');
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null);
  const [rows, setRows] = useState<ParsedSetlistRow[]>([]);
  const [committing, setCommitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeSongs = useMemo(() => songs ?? [], [songs]);

  useEffect(() => {
    setRows(parsePastedSetlist(rawText, activeSongs, folders, chordNotation));
  }, [rawText, activeSongs, folders, chordNotation]);

  const activeSongById = useMemo(
    () => new Map(activeSongs.map((s) => [s.id, s])),
    [activeSongs],
  );

  const counts = useMemo(() => {
    let link = 0;
    let create = 0;
    let dividers = 0;
    for (const r of rows) {
      if (r.kind === 'divider') {
        if (r.included) dividers += 1;
      } else if (r.mode === 'link' && r.linkedSongId) {
        link += 1;
      } else if (r.mode === 'create' && r.title.trim()) {
        create += 1;
      }
    }
    return { link, create, dividers, total: link + create + dividers };
  }, [rows]);

  const updateRow = (
    id: string,
    updater: (row: ParsedSetlistRow) => ParsedSetlistRow,
  ) => {
    setRows((prev) => prev.map((r) => (r.id === id ? updater(r) : r)));
  };

  const handleConfirm = async () => {
    if (committing || counts.total === 0) return;
    setCommitting(true);
    setErrorMsg(null);

    try {
      const commitRows: PastedSetlistCommitRow[] = [];
      for (const row of rows) {
        if (row.kind === 'divider') {
          if (!row.included) continue;
          commitRows.push({ kind: 'divider', label: row.label });
          continue;
        }
        if (row.mode === 'skip') continue;
        if (row.mode === 'link' && row.linkedSongId) {
          const target = activeSongById.get(row.linkedSongId);
          commitRows.push({
            kind: 'link',
            songId: row.linkedSongId,
            titleSnapshot: target?.title ?? row.title,
          });
        } else if (row.mode === 'create' && row.title.trim()) {
          commitRows.push({
            kind: 'create',
            title: row.title.trim(),
            artist: row.artist.trim() || undefined,
            metadata: row.metadata,
          });
        }
      }

      const res = await commitPastedSetlist(setlist.id, commitRows, targetFolderId);

      if (isConnected && isOnline) {
        void syncNow('post-edit');
      }

      const parts: string[] = [];
      if (res.linkedCount > 0) {
        parts.push(`linked ${res.linkedCount}`);
      }
      if (res.createdSongIds.length > 0) {
        parts.push(`created ${res.createdSongIds.length}`);
      }
      if (res.dividerCount > 0) {
        parts.push(`${res.dividerCount} ${res.dividerCount === 1 ? 'divider' : 'dividers'}`);
      }
      onCommitted(
        parts.length > 0
          ? `Added to ${setlist.name} (${parts.join(', ')}).`
          : `Updated ${setlist.name}.`,
      );
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to add pasted setlist.'));
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={committing ? () => {} : onClose}
      title="Paste setlist"
      description={`Add songs and set dividers to ${setlist.name}`}
      size="lg"
      mobileSheet
      modalId="paste-setlist-modal"
      testId="paste-setlist-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="truncate text-[11px] text-ink-secondary tabular-nums">
            {counts.total > 0
              ? `${counts.link} linked · ${counts.create} new · ${counts.dividers} ${counts.dividers === 1 ? 'divider' : 'dividers'}`
              : 'Matches your library first'}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={committing}
              onClick={onClose}
              className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 md:min-h-[32px]"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="paste-setlist-confirm-btn"
              disabled={committing || counts.total === 0}
              onClick={() => void handleConfirm()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]"
            >
              {committing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Adding…</span>
                </>
              ) : (
                <span>Add to setlist</span>
              )}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="paste-setlist-textarea"
            className="block text-xs font-medium text-ink-primary"
          >
            Paste setlist lines
          </label>
          <textarea
            id="paste-setlist-textarea"
            data-testid="paste-setlist-textarea"
            rows={5}
            disabled={committing}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={'Set 1\n1. Everlong\n2. Metallica - Enter Sandman (Standard)\n---\nEncore\n3. Wish You Were Here'}
            className="w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
          />
          <p className="text-[11px] text-ink-secondary">
            Lines like Set 1, Sada 2, Encore, or --- become set dividers.
          </p>
        </div>

        {rows.length > 0 && (
          <div className="space-y-3 border-t border-border-subtle pt-3">
            {counts.create > 0 && (
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                <label
                  htmlFor="paste-setlist-folder"
                  className="text-xs font-medium text-ink-primary"
                >
                  Create missing songs in
                </label>
                <select
                  id="paste-setlist-folder"
                  data-testid="paste-setlist-folder-select"
                  disabled={committing}
                  value={targetFolderId ?? ''}
                  onChange={(e) => setTargetFolderId(e.target.value || null)}
                  className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:w-52 md:min-h-[32px]"
                >
                  <option value="">Unfiled</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div
              data-testid="paste-setlist-preview-rows"
              className="max-h-[42dvh] overflow-y-auto rounded-lg border border-border-subtle bg-canvas divide-y divide-border-subtle"
            >
              {rows.map((row) => {
                if (row.kind === 'divider') {
                  return (
                    <div
                      key={row.id}
                      data-testid="paste-setlist-divider-row"
                      className={`flex items-center gap-2.5 bg-surface-1/60 px-3 py-2 ${
                        row.included ? '' : 'opacity-50'
                      }`}
                    >
                      <label className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center md:min-h-[28px] md:min-w-[28px]">
                        <input
                          type="checkbox"
                          checked={row.included}
                          disabled={committing}
                          onChange={(e) =>
                            updateRow(row.id, (r) =>
                              r.kind === 'divider' ? { ...r, included: e.target.checked } : r,
                            )
                          }
                          aria-label={`Include divider ${row.label}`}
                          className="h-4 w-4 accent-[var(--accent-bg)]"
                        />
                      </label>
                      <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-accent">
                        Divider
                      </span>
                      <input
                        type="text"
                        value={row.label}
                        disabled={committing || !row.included}
                        onChange={(e) =>
                          updateRow(row.id, (r) =>
                            r.kind === 'divider' ? { ...r, label: e.target.value } : r,
                          )
                        }
                        aria-label="Divider label"
                        className="min-w-0 flex-1 rounded-md border border-border-subtle bg-canvas px-2 py-1 text-xs font-semibold text-ink-primary focus:border-accent focus:outline-none max-md:text-base"
                      />
                    </div>
                  );
                }

                const selectValue =
                  row.mode === 'skip'
                    ? 'skip'
                    : row.mode === 'create'
                      ? 'create'
                      : `link:${row.linkedSongId ?? ''}`;

                return (
                  <div
                    key={row.id}
                    data-testid="paste-setlist-song-row"
                    className={`flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                      row.mode === 'skip' ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-ink-primary">
                        {row.title}
                        {row.artist && (
                          <span className="font-normal text-ink-secondary"> · {row.artist}</span>
                        )}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-ink-secondary">
                        {row.mode === 'link'
                          ? `Links existing song in library`
                          : row.mode === 'create'
                            ? 'Creates new song'
                            : 'Skipped'}
                      </p>
                    </div>

                    <select
                      aria-label={`Action for ${row.title}`}
                      disabled={committing}
                      value={selectValue}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateRow(row.id, (r) => {
                          if (r.kind !== 'song') return r;
                          if (val === 'skip') return { ...r, mode: 'skip', linkedSongId: null };
                          if (val === 'create') return { ...r, mode: 'create', linkedSongId: null };
                          if (val.startsWith('link:')) {
                            return { ...r, mode: 'link', linkedSongId: val.slice('link:'.length) };
                          }
                          return r;
                        });
                      }}
                      className="min-h-[44px] max-w-full shrink-0 rounded-md border border-border-subtle bg-surface-1 px-2 py-1 text-xs text-ink-primary focus:border-accent focus:outline-none max-md:text-base sm:w-52 md:min-h-[32px]"
                    >
                      {row.matches.map((m) => (
                        <option key={m.songId} value={`link:${m.songId}`}>
                          Link: {m.title} ({m.folderName})
                        </option>
                      ))}
                      <option value="create">Create new song</option>
                      <option value="skip">Skip</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {errorMsg && (
          <p role="alert" className="text-xs text-danger">
            {errorMsg}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function PasteSetlistModal({
  open,
  setlist,
  onClose,
  onCommitted,
}: PasteSetlistModalProps) {
  if (!open) return null;
  return (
    <PasteSetlistModalContent
      setlist={setlist}
      onClose={onClose}
      onCommitted={onCommitted}
    />
  );
}
