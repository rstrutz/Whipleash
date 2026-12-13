import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useFolders, useSongs } from '../../db/hooks';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useSync } from '../../context/SyncContext';
import { formatUserError } from '../../utils/errors';
import {
  buildIntakePlan,
  formatIntakeKindLabel,
  type IntakeSongGroup,
} from '../../utils/intake/filenameGrouping';
import {
  commitFolderIntake,
  type CommitFolderIntakeResult,
  type EditableIntakeGroupInput,
} from '../../utils/intake/batchCommit';
import { Modal } from '../ui/Modal';

interface FolderIntakeReviewModalProps {
  open: boolean;
  files: File[];
  initialFolderId?: string | null;
  onClose: () => void;
  onCommitted: (result: CommitFolderIntakeResult, targetFolderId: string | null) => void;
}

interface RowDraft {
  id: string;
  included: boolean;
  title: string;
  artist: string;
  actionValue: string; // 'new' or `attach:${songId}`
  coverImageFileId: string | null;
}

function toInitialRowDrafts(groups: IntakeSongGroup[]): Record<string, RowDraft> {
  const map: Record<string, RowDraft> = {};
  for (const g of groups) {
    map[g.id] = {
      id: g.id,
      included: true,
      title: g.title,
      artist: g.artist,
      actionValue:
        g.defaultAction.mode === 'attach' ? `attach:${g.defaultAction.songId}` : 'new',
      coverImageFileId: null,
    };
  }
  return map;
}

