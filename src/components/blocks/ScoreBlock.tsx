import { lazy, Suspense } from 'react';
import type { ScoreBlock as ScoreBlockType, Song } from '../../db/schema';
import type { BlockReaderState } from '../../types/readerState';
import { ErrorBoundary } from '../ErrorBoundary';

const ScoreViewerCore = lazy(() => import('./ScoreViewerCore'));

interface ScoreBlockProps {
  song: Song;
  block: ScoreBlockType;
  mode?: 'inline' | 'popout';
  readOnly?: boolean;
  customHeightActive?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

/**
 * Single-query lazy Score wrapper (Guardrail #7):
 * Holds ZERO useLiveQuery calls — ScoreViewerCore resolves local media once via useMediaObjectUrl.
 */
export function ScoreBlock({
  song,
  block,
  mode = 'inline',
  readOnly = false,
  customHeightActive = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
}: ScoreBlockProps) {
  if (!block.mediaId) {
    return (
      <div className="rounded-lg border border-border-subtle bg-canvas p-4 text-xs text-ink-secondary">
        No Guitar Pro or MusicXML file attached to this element.
      </div>
    );
  }

  return (
    <ErrorBoundary variant="block" blockLabel="Score viewer">
      <Suspense
        fallback={
          <div className="flex h-52 items-center justify-center rounded-lg border border-border-subtle bg-canvas text-xs text-ink-secondary">
            Loading interactive score engine…
          </div>
        }
      >
        <ScoreViewerCore
          songId={song.id}
          block={block}
          mode={mode}
          readOnly={readOnly}
          customHeightActive={mode === 'inline' && customHeightActive}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
