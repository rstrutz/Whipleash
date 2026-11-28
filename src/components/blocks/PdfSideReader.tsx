import type { SongBlock } from '../../db/schema';
import { useRegisterPdfReader } from '../../context/OverlayContext';
import { PdfViewerCore } from './PdfViewerCore';

interface PdfSideReaderProps {
  block: SongBlock;
  isDesktop: boolean;
  onClose: () => void;
}

export function PdfSideReader({ block, isDesktop, onClose }: PdfSideReaderProps) {
  // Register Pop-Out PDF Side Reader as Layer 5 in centralized OverlayContext Esc stack
  useRegisterPdfReader(Boolean(block.mediaId), onClose);

  if (!block.mediaId) return null;
  const title = block.title?.trim() || block.fileName || 'PDF Chart';

  if (isDesktop) {
    return (
      <aside
        aria-label="PDF Side Reader"
        data-testid="pdf-side-reader-desktop"
        className="flex h-full min-h-0 w-1/2 min-w-0 shrink-0 flex-col border-l border-zinc-800 bg-[#09090b]"
      >
        <PdfViewerCore
          mediaId={block.mediaId}
          title={title}
          mode="side"
          onDockInline={onClose}
        />
      </aside>
    );
  }

  // Mobile (< 768px): full-screen h-dvh modal reader respecting safe-area insets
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
      <PdfViewerCore
        mediaId={block.mediaId}
        title={title}
        mode="mobile"
        onDockInline={onClose}
      />
    </div>
  );
}
