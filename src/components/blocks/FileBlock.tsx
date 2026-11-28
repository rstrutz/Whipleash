import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Download,
  ExternalLink,
  File as FileIcon,
  Image as ImageIcon,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { db } from '../../db';
import type { SongBlock } from '../../db/schema';
import {
  extractLowerExtension,
  formatFileSize,
  getMediaObjectUrl,
  type MediaObjectUrlHandle,
} from '../../db/media';
import { useRegisterBlockingModal } from '../../context/OverlayContext';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

interface FileBlockProps {
  block: SongBlock;
}

export function FileBlock({ block }: FileBlockProps) {
  const mediaMeta = useLiveQuery(
    () => (block.mediaId ? db.mediaMeta.get(block.mediaId) : undefined),
    [block.mediaId],
  );
  const isRemoteOnly = Boolean(
    mediaMeta &&
      (mediaMeta.syncStatus === 'skipped-large' || mediaMeta.syncStatus === 'remote-only'),
  );

  const [mediaHandle, setMediaHandle] = useState<MediaObjectUrlHandle | null>(null);
  const [loading, setLoading] = useState(Boolean(block.mediaId));
  const [missing, setMissing] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    let active = true;
    let currentHandle: MediaObjectUrlHandle | null = null;

    if (!block.mediaId || isRemoteOnly) {
      setMediaHandle(null);
      setLoading(false);
      setMissing(!block.mediaId);
      return;
    }

    setLoading(true);
    setMissing(false);

    void getMediaObjectUrl(block.mediaId).then((handle) => {
      if (!active) {
        handle?.revoke();
        return;
      }
      currentHandle = handle;
      setMediaHandle(handle);
      setMissing(handle === null);
      setLoading(false);
    });

    return () => {
      active = false;
      currentHandle?.revoke();
    };
  }, [block.mediaId, isRemoteOnly, mediaMeta?.syncStatus]);

  useEffect(() => {
    if (!lightboxOpen) {
      setZoomed(false);
    }
  }, [lightboxOpen]);

  // Register fullscreen Image Lightbox as a Layer 2 blocking modal in OverlayContext
  useRegisterBlockingModal(`image-lightbox-${block.id}`, lightboxOpen, () =>
    setLightboxOpen(false),
  );

  const fileName = mediaHandle?.meta.fileName ?? block.fileName ?? 'Attachment';
  const mimeType = mediaHandle?.meta.mimeType ?? block.mimeType ?? 'application/octet-stream';
  const fileSize = mediaHandle?.meta.size ?? block.fileSize;
  const ext = (mediaHandle?.meta.ext || extractLowerExtension(fileName) || 'file').toUpperCase();
  const isImage = mimeType.startsWith('image/');

  if (isRemoteOnly && mediaMeta) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#09090b] px-4 py-5 text-xs text-zinc-500">
        Loading attachment from IndexedDB…
      </div>
    );
  }

  if (missing || !mediaHandle) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#09090b] px-4 py-4 text-xs text-zinc-400">
        Local attachment data not found on this device ({fileName}).
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Dark Attachment Info Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800/90 bg-[#09090b] p-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-[#18181b] text-violet-300">
            {isImage ? (
              <ImageIcon className="h-5 w-5" />
            ) : (
              <FileIcon className="h-5 w-5" />
            )}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-zinc-100">{fileName}</p>
            <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-500">
              <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-300">
                {ext}
              </span>
              <span className="tabular-nums">{formatFileSize(fileSize)}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isImage ? (
            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
            >
              <ZoomIn className="h-3.5 w-3.5 text-amber-400" />
              <span>Open</span>
            </button>
          ) : (
            <a
              href={mediaHandle.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
            >
              <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
              <span>Open</span>
            </a>
          )}

          <a
            href={mediaHandle.url}
            download={fileName}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
          >
            <Download className="h-3.5 w-3.5 text-emerald-400" />
            <span>Download</span>
          </a>
        </div>
      </div>

      {/* Inline Smart Image Preview Thumbnail */}
      {isImage && (
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          aria-label={`Open fullscreen preview of ${fileName}`}
          className="group relative block w-full overflow-hidden rounded-lg border border-zinc-800 bg-[#09090b] p-2 text-center transition-colors hover:border-zinc-700"
        >
          <img
            src={mediaHandle.url}
            alt={block.title?.trim() || fileName}
            className="mx-auto max-h-72 max-w-full rounded object-contain"
          />
          <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-md bg-black/75 px-2 py-1 text-[11px] font-medium text-zinc-200 ring-1 ring-zinc-700/80 backdrop-blur-xs">
            <ZoomIn className="h-3 w-3 text-amber-400" />
            Tap to zoom
          </span>
        </button>
      )}

      {/* Fullscreen Tap-to-Zoom Lightbox Modal */}
      {isImage && lightboxOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${fileName}`}
          className="fixed inset-0 z-50 flex h-dvh w-full flex-col bg-black/95 backdrop-blur-xs"
          style={{
            paddingTop: 'env(safe-area-inset-top)',
            paddingBottom: 'env(safe-area-inset-bottom)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#111113]/90 px-4 py-2.5">
            <span className="truncate text-xs font-medium text-zinc-200">{fileName}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="inline-flex items-center gap-1 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800"
              >
                {zoomed ? (
                  <>
                    <ZoomOut className="h-3.5 w-3.5 text-amber-400" />
                    <span>Fit</span>
                  </>
                ) : (
                  <>
                    <ZoomIn className="h-3.5 w-3.5 text-amber-400" />
                    <span>200%</span>
                  </>
                )}
              </button>
              <a
                href={mediaHandle.url}
                download={fileName}
                className="inline-flex items-center gap-1 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800"
              >
                <Download className="h-3.5 w-3.5 text-emerald-400" />
                <span className="hidden sm:inline">Download</span>
              </a>
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                aria-label="Close image preview"
                className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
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
              src={mediaHandle.url}
              alt={block.title?.trim() || fileName}
              onClick={(e) => {
                e.stopPropagation();
                setZoomed((z) => !z);
              }}
              className={
                zoomed
                  ? 'max-w-none cursor-zoom-out rounded transition-all duration-150'
                  : 'max-h-full max-w-full cursor-zoom-in rounded object-contain transition-all duration-150'
              }
              style={zoomed ? { width: 'min(200vw, 1800px)', height: 'auto' } : undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
}
