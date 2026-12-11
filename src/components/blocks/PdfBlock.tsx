import { lazy, Suspense } from 'react';
import type { PdfBlock as PdfBlockType } from '../../db/schema';
import type { BlockReaderState } from '../../types/readerState';
import { ErrorBoundary } from '../ErrorBoundary';

const PdfViewerCore = lazy(() => import('./PdfViewerCore'));

interface PdfBlockProps {
  block: PdfBlockType;
  mode?: 'inline' | 'popout';
  readOnly?: boolean;
  customHeightActive?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

export function PdfBlock({
  block,
  mode = 'inline',
  readOnly = false,
  customHeightActive = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
}: PdfBlockProps) {
  const title = block.title.trim() || block.fileName || 'PDF Chart';

  if (!block.mediaId) {
    return (
      <div className="rounded-lg border border-border-subtle bg-canvas p-4 text-xs text-ink-secondary">
        No PDF file attached to this element.
      </div>
    );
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
          stageExpanded={mode === 'inline' && readOnly}
          customHeightActive={mode === 'inline' && customHeightActive}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
