import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  File as FileIcon,
  Image as ImageIcon,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { FileBlock as FileBlockType } from '../../db/schema';
import { extractLowerExtension, formatFileSize } from '../../db/media';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import { useRegisterBlockingModal } from '../../context/OverlayContext';
import { isDemoMediaId } from '../../db/demoPack';
import { DemoMediaOfflineCard } from './DemoMediaOfflineCard';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

interface FileBlockProps {
  block: FileBlockType;
  customHeightActive?: boolean;
  headerSlotEl?: HTMLElement | null;
}

export function FileBlock({ block, customHeightActive = false, headerSlotEl }: FileBlockProps) {
  const { url, meta, mediaMeta, blobExists, loading, error } = useMediaObjectUrl(block.mediaId);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (!lightboxOpen) {
      setZoomed(false);
    }
  }, [lightboxOpen]);

  useRegisterBlockingModal(`image-lightbox-${block.id}`, lightboxOpen, () =>
    setLightboxOpen(false),
  );

  const fileName = meta?.name ?? block.fileName ?? 'Attachment';
  const mimeType = meta?.mimeType ?? block.mimeType ?? 'application/octet-stream';
  const fileSize = meta?.size;
  const ext = (extractLowerExtension(fileName) || 'file').toUpperCase();
  const isImage = mimeType.startsWith('image/');

  if (blobExists === false && isDemoMediaId(block.mediaId)) {
    return <DemoMediaOfflineCard fileName={fileName} />;
  }

  if (
    blobExists === false &&
    mediaMeta &&
    (mediaMeta.syncStatus === 'remote-only' || mediaMeta.syncStatus === 'error')
  ) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-border-subtle bg-canvas px-4 py-5 text-xs text-ink-secondary">
        Loading attachment from local storage…
      </div>
    );
  }

  if (error || !url) {
    return (
      <div className="rounded-lg border border-border-subtle bg-canvas px-4 py-4 text-xs text-ink-secondary">
        {error ?? `Local attachment data not found on this device (${fileName}).`}
      </div>
    );
  }

  const headerControls = (
    <div className="flex items-center gap-1">
      {isImage && (
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[28px] md:min-w-0 md:px-2"
        >
          <ZoomIn className="h-3.5 w-3.5 text-accent" />
          <span className="hidden sm:inline">Zoom</span>
        </button>
      )}
      <a
        href={url}
        download={fileName}
        title={`Download ${fileName}`}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[28px] md:min-w-0 md:px-2"
      >
        <Download className="h-3.5 w-3.5 text-success" />
        <span className="hidden sm:inline">Save</span>
      </a>
    </div>
  );

  return (
    <div className={isImage && customHeightActive ? 'flex h-full min-h-0 flex-col' : 'space-y-3'}>
      {headerSlotEl ? createPortal(headerControls, headerSlotEl) : null}

      {isImage ? (
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          aria-label={`Open fullscreen preview of ${fileName}`}
          className={`group relative block w-full overflow-hidden rounded-lg border border-border-subtle bg-canvas p-2 text-center transition-colors hover:border-border-strong ${
            customHeightActive ? 'flex h-full min-h-0 flex-1 items-center justify-center' : ''
          }`}
        >
          <img
            src={url}
            alt={block.title.trim() || fileName}
            className={`mx-auto max-w-full rounded-md object-contain ${
              customHeightActive ? 'max-h-full' : 'max-h-80'
            }`}
          />
          <span className="no-print pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-md bg-surface-1/95 px-2 py-1 text-[11px] font-medium text-ink-primary ring-1 ring-border-subtle">
            <ZoomIn className="h-3 w-3 text-accent" />
            Tap to zoom
          </span>
        </button>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-subtle bg-canvas p-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary">
              {isImage ? <ImageIcon className="h-5 w-5" /> : <FileIcon className="h-5 w-5" />}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-ink-primary">{fileName}</p>
              <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-secondary">
                <span className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink-primary">
                  {ext}
                </span>
                {fileSize !== undefined && (
                  <span className="tabular-nums">{formatFileSize(fileSize)}</span>
                )}
              </div>
            </div>
          </div>

          <a
            href={url}
            download={fileName}
            className="no-print inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[32px]"
          >
            <Download className="h-3.5 w-3.5 text-success" />
            <span>Download</span>
          </a>
        </div>
      )}

      {isImage && lightboxOpen && (
        <div
          data-theme="dark"
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${fileName}`}
          className="fixed inset-0 z-50 flex h-dvh w-full flex-col bg-canvas/95"
          style={{
            paddingTop: 'env(safe-area-inset-top)',
            paddingBottom: 'env(safe-area-inset-bottom)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-1 px-4 py-2.5 text-ink-primary">
            <span className="truncate text-xs font-medium">{fileName}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-strong hover:bg-surface-hover md:min-h-[32px]"
              >
                {zoomed ? (
                  <>
                    <ZoomOut className="h-3.5 w-3.5 text-accent" />
                    <span>Fit</span>
                  </>
                ) : (
                  <>
                    <ZoomIn className="h-3.5 w-3.5 text-accent" />
                    <span>200%</span>
                  </>
                )}
              </button>
              <a
                href={url}
                download={fileName}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-strong hover:bg-surface-hover md:min-h-[32px]"
              >
                <Download className="h-3.5 w-3.5 text-success" />
                <span className="hidden sm:inline">Download</span>
              </a>
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                aria-label="Close image preview"
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div
            onClick={() => setLightboxOpen(false)}
            className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4"
          >
            <img
              src={url}
              alt={block.title.trim() || fileName}
              onClick={(e) => {
                e.stopPropagation();
                setZoomed((z) => !z);
              }}
              className={
                zoomed
                  ? 'max-w-none cursor-zoom-out rounded-md transition-all duration-150'
                  : 'max-h-full max-w-full cursor-zoom-in rounded-md object-contain transition-all duration-150'
              }
              style={zoomed ? { width: 'min(200vw, 1800px)', height: 'auto' } : undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
}
