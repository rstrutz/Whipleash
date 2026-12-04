import { lazy, Suspense } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db';
import type { PdfBlock as PdfBlockType } from '../../db/schema';
import type { BlockReaderState } from '../../types/readerState';
import { ErrorBoundary } from '../ErrorBoundary';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

const PdfViewerCore = lazy(() => import('./PdfViewerCore'));

interface PdfBlockProps {
  block: PdfBlockType;
  mode?: 'inline' | 'popout';
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

export function PdfBlock({
  block,
  mode = 'inline',
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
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
      <div className="rounded-lg border border-border-subtle bg-canvas p-4 text-xs text-ink-secondary">
        No PDF file attached to this element.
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

  return (
    <ErrorBoundary variant="block" blockLabel="PDF viewer">
      <Suspense
        fallback={
          <div className="flex h-48 items-center justify-center rounded-lg border border-border-subtle bg-canvas text-xs text-ink-secondary">
            Loading PDF viewer…
          </div>
        }
      >
        <PdfViewerCore
          mediaId={block.mediaId}
          title={title}
          mode={mode}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
