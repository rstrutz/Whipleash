import { lazy, Suspense } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Minimize2, PanelRight } from 'lucide-react';
import { db } from '../../db';
import type { PdfBlock as PdfBlockType } from '../../db/schema';
import { formatFileSize } from '../../db/media';
import { ErrorBoundary } from '../ErrorBoundary';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

const PdfViewerCore = lazy(() => import('./PdfViewerCore'));

interface PdfBlockProps {
  block: PdfBlockType;
  isPoppedOut: boolean;
  onPopOut: (blockId: string) => void;
  onDockInline: () => void;
}

export function PdfBlock({
  block,
  isPoppedOut,
  onPopOut,
  onDockInline,
}: PdfBlockProps) {
  const title = block.title.trim() || block.fileName || 'PDF Chart';
  const mediaMeta = useLiveQuery(
    () => (block.mediaId ? db.mediaMeta.get(block.mediaId) : undefined),
    [block.mediaId],
  );
  const blobExists = useLiveQuery(async () => {
    if (!block.mediaId) return false;
    const keys = await db.mediaBlobs.where('mediaId').equals(block.mediaId).primaryKeys();
    return keys.length > 0;
  }, [block.mediaId]);

  if (!block.mediaId) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#09090b] p-4 text-xs text-zinc-400">
        No PDF file attached to this block.
      </div>
    );
  }

  if (
    blobExists === false &&
    mediaMeta &&
    (mediaMeta.syncStatus === 'remote-only' || mediaMeta.syncStatus === 'error')
  ) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
  }

  // MANDATORY iOS MEMORY GUARD: unmount inline <Document>/<Page> canvases completely while popped out
  if (isPoppedOut) {
    return (
      <div
        data-testid="pdf-popped-out-placeholder"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-amber-500/15 text-amber-300">
            <PanelRight className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium text-zinc-100">Viewing in Side Reader</p>
            <p className="truncate text-[11px] text-zinc-400">
              {block.fileName || title}
              {mediaMeta?.size ? ` · ${formatFileSize(mediaMeta.size)}` : ''}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onDockInline}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-100 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
        >
          <Minimize2 className="h-3.5 w-3.5 text-amber-400" />
          <span>Dock Inline</span>
        </button>
      </div>
    );
  }

  return (
    <ErrorBoundary variant="block" blockLabel="PDF viewer">
      <Suspense
        fallback={
          <div className="flex h-48 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090b] text-xs text-zinc-400">
            Loading PDF viewer…
          </div>
        }
      >
        <PdfViewerCore
          mediaId={block.mediaId}
          title={title}
          mode="inline"
          onPopOut={() => onPopOut(block.id)}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
