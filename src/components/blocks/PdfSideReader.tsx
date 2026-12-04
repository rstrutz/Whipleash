import { lazy, Suspense } from 'react';
import type { PdfBlock as PdfBlockType } from '../../db/schema';
import { useRegisterPdfReader } from '../../context/OverlayContext';
import { ErrorBoundary } from '../ErrorBoundary';

const PdfViewerCore = lazy(() => import('./PdfViewerCore'));

interface PdfSideReaderProps {
  block: PdfBlockType;
  isDesktop: boolean;
  onClose: () => void;
}

export function PdfSideReader({ block, isDesktop, onClose }: PdfSideReaderProps) {
  useRegisterPdfReader(Boolean(block.mediaId), onClose);

  if (!block.mediaId) return null;
  const title = block.title.trim() || block.fileName || 'PDF Chart';

  const viewer = (
    <ErrorBoundary variant="block" blockLabel="PDF viewer">
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center text-xs text-zinc-400">
            Loading PDF viewer…
          </div>
        }
      >
        <PdfViewerCore
          mediaId={block.mediaId}
          title={title}
          mode={isDesktop ? 'side' : 'mobile'}
          onDockInline={onClose}
        />
      </Suspense>
    </ErrorBoundary>
  );

  if (isDesktop) {
    return (
      <aside
        aria-label="PDF Side Reader"
        data-testid="pdf-side-reader-desktop"
        className="flex h-full min-h-0 w-1/2 min-w-0 shrink-0 flex-col border-l border-zinc-800 bg-[#09090b]"
      >
        {viewer}
      </aside>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`PDF Reader: ${title}`}
      data-testid="pdf-side-reader-mobile"
      className="fixed inset-0 z-50 flex h-dvh w-full flex-col bg-[#09090b]"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      {viewer}
    </div>
  );
}
