import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { useSync } from '../context/SyncContext';
import { formatFileSize } from '../db/media';
import { useIsDesktop } from '../hooks/useMediaQuery';
import {
  buildBackupZipFileName,
  exportLocalBackupZip,
  inspectBackupZip,
  restoreBackupZip,
  type InspectBackupZipResult,
  type ParsedBackupZip,
  type RestoreBackupResult,
} from '../sync/backupZip';
import { getProviderLabel } from '../sync/providers';
import { requestStreamingSaveFileHandle } from '../sync/streamingZip';
import { formatUserError } from '../utils/errors';
import { Modal } from './ui/Modal';

interface RestoreBackupModalProps {
  open: boolean;
  file: File;
  onClose: () => void;
  onRestored: (result: RestoreBackupResult) => void;
  onHandoffToShareBundle?: (file: File) => void;
}

function formatDate(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

function RestoreBackupModalContent({
  file,
  onClose,
  onRestored,
  onHandoffToShareBundle,
}: Omit<RestoreBackupModalProps, 'open'>) {
  const { activeConnection, syncNow } = useSync();
  const isDesktop = useIsDesktop();

  const [inspecting, setInspecting] = useState(true);
  const [inspection, setInspection] = useState<InspectBackupZipResult | null>(null);

  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [cloudAction, setCloudAction] = useState<'disconnect' | 'overwrite-cloud'>('disconnect');
  const [replaceConfirmText, setReplaceConfirmText] = useState('');

  const [exportingSafety, setExportingSafety] = useState(false);
  const [safetyExportDone, setSafetyExportDone] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setInspecting(true);
    setErrorMsg(null);
    setMode('merge');
    setCloudAction('disconnect');
    setReplaceConfirmText('');

    void inspectBackupZip(file)
      .then((res) => {
        if (!active) return;
        if (!res.ok && res.reason === 'is-share-bundle' && onHandoffToShareBundle) {
          onHandoffToShareBundle(res.file);
          return;
        }
        setInspection(res);
        setInspecting(false);
      })
      .catch((err) => {
        if (!active) return;
        setInspection({
          ok: false,
          reason: 'invalid-backup',
          message: formatUserError(err, 'Failed to read backup archive.'),
        });
        setInspecting(false);
      });

    return () => {
      active = false;
    };
  }, [file, onHandoffToShareBundle]);

  const parsed: ParsedBackupZip | null = inspection?.ok ? inspection.backup : null;
  const replaceConfirmed = replaceConfirmText.trim().toUpperCase() === 'REPLACE';
  const canConfirm = Boolean(parsed && !restoring && (mode === 'merge' || replaceConfirmed));

  const handleDownloadCurrentBackup = () => {
    if (exportingSafety) return;
    const fileName = buildBackupZipFileName(false);
    // CRITICAL: Request save handle synchronously on click gesture BEFORE any await
    const fileHandlePromise = requestStreamingSaveFileHandle(fileName, isDesktop);

    setExportingSafety(true);
    setErrorMsg(null);
    void exportLocalBackupZip({ fileName, fileHandlePromise })
      .then((res) => {
        if (!res.cancelled) {
          setSafetyExportDone(true);
        }
      })
      .catch((err) => {
        setErrorMsg(formatUserError(err, 'Failed to export current library backup.'));
      })
      .finally(() => {
        setExportingSafety(false);
      });
  };

  const handleRestore = async () => {
    if (!parsed || !canConfirm) return;
    setRestoring(true);
    setErrorMsg(null);
    try {
      const result =
        mode === 'merge'
          ? await restoreBackupZip(parsed, { mode: 'merge' })
          : await restoreBackupZip(parsed, {
              mode: 'replace',
              cloudAction: activeConnection ? cloudAction : 'disconnect',
            });

      onRestored(result);
      onClose();

      if (result.shouldTriggerSync) {
        void syncNow('manual');
      }
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Backup restore failed.'));
    } finally {
      setRestoring(false);
    }
  };

  const providerLabel = activeConnection ? getProviderLabel(activeConnection.provider) : null;

  return (
    <Modal
      open
      onClose={onClose}
      title="Restore Library Backup (.zip)"
      size="md"
      mobileSheet
      closeOnBackdrop={!restoring}
      modalId="restore-backup-modal"
      testId="restore-backup-modal"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={restoring}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 md:min-h-[32px]"
          >
            Cancel
          </button>
          {parsed && (
            <button
              type="button"
              data-testid="restore-backup-confirm-btn"
              disabled={!canConfirm}
              onClick={() => void handleRestore()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px] ${
                mode === 'replace'
                  ? 'bg-danger-bg text-danger-fg hover:bg-danger-bg-hover'
                  : 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
              }`}
            >
              {restoring ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Restoring…</span>
                </>
              ) : mode === 'replace' ? (
                <span>Replace Entire Library</span>
              ) : (
                <span>Merge Into Current Library</span>
              )}
            </button>
          )}
        </div>
      }
    >
      {inspecting ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-ink-secondary">
          <Loader2 className="h-4 w-4 animate-spin text-accent" />
          <span>Validating backup archive…</span>
        </div>
      ) : inspection && !inspection.ok ? (
        <div
          role="alert"
          data-testid="restore-backup-error"
          className="flex items-start gap-2.5 rounded-lg border border-danger-border bg-danger-soft p-3.5 text-xs leading-relaxed text-danger"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
          <div className="space-y-1">
            <p className="font-semibold">{file.name}</p>
            <p>{inspection.message}</p>
          </div>
        </div>
      ) : parsed ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-border-subtle bg-canvas p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                <Archive className="h-4 w-4 text-accent" />
                Backup Preview
              </span>
              <span className="text-[11px] text-ink-secondary">
                {formatDate(parsed.manifest.exportedAt)}
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                <p className="text-[11px] text-ink-secondary">Songs</p>
                <p className="font-semibold text-ink-primary tabular-nums">
                  {parsed.manifest.counts.songs}
                </p>
              </div>
              <div className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                <p className="text-[11px] text-ink-secondary">Folders</p>
                <p className="font-semibold text-ink-primary tabular-nums">
                  {parsed.manifest.counts.folders}
                </p>
              </div>
              <div className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                <p className="text-[11px] text-ink-secondary">Setlists</p>
                <p className="font-semibold text-ink-primary tabular-nums">
                  {parsed.manifest.counts.setlists}
                </p>
              </div>
              <div className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                <p className="text-[11px] text-ink-secondary">Media</p>
                <p className="font-semibold text-ink-primary tabular-nums">
                  {parsed.manifest.counts.mediaFiles} ({formatFileSize(parsed.totalMediaBytes)})
                </p>
              </div>
            </div>

            {parsed.manifest.counts.binnedItems > 0 && (
              <p className="mt-2 text-[11px] text-ink-secondary">
                Includes {parsed.manifest.counts.binnedItems} recoverable binned item(s).
              </p>
            )}

            {!parsed.manifest.includesAudio && (
              <p className="mt-1.5 text-[11px] text-accent">
                Note: This backup was exported without large audio files.
              </p>
            )}

            {parsed.quotaWarning && (
              <div
                role="alert"
                className="mt-2.5 flex items-start gap-2 rounded-md border border-accent-border bg-accent-soft p-2 text-[11px] text-ink-primary"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                <span>{parsed.quotaWarning}</span>
              </div>
            )}
          </div>

          <div className="space-y-2.5" role="radiogroup" aria-label="Restore mode">
            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                mode === 'merge'
                  ? 'border-accent-border bg-accent-soft'
                  : 'border-border-subtle bg-canvas hover:border-border-strong'
              }`}
            >
              <input
                type="radio"
                name="restore-mode"
                checked={mode === 'merge'}
                onChange={() => setMode('merge')}
                className="mt-0.5 accent-[var(--accent-bg)]"
              />
              <div className="min-w-0 text-xs">
                <p className="font-semibold text-ink-primary">
                  Merge Into Current Library <span className="text-accent">(Recommended)</span>
                </p>
                <p className="mt-0.5 leading-relaxed text-ink-secondary">
                  Non-destructive. Restores missing folders, songs, setlists, and media. Any
                  same-ID record that differs locally is imported as a separate{' '}
                  <code className="text-ink-primary">(Restored)</code> copy.
                </p>
              </div>
            </label>

            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                mode === 'replace'
                  ? 'border-danger-border bg-danger-soft'
                  : 'border-border-subtle bg-canvas hover:border-border-strong'
              }`}
            >
              <input
                type="radio"
                name="restore-mode"
                checked={mode === 'replace'}
                onChange={() => setMode('replace')}
                className="mt-0.5 accent-[var(--danger-bg)]"
              />
              <div className="min-w-0 text-xs">
                <p className="font-semibold text-danger">Replace Entire Library</p>
                <p className="mt-0.5 leading-relaxed text-ink-secondary">
                  Destructive. Wipes your current local songbook and replaces it completely with
                  this backup.
                </p>
              </div>
            </label>
          </div>

          {mode === 'replace' && (
            <div className="space-y-3 rounded-lg border border-danger-border bg-danger-soft p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-canvas px-3 py-2 text-xs">
                <span className="text-ink-secondary">Safety escape hatch:</span>
                <button
                  type="button"
                  disabled={exportingSafety}
                  onClick={handleDownloadCurrentBackup}
                  className="inline-flex items-center gap-1.5 font-semibold text-accent hover:opacity-85 disabled:opacity-50"
                >
                  {safetyExportDone ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                      <span className="text-success">Current Backup Downloaded</span>
                    </>
                  ) : (
                    <>
                      <Archive className="h-3.5 w-3.5" />
                      <span>
                        {exportingSafety
                          ? 'Exporting…'
                          : 'Download Current Library Backup First'}
                      </span>
                    </>
                  )}
                </button>
              </div>

              {activeConnection && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-ink-primary">
                    Cloud Sync ({providerLabel}) Safety Choice:
                  </p>
                  <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-subtle bg-canvas p-2.5 text-xs">
                    <input
                      type="radio"
                      name="replace-cloud-action"
                      checked={cloudAction === 'disconnect'}
                      onChange={() => setCloudAction('disconnect')}
                      className="mt-0.5 accent-[var(--accent-bg)]"
                    />
                    <span>
                      <strong className="text-ink-primary">
                        Disconnect {providerLabel} &amp; restore locally (Safe Default)
                      </strong>
                      <span className="mt-0.5 block text-[11px] text-ink-secondary">
                        Leaves your remote cloud folder untouched and disconnects this device.
                      </span>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2 rounded-md border border-danger-border bg-canvas p-2.5 text-xs">
                    <input
                      type="radio"
                      name="replace-cloud-action"
                      checked={cloudAction === 'overwrite-cloud'}
                      onChange={() => setCloudAction('overwrite-cloud')}
                      className="mt-0.5 accent-[var(--danger-bg)]"
                    />
                    <span>
                      <strong className="text-danger">
                        Overwrite {providerLabel} to match this backup
                      </strong>
                      <span className="mt-0.5 block text-[11px] text-ink-secondary">
                        Marks removed songs/folders as purged and removed setlists as deleted, then
                        syncs the restored backup to {providerLabel}.
                      </span>
                    </span>
                  </label>
                </div>
              )}

              <div>
                <label
                  htmlFor="replace-confirm-input"
                  className="mb-1 block text-xs font-medium text-danger"
                >
                  Type <code className="rounded-md bg-danger-soft px-1 py-0.5">REPLACE</code> to
                  confirm:
                </label>
                <input
                  id="replace-confirm-input"
                  data-testid="restore-replace-confirm-input"
                  type="text"
                  value={replaceConfirmText}
                  onChange={(e) => setReplaceConfirmText(e.target.value)}
                  placeholder="REPLACE"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-md border border-danger-border bg-canvas px-3 py-1.5 font-mono text-xs text-ink-primary placeholder:text-ink-muted focus:border-danger focus:outline-none max-md:text-base"
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <p role="alert" className="text-xs text-danger">
              {errorMsg}
            </p>
          )}
        </div>
      ) : null}
    </Modal>
  );
}

export function RestoreBackupModal({
  open,
  file,
  onClose,
  onRestored,
  onHandoffToShareBundle,
}: RestoreBackupModalProps) {
  if (!open) return null;
  return (
    <RestoreBackupModalContent
      file={file}
      onClose={onClose}
      onRestored={onRestored}
      onHandoffToShareBundle={onHandoffToShareBundle}
    />
  );
}
