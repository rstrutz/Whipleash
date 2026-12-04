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
import {
  exportLocalBackupZip,
  inspectBackupZip,
  restoreBackupZip,
  type InspectBackupZipResult,
  type ParsedBackupZip,
  type RestoreBackupResult,
} from '../sync/backupZip';
import { getProviderLabel } from '../sync/providers';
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

  const handleDownloadCurrentBackup = async () => {
    if (exportingSafety) return;
    setExportingSafety(true);
    setErrorMsg(null);
    try {
      await exportLocalBackupZip();
      setSafetyExportDone(true);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to export current library backup.'));
    } finally {
      setExportingSafety(false);
    }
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
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40 md:min-h-[34px]"
          >
            Cancel
          </button>
          {parsed && (
            <button
              type="button"
              data-testid="restore-backup-confirm-btn"
              disabled={!canConfirm}
              onClick={() => void handleRestore()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[34px] ${
                mode === 'replace'
                  ? 'bg-rose-600 text-white hover:bg-rose-500'
                  : 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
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
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
          <span>Validating backup archive…</span>
        </div>
      ) : inspection && !inspection.ok ? (
        <div
          role="alert"
          data-testid="restore-backup-error"
          className="flex items-start gap-2.5 rounded-lg border border-red-500/40 bg-red-500/10 p-3.5 text-xs leading-relaxed text-red-400"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <div className="space-y-1">
            <p className="font-semibold text-red-300">{file.name}</p>
            <p>{inspection.message}</p>
          </div>
        </div>
      ) : parsed ? (
        <div className="space-y-4">
          {/* Backup Summary */}
          <div className="rounded-lg border border-zinc-800 bg-[#09090b] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                <Archive className="h-4 w-4 text-sky-400" />
                Backup Preview
              </span>
              <span className="text-[11px] text-zinc-400">
                {formatDate(parsed.manifest.exportedAt)}
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div className="rounded border border-zinc-800/80 bg-[#111113] px-2.5 py-1.5">
                <p className="text-[10px] text-zinc-400">Songs</p>
                <p className="font-semibold text-zinc-100 tabular-nums">
                  {parsed.manifest.counts.songs}
                </p>
              </div>
              <div className="rounded border border-zinc-800/80 bg-[#111113] px-2.5 py-1.5">
                <p className="text-[10px] text-zinc-400">Folders</p>
                <p className="font-semibold text-zinc-100 tabular-nums">
                  {parsed.manifest.counts.folders}
                </p>
              </div>
              <div className="rounded border border-zinc-800/80 bg-[#111113] px-2.5 py-1.5">
                <p className="text-[10px] text-zinc-400">Setlists</p>
                <p className="font-semibold text-zinc-100 tabular-nums">
                  {parsed.manifest.counts.setlists}
                </p>
              </div>
              <div className="rounded border border-zinc-800/80 bg-[#111113] px-2.5 py-1.5">
                <p className="text-[10px] text-zinc-400">Media</p>
                <p className="font-semibold text-zinc-100 tabular-nums">
                  {parsed.manifest.counts.mediaFiles} ({formatFileSize(parsed.totalMediaBytes)})
                </p>
              </div>
            </div>

            {parsed.manifest.counts.binnedItems > 0 && (
              <p className="mt-2 text-[11px] text-zinc-400">
                Includes {parsed.manifest.counts.binnedItems} recoverable binned item(s).
              </p>
            )}

            {!parsed.manifest.includesAudio && (
              <p className="mt-1.5 text-[11px] text-amber-300/90">
                Note: This backup was exported without large audio files.
              </p>
            )}

            {parsed.quotaWarning && (
              <div
                role="alert"
                className="mt-2.5 flex items-start gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{parsed.quotaWarning}</span>
              </div>
            )}
          </div>

          {/* Restore Mode Picker */}
          <div className="space-y-2.5" role="radiogroup" aria-label="Restore mode">
            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                mode === 'merge'
                  ? 'border-amber-500/60 bg-amber-500/10'
                  : 'border-zinc-800 bg-[#09090b] hover:border-zinc-700'
              }`}
            >
              <input
                type="radio"
                name="restore-mode"
                checked={mode === 'merge'}
                onChange={() => setMode('merge')}
                className="mt-0.5 accent-amber-500"
              />
              <div className="min-w-0 text-xs">
                <p className="font-semibold text-zinc-100">
                  Merge Into Current Library <span className="text-amber-300">(Recommended)</span>
                </p>
                <p className="mt-0.5 leading-relaxed text-zinc-400">
                  Non-destructive. Restores missing folders, songs, setlists, and media. Any
                  same-ID record that differs locally is imported as a separate{' '}
                  <code className="text-zinc-200">(Restored)</code> copy.
                </p>
              </div>
            </label>

            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                mode === 'replace'
                  ? 'border-rose-500/60 bg-rose-500/10'
                  : 'border-zinc-800 bg-[#09090b] hover:border-zinc-700'
              }`}
            >
              <input
                type="radio"
                name="restore-mode"
                checked={mode === 'replace'}
                onChange={() => setMode('replace')}
                className="mt-0.5 accent-rose-500"
              />
              <div className="min-w-0 text-xs">
                <p className="font-semibold text-rose-200">Replace Entire Library</p>
                <p className="mt-0.5 leading-relaxed text-zinc-300">
                  Destructive. Wipes your current local songbook and replaces it completely with
                  this backup.
                </p>
              </div>
            </label>
          </div>

          {/* Replace Mode Safety Escape Hatch, Cloud Action & Explicit Confirmation */}
          {mode === 'replace' && (
            <div className="space-y-3 rounded-lg border border-rose-500/35 bg-rose-500/5 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs">
                <span className="text-zinc-300">Safety escape hatch:</span>
                <button
                  type="button"
                  disabled={exportingSafety}
                  onClick={() => void handleDownloadCurrentBackup()}
                  className="inline-flex items-center gap-1.5 font-semibold text-amber-400 hover:text-amber-300 disabled:opacity-50"
                >
                  {safetyExportDone ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      <span className="text-emerald-400">Current Backup Downloaded</span>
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
                  <p className="text-xs font-medium text-zinc-200">
                    Cloud Sync ({providerLabel}) Safety Choice:
                  </p>
                  <label className="flex cursor-pointer items-start gap-2 rounded border border-zinc-800 bg-[#09090b] p-2.5 text-xs">
                    <input
                      type="radio"
                      name="replace-cloud-action"
                      checked={cloudAction === 'disconnect'}
                      onChange={() => setCloudAction('disconnect')}
                      className="mt-0.5 accent-amber-500"
                    />
                    <span>
                      <strong className="text-zinc-100">
                        Disconnect {providerLabel} &amp; restore locally (Safe Default)
                      </strong>
                      <span className="mt-0.5 block text-[11px] text-zinc-400">
                        Leaves your remote cloud folder untouched and disconnects this device.
                      </span>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2 rounded border border-rose-500/30 bg-[#09090b] p-2.5 text-xs">
                    <input
                      type="radio"
                      name="replace-cloud-action"
                      checked={cloudAction === 'overwrite-cloud'}
                      onChange={() => setCloudAction('overwrite-cloud')}
                      className="mt-0.5 accent-rose-500"
                    />
                    <span>
                      <strong className="text-rose-200">
                        Overwrite {providerLabel} to match this backup
                      </strong>
                      <span className="mt-0.5 block text-[11px] text-zinc-400">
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
                  className="mb-1 block text-xs font-medium text-rose-200"
                >
                  Type <code className="rounded bg-rose-500/20 px-1 py-0.5">REPLACE</code> to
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
                  className="w-full rounded-md border border-rose-500/40 bg-[#09090b] px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-rose-400 focus:outline-none max-md:text-base"
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <p role="alert" className="text-xs text-red-400">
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
