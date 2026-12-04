import { useEffect, useState } from 'react';
import { AlertTriangle, Archive, CheckCircle2, Info, Loader2 } from 'lucide-react';
import { useFolders } from '../db/hooks';
import { formatFileSize } from '../db/media';
import {
  importShareBundle,
  inspectShareBundle,
  type ImportShareBundleResult,
  type InspectShareBundleResult,
  type ParsedShareBundle,
} from '../sync/shareBundle';
import { formatUserError } from '../utils/errors';
import { Modal } from './ui/Modal';

interface ImportPreviewModalProps {
  open: boolean;
  file: File;
  initialFolderId?: string | null;
  onClose: () => void;
  onImported?: (result: ImportShareBundleResult) => void;
  onHandoffToBackup?: (file: File) => void;
}

function ImportPreviewModalContent({
  file,
  initialFolderId = null,
  onClose,
  onImported,
  onHandoffToBackup,
}: Omit<ImportPreviewModalProps, 'open'>) {
  const folders = useFolders();
  const [inspecting, setInspecting] = useState(true);
  const [inspection, setInspection] = useState<InspectShareBundleResult | null>(null);
  const [targetFolderId, setTargetFolderId] = useState<string>(() =>
    initialFolderId && initialFolderId !== 'all' && initialFolderId !== 'unfiled'
      ? initialFolderId
      : '',
  );
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    setTargetFolderId(
      initialFolderId && initialFolderId !== 'all' && initialFolderId !== 'unfiled'
        ? initialFolderId
        : '',
    );
  }, [initialFolderId]);

  useEffect(() => {
    let active = true;
    setInspecting(true);
    setImportError(null);

    void inspectShareBundle(file)
      .then((res) => {
        if (!active) return;
        if (!res.ok && res.reason === 'is-full-backup' && onHandoffToBackup) {
          onHandoffToBackup(res.file);
          return;
        }
        setInspection(res);
        setInspecting(false);
      })
      .catch((err) => {
        if (!active) return;
        setInspection({
          ok: false,
          reason: 'invalid-bundle',
          message: formatUserError(err, 'Failed to read share bundle.'),
        });
        setInspecting(false);
      });

    return () => {
      active = false;
    };
  }, [file, onHandoffToBackup]);

  const parsed: ParsedShareBundle | null = inspection?.ok ? inspection.bundle : null;

  const handleImport = async () => {
    if (!parsed || importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const result = await importShareBundle(parsed, {
        targetFolderId: targetFolderId || null,
      });
      onImported?.(result);
      onClose();
    } catch (err) {
      setImportError(formatUserError(err, 'Failed to import bundle.'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Import Shared Bundle"
      size="md"
      mobileSheet
      modalId="import-preview-modal"
      testId="import-preview-modal"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 md:min-h-[34px]"
          >
            Cancel
          </button>
          {parsed && (
            <button
              type="button"
              data-testid="import-bundle-confirm-btn"
              disabled={importing}
              onClick={() => void handleImport()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[34px]"
            >
              {importing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Importing…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Import into Library</span>
                </>
              )}
            </button>
          )}
        </div>
      }
    >
      {inspecting ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-ink-secondary">
          <Loader2 className="h-4 w-4 animate-spin text-accent" />
          <span>Inspecting {file.name}…</span>
        </div>
      ) : inspection && !inspection.ok ? (
        <div
          role="alert"
          data-testid="import-preview-error"
          className={`flex items-start gap-2.5 rounded-lg border p-3.5 text-xs leading-relaxed ${
            inspection.reason === 'raw-file'
              ? 'border-accent-border bg-accent-soft text-ink-primary'
              : 'border-danger-border bg-danger-soft text-danger'
          }`}
        >
          {inspection.reason === 'raw-file' ? (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
          )}
          <div className="space-y-1">
            <p className="font-semibold text-ink-primary">{file.name}</p>
            <p>{inspection.message}</p>
          </div>
        </div>
      ) : parsed ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-border-subtle bg-canvas p-3.5">
            <div className="flex items-start gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-accent">
                <Archive className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h3 className="truncate text-sm font-semibold text-ink-primary">
                    {parsed.manifest.title}
                  </h3>
                  <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-accent ring-1 ring-accent-border">
                    {parsed.manifest.kind} bundle
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-secondary">
                  {parsed.manifest.counts.folders > 0 && `${parsed.manifest.counts.folders} folder · `}
                  {parsed.manifest.counts.songs}{' '}
                  {parsed.manifest.counts.songs === 1 ? 'song' : 'songs'}
                  {parsed.manifest.counts.setlists > 0 && ` · ${parsed.manifest.counts.setlists} setlist`}
                  {' · '}
                  {parsed.manifest.counts.mediaFiles} media{' '}
                  {parsed.manifest.counts.mediaFiles === 1 ? 'file' : 'files'} (
                  {formatFileSize(parsed.totalMediaBytes)})
                </p>
              </div>
            </div>

            {parsed.manifest.skippedAudio && (
              <p className="mt-2.5 rounded border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-[11px] text-ink-secondary">
                Sender skipped audio tracks to keep this bundle compact; PDFs, scores, cover art,
                and chords are included.
              </p>
            )}

            {parsed.manifest.omittedBinnedSongs > 0 && (
              <p className="mt-2 text-[11px] text-ink-secondary">
                {parsed.manifest.omittedBinnedSongs} deleted song
                {parsed.manifest.omittedBinnedSongs === 1 ? ' was' : 's were'} omitted when this
                setlist was exported.
              </p>
            )}
          </div>

          {parsed.manifest.kind === 'song' && (
            <div>
              <label
                htmlFor="import-target-folder"
                className="mb-1 block text-xs font-medium text-ink-primary"
              >
                Import into Folder (optional)
              </label>
              <select
                id="import-target-folder"
                value={targetFolderId}
                onChange={(e) => setTargetFolderId(e.target.value)}
                className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-2 text-sm text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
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

          <p className="text-[11px] leading-relaxed text-ink-secondary">
            Imported items receive fresh unique IDs and media IDs — existing songs in your library
            will never be overwritten.
          </p>

          {importError && (
            <p role="alert" className="text-xs text-danger">
              {importError}
            </p>
          )}
        </div>
      ) : null}
    </Modal>
  );
}

export function ImportPreviewModal({
  open,
  file,
  initialFolderId,
  onClose,
  onImported,
  onHandoffToBackup,
}: ImportPreviewModalProps) {
  if (!open) return null;
  return (
    <ImportPreviewModalContent
      file={file}
      initialFolderId={initialFolderId}
      onClose={onClose}
      onImported={onImported}
      onHandoffToBackup={onHandoffToBackup}
    />
  );
}