function FolderIntakeReviewModalContent({
  files,
  initialFolderId = null,
  onClose,
  onCommitted,
}: Omit<FolderIntakeReviewModalProps, 'open'>) {
  const folders = useFolders();
  const songs = useSongs();
  const { defaultInstrument, chordNotation } = useMusicPrefs();
  const { isConnected, isOnline, syncNow } = useSync();

  const [targetFolderId, setTargetFolderId] = useState<string | null>(() =>
    initialFolderId && initialFolderId !== 'all' && initialFolderId !== 'unfiled'
      ? initialFolderId
      : null,
  );
  const [committing, setCommitting] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);

  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const plan = useMemo(
    () => buildIntakePlan(files, targetFolderId, activeSongs, folders),
    [files, targetFolderId, activeSongs, folders],
  );

  const [drafts, setDrafts] = useState<Record<string, RowDraft>>(() =>
    toInitialRowDrafts(plan.groups),
  );

  // Re-initialize row drafts when target folder changes (re-evaluating Smart Attach defaults)
  useEffect(() => {
    setDrafts(toInitialRowDrafts(plan.groups));
  }, [plan.groups]);

  const activeSongById = useMemo(
    () => new Map(activeSongs.map((s) => [s.id, s])),
    [activeSongs],
  );

  const selectedCount = useMemo(
    () =>
      plan.groups.reduce(
        (count, g) => (drafts[g.id]?.included !== false ? count + 1 : count),
        0,
      ),
    [plan.groups, drafts],
  );

  const attachCount = useMemo(
    () =>
      plan.groups.reduce((count, g) => {
        const d = drafts[g.id];
        if (d?.included !== false && d?.actionValue.startsWith('attach:')) {
          return count + 1;
        }
        return count;
      }, 0),
    [plan.groups, drafts],
  );

  const updateDraft = (groupId: string, patch: Partial<RowDraft>) => {
    setDrafts((prev) => {
      const current = prev[groupId];
      if (!current) return prev;
      return { ...prev, [groupId]: { ...current, ...patch } };
    });
  };

  const handleConfirm = async () => {
    if (committing || selectedCount === 0) return;
    setCommitting(true);
    setCommitError(null);
    setProgressLabel('Preparing files…');

    try {
      const inputs: EditableIntakeGroupInput[] = plan.groups.map((g) => {
        const d = drafts[g.id];
        const actionValue = d?.actionValue ?? 'new';
        const action: EditableIntakeGroupInput['action'] = actionValue.startsWith('attach:')
          ? { mode: 'attach', songId: actionValue.slice('attach:'.length) }
          : { mode: 'new' };
        return {
          id: g.id,
          included: d?.included !== false,
          title: d?.title ?? g.title,
          artist: d?.artist ?? g.artist,
          action,
          files: g.files,
          coverImageFileId: d?.coverImageFileId ?? null,
        };
      });

      const result = await commitFolderIntake(inputs, {
        targetFolderId,
        defaultInstrument,
        chordNotation,
        onProgress: (completed, total, fileName) => {
          setProgressLabel(`Importing ${completed}/${total}: ${fileName}`);
        },
      });

      // One coalesced sync push after single-transaction batch commit (only if connected & online)
      if (isConnected && isOnline) {
        void syncNow('post-edit');
      }

      onCommitted(result, targetFolderId);
      onClose();
    } catch (err) {
      setCommitError(formatUserError(err, 'Failed to import files.'));
    } finally {
      setCommitting(false);
      setProgressLabel(null);
    }
  };

  const ctaLabel =
    selectedCount === 1 && attachCount === 1
      ? 'Add to song'
      : selectedCount === 1
        ? 'Import 1 song'
        : `Import ${selectedCount} songs`;

  return (
    <Modal
      open
      onClose={committing ? () => {} : onClose}
      title="Import Files"
      description={`${plan.groups.length} ${plan.groups.length === 1 ? 'song' : 'songs'} ready from ${files.length} ${files.length === 1 ? 'file' : 'files'}`}
      size="lg"
      mobileSheet
      modalId="folder-intake-review-modal"
      testId="folder-intake-review-modal"
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-[11px] leading-snug text-ink-secondary tabular-nums sm:min-w-0 sm:flex-1 sm:truncate">
            {progressLabel ??
              (plan.unsupportedFiles.length > 0
                ? `Skipped ${plan.unsupportedFiles.length} unsupported ${plan.unsupportedFiles.length === 1 ? 'file' : 'files'}`
                : 'Existing song details are never overwritten')}
          </span>
          <div className="flex shrink-0 items-center justify-end gap-2">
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
              data-testid="folder-intake-confirm-btn"
              disabled={committing || selectedCount === 0}
              onClick={() => void handleConfirm()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px]"
            >
              {committing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Importing…</span>
                </>
              ) : (
                <span>{ctaLabel}</span>
              )}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Destination Folder Picker */}
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <label
            htmlFor="intake-target-folder"
            className="text-xs font-medium text-ink-primary"
          >
            Destination Folder
          </label>
          <select
            id="intake-target-folder"
            data-testid="intake-target-folder-select"
            disabled={committing}
            value={targetFolderId ?? ''}
            onChange={(e) => setTargetFolderId(e.target.value || null)}
            className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:w-56 md:min-h-[32px]"
          >
            <option value="">Unfiled</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
        </div>

        {/* Grouped Song Rows (Hairline Matte Studio Rack) */}
        <div
          data-testid="folder-intake-rows"
          className="max-h-[50dvh] overflow-y-auto rounded-lg border border-border-subtle bg-canvas divide-y divide-border-subtle"
        >
          {plan.groups.map((group) => {
            const draft = drafts[group.id];
            if (!draft) return null;
            const isAttach = draft.actionValue.startsWith('attach:');
            const attachTargetId = isAttach ? draft.actionValue.slice('attach:'.length) : null;
            const attachTargetSong = attachTargetId ? activeSongById.get(attachTargetId) : undefined;
            const hasMatches =
              group.sameFolderMatches.length > 0 || group.otherFolderMatches.length > 0;

            const groupedImageFiles = group.files.filter((f) => f.kind === 'image');
            const showCoverOption =
              groupedImageFiles.length === 1 &&
              group.files.length >= 2 &&
              (!isAttach || !attachTargetSong?.coverMediaId);

            const fileKindSummary = Array.from(
              new Set(group.files.map((f) => formatIntakeKindLabel(f.kind))),
            ).join(' · ');

            return (
              <div
                key={group.id}
                data-testid={`intake-row-${group.matchKey}`}
                className={`space-y-2 px-3 py-3 ${draft.included ? '' : 'opacity-50'}`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={draft.included}
                    disabled={committing}
                    onChange={(e) => updateDraft(group.id, { included: e.target.checked })}
                    aria-label={`Include ${draft.title}`}
                    className="mt-2 h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                  />

                  <div className="min-w-0 flex-1 space-y-2">
                    {/* Title & Artist inputs (disabled when attaching to existing song) */}
                    {isAttach ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink-primary">
                            Attach to {attachTargetSong?.title ?? draft.title}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-ink-secondary tabular-nums">
                            {group.files.length} {group.files.length === 1 ? 'file' : 'files'} ·{' '}
                            {fileKindSummary}
                          </p>
                        </div>
                        <button
                          type="button"
                          data-testid={`intake-switch-new-${group.matchKey}`}
                          disabled={committing}
                          onClick={() => updateDraft(group.id, { actionValue: 'new' })}
                          className="min-h-[44px] shrink-0 select-none rounded-md border border-border-subtle bg-surface-1 px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px] md:text-[11px]"
                        >
                          Create new instead
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <input
                          type="text"
                          value={draft.title}
                          disabled={committing || !draft.included}
                          onChange={(e) => updateDraft(group.id, { title: e.target.value })}
                          aria-label="Song title"
                          placeholder="Song title"
                          className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-7"
                        />
                        <input
                          type="text"
                          value={draft.artist}
                          disabled={committing || !draft.included}
                          onChange={(e) => updateDraft(group.id, { artist: e.target.value })}
                          aria-label="Artist"
                          placeholder="Artist (optional)"
                          className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-5"
                        />
                      </div>
                    )}

                    {/* File summary + Smart Attach selector */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-secondary">
                      {!isAttach && (
                        <span className="truncate tabular-nums" title={group.files.map((f) => f.file.name).join(', ')}>
                          {group.files.length} {group.files.length === 1 ? 'file' : 'files'} ·{' '}
                          {fileKindSummary}
                        </span>
                      )}

                      {hasMatches && (
                        <select
                          data-testid={`intake-action-select-${group.matchKey}`}
                          aria-label={`Action for ${draft.title}`}
                          disabled={committing || !draft.included}
                          value={draft.actionValue}
                          onChange={(e) => updateDraft(group.id, { actionValue: e.target.value })}
                          className="min-h-[44px] max-w-full rounded-md border border-border-subtle bg-surface-1 px-2 py-1 text-xs text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base md:min-h-[28px] md:text-[11px]"
                        >
                          <option value="new">Create new song</option>
                          {group.sameFolderMatches.map((m) => (
                            <option key={m.songId} value={`attach:${m.songId}`}>
                              Attach to {m.title}
                            </option>
                          ))}
                          {group.otherFolderMatches.map((m) => (
                            <option key={m.songId} value={`attach:${m.songId}`}>
                              Attach to {m.title} ({m.folderName})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {showCoverOption && (
                      <label className="inline-flex min-h-[32px] cursor-pointer items-center gap-2 text-[11px] text-ink-secondary">
                        <input
                          type="checkbox"
                          disabled={committing || !draft.included}
                          checked={draft.coverImageFileId === groupedImageFiles[0].id}
                          onChange={(e) =>
                            updateDraft(group.id, {
                              coverImageFileId: e.target.checked ? groupedImageFiles[0].id : null,
                            })
                          }
                          className="h-3.5 w-3.5 accent-[var(--accent-bg)]"
                        />
                        <span>Use {groupedImageFiles[0].file.name} as song cover</span>
                      </label>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {commitError && (
          <p role="alert" className="text-xs text-danger">
            {commitError}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function FolderIntakeReviewModal({
  open,
  files,
  initialFolderId,
  onClose,
  onCommitted,
}: FolderIntakeReviewModalProps) {
  if (!open || files.length === 0) return null;
  return (
    <FolderIntakeReviewModalContent
      files={files}
      initialFolderId={initialFolderId}
      onClose={onClose}
      onCommitted={onCommitted}
    />
  );
}
