import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, DragOverlay, closestCenter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { GripVertical, Layers, Plus, Undo2, X } from 'lucide-react';
import type { Song, SongBlock } from '../../db/schema';
import { deleteSongBlock, insertSongBlockAt, reorderSongBlocks } from '../../db/mutations';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useSongAudioPool } from '../../context/SongAudioPoolContext';
import { useCardHeights } from '../../hooks/useCardHeights';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useOptimisticSortable } from '../../hooks/useOptimisticSortable';
import type { BlockReaderState } from '../../types/readerState';
import { formatUserError } from '../../utils/errors';
import { buildFindOnlineLinks } from '../../utils/intake/findOnlineLinks';
import { getPopOutLeftPreviewReaderKey } from '../../utils/popOutState';
import { mergeFilteredBlockOrder } from '../../utils/songInstrumentFilter';
import { getElementDisplayTitle, getElementMeta } from '../../config/elementMeta';
import type { ScoreTrackSummary } from './ScoreViewerCore';
import { ElementRenderer } from '../song/ElementRenderer';
import { SortableBlockCard } from './SortableBlockCard';

const UNDO_DELETE_TIMEOUT_MS = 5000;

interface PendingUndoSnapshot {
  songId: string;
  block: SongBlock;
  index: number;
  label: string;
  previousHeight?: number;
}

interface BlockStackProps {
  song: Song;
  /** Optional filtered block slice to display (defaults to `song.blocks`). */
  visibleBlocks?: SongBlock[];
  isDesktop: boolean;
  readOnly?: boolean;
  isCollapsed: (blockId: string) => boolean;
  toggleCollapsed: (blockId: string) => void;
  poppedOutBlockIds: Set<string>;
  livePreviewBlockId?: string | null;
  sideReaderOpen?: boolean;
  getPopOutPaneLabel: (blockId: string) => string | null;
  onPopOut: (blockId: string) => void;
  onSplitBlock?: (blockId: string) => void;
  onOpenFullscreen: (blockId: string) => void;
  onFocusPoppedOut: (blockId: string) => void;
  onDockBlock: (blockId: string) => void;
  onInteractBlock: (blockId: string) => void;
  onBlockDeleted: (block: SongBlock) => void;
  onScoreTracksLoaded?: (blockId: string, tracks: ScoreTrackSummary[]) => void;
  getReaderState: (blockId: string) => BlockReaderState | undefined;
  updateReaderState: (blockId: string, patch: Partial<BlockReaderState>) => void;
  newlyAddedBlockId: string | null;
  uploadingLabel: string | null;
  actionError: string | null;
  onClearActionError: () => void;
  onRequestAddElement: () => void;
  hideFindOnlineLinks?: boolean;
}

export function BlockStack({
  song,
  visibleBlocks,
  isDesktop,
  readOnly = false,
  isCollapsed,
  toggleCollapsed,
  poppedOutBlockIds,
  livePreviewBlockId = null,
  sideReaderOpen = false,
  getPopOutPaneLabel,
  onPopOut,
  onSplitBlock,
  onOpenFullscreen,
  onFocusPoppedOut,
  onDockBlock,
  onInteractBlock,
  onBlockDeleted,
  onScoreTracksLoaded,
  getReaderState,
  updateReaderState,
  newlyAddedBlockId,
  uploadingLabel,
  actionError,
  onClearActionError,
  onRequestAddElement,
  hideFindOnlineLinks = false,
}: BlockStackProps) {
  const { disposeChannel } = useSongAudioPool();
  const { defaultInstrument } = useMusicPrefs();
  const isOnline = useOnlineStatus();
  const { getHeight, previewHeight, commitHeight, resetHeight } = useCardHeights();
  const [localError, setLocalError] = useState<string | null>(null);
  const [pendingUndo, setPendingUndo] = useState<PendingUndoSnapshot | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const pendingUndoRef = useRef<PendingUndoSnapshot | null>(null);
  pendingUndoRef.current = pendingUndo;

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  // Reset pending undo cleanly on song switch or unmount
  useEffect(() => {
    setLocalError(null);
    return () => {
      clearUndoTimer();
      setPendingUndo(null);
    };
  }, [song.id, clearUndoTimer]);

  const blocksToRender = visibleBlocks ?? song.blocks;
  const fullBlockIdsRef = useRef<string[]>([]);
  fullBlockIdsRef.current = song.blocks.map((b) => b.id);

  const commitOrder = useCallback(
    (nextVisibleIds: string[]) => {
      const mergedIds = mergeFilteredBlockOrder(fullBlockIdsRef.current, nextVisibleIds);
      return reorderSongBlocks(song.id, mergedIds);
    },
    [song.id],
  );

  const handleReorderError = useCallback((err: unknown) => {
    setLocalError(formatUserError(err, 'Failed to reorder elements.'));
  }, []);

  const {
    orderedItems: orderedBlocks,
    sensors,
    activeDragItem,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  } = useOptimisticSortable(blocksToRender, song.id, commitOrder, handleReorderError);

  const handleDeleteBlock = async (blockId: string) => {
    setLocalError(null);
    const index = song.blocks.findIndex((b) => b.id === blockId);
    const target = index >= 0 ? song.blocks[index] : undefined;
    if (!target) return;

    // If an earlier audio delete toast was pending, permanently release its pooled channel now
    if (pendingUndoRef.current && pendingUndoRef.current.block.type === 'audio') {
      disposeChannel(pendingUndoRef.current.block.id);
    }
    clearUndoTimer();

    try {
      const previousHeight = getHeight(blockId);
      // Collapse/update Pop-Out state cleanly before removal
      onBlockDeleted(target);
      await deleteSongBlock(song.id, blockId);
      if (previousHeight !== undefined) {
        resetHeight(blockId);
      }

      const snapshot: PendingUndoSnapshot = {
        songId: song.id,
        block: target,
        index,
        label: getElementDisplayTitle(target),
        previousHeight,
      };
      setPendingUndo(snapshot);
      undoTimerRef.current = window.setTimeout(() => {
        undoTimerRef.current = null;
        setPendingUndo(null);
        if (target.type === 'audio') {
          disposeChannel(target.id);
        }
      }, UNDO_DELETE_TIMEOUT_MS);
    } catch (err) {
      setLocalError(formatUserError(err, 'Failed to delete element.'));
    }
  };

  const handleUndoDelete = async () => {
    const snap = pendingUndoRef.current;
    if (!snap) return;
    clearUndoTimer();
    setPendingUndo(null);
    setLocalError(null);
    try {
      await insertSongBlockAt(snap.songId, snap.block, snap.index);
      if (snap.previousHeight !== undefined) {
        commitHeight(snap.block.id, snap.previousHeight);
      }
    } catch (err) {
      setLocalError(formatUserError(err, 'Failed to restore element.'));
    }
  };

  const dismissUndoToast = () => {
    const snap = pendingUndoRef.current;
    clearUndoTimer();
    setPendingUndo(null);
    if (snap && snap.block.type === 'audio') {
      disposeChannel(snap.block.id);
    }
  };

  const visibleError = localError || actionError;
  const findOnlineLinks = useMemo(() => {
    if (hideFindOnlineLinks || readOnly || !isOnline || song.blocks.length > 0 || !song.title.trim()) {
      return [];
    }
    return buildFindOnlineLinks({
      title: song.title,
      artist: song.metadata.artist,
      defaultInstrument,
    });
  }, [
    hideFindOnlineLinks,
    readOnly,
    isOnline,
    song.blocks.length,
    song.title,
    song.metadata.artist,
    defaultInstrument,
  ]);

  return (
    <section
      aria-label="Song elements"
      className="mx-auto w-full max-w-4xl min-w-0 px-3 py-4 sm:px-5 sm:py-5"
    >
      {uploadingLabel && (
        <div className="mb-3 rounded-lg border border-accent-border bg-accent-soft px-3 py-2 text-xs font-medium text-accent">
          {uploadingLabel}
        </div>
      )}

      {visibleError && (
        <div
          role="alert"
          className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          <span>{visibleError}</span>
          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              onClearActionError();
            }}
            aria-label="Dismiss error"
            className="rounded-md p-0.5 hover:bg-surface-2"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {orderedBlocks.length === 0 ? (
        <div
          data-testid="empty-elements-state"
          className="rounded-xl border border-dashed border-border-strong bg-surface-1/50 px-6 py-12 text-center"
        >
          <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-2 text-accent">
            <Layers className="h-5 w-5" />
          </span>
          <p className="text-sm font-semibold text-ink-primary">No elements yet</p>
          {!readOnly && (
            <>
              <p className="mx-auto mt-1 max-w-sm text-xs text-ink-secondary">
                Add lyrics, chord charts, ASCII tabs, scores (.gp, .ptb, .mxl), PDFs, backing
                tracks, voice memos, YouTube links, or notes. You can also drop files or paste
                charts right onto this song.
              </p>
              <button
                type="button"
                data-testid="empty-add-element-btn"
                onClick={onRequestAddElement}
                className="no-print mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-4 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[36px]"
              >
                <Plus className="h-4 w-4 stroke-[2.5]" />
                <span>Add Element</span>
              </button>

              {findOnlineLinks.length > 0 && (
                <div
                  data-testid="find-online-launcher"
                  className="no-print mx-auto mt-5 flex max-w-md flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-border-subtle pt-4 text-xs text-ink-secondary"
                >
                  <span className="text-ink-muted">Find online:</span>
                  {findOnlineLinks.map((link, idx) => (
                    <span key={link.id} className="inline-flex items-center gap-2">
                      {idx > 0 && (
                        <span aria-hidden="true" className="text-ink-muted">
                          ·
                        </span>
                      )}
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid={`find-online-${link.id}`}
                        className="inline-flex min-h-[44px] items-center font-medium text-accent underline-offset-2 transition-colors hover:underline md:min-h-[24px]"
                      >
                        {link.label}
                      </a>
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <SortableContext
            items={orderedBlocks.map((b) => b.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className="flex min-w-0 flex-col gap-3 print:block print:space-y-4">
              {orderedBlocks.map((block) => {
                const isNew = newlyAddedBlockId === block.id;
                const isPoppedOut = poppedOutBlockIds.has(block.id);
                const isLiveScorePreview =
                  isPoppedOut && livePreviewBlockId === block.id && block.type === 'score';
                const readerKey = isLiveScorePreview
                  ? getPopOutLeftPreviewReaderKey(block.id)
                  : block.id;
                return (
                  <SortableBlockCard
                    key={block.id}
                    songId={song.id}
                    block={block}
                    collapsed={isCollapsed(block.id)}
                    isPoppedOut={isPoppedOut}
                    isLiveScorePreview={isLiveScorePreview}
                    sideReaderOpen={sideReaderOpen}
                    popOutPaneLabel={getPopOutPaneLabel(block.id)}
                    isDesktop={isDesktop}
                    readOnly={readOnly}
                    customHeight={getHeight(block.id)}
                    onPreviewHeight={previewHeight}
                    onCommitHeight={commitHeight}
                    onResetHeight={resetHeight}
                    onToggleCollapse={toggleCollapsed}
                    onDelete={(id) => void handleDeleteBlock(id)}
                    onPopOut={onPopOut}
                    onSplitBlock={onSplitBlock}
                    onOpenFullscreen={onOpenFullscreen}
                    onFocusPoppedOut={onFocusPoppedOut}
                    onDockBlock={onDockBlock}
                    onInteract={onInteractBlock}
                    renderBody={(headerSlotEl, customHeightActive) => (
                      <ElementRenderer
                        key={isLiveScorePreview ? `${block.id}::preview` : block.id}
                        song={song}
                        block={block}
                        mode="inline"
                        defaultEdit={!readOnly && isNew}
                        readOnly={readOnly}
                        customHeightActive={customHeightActive}
                        headerSlotEl={headerSlotEl}
                        isolatedPane={isLiveScorePreview}
                        scoreRole={isLiveScorePreview ? 'preview' : 'standalone'}
                        onScoreTracksLoaded={
                          block.type === 'score' && onScoreTracksLoaded
                            ? (tracks) => onScoreTracksLoaded(block.id, tracks)
                            : undefined
                        }
                        initialReaderState={getReaderState(readerKey)}
                        onReaderStateChange={(patch) => updateReaderState(readerKey, patch)}
                      />
                    )}
                  />
                );
              })}
            </div>
          </SortableContext>

          <DragOverlay dropAnimation={null}>
            {activeDragItem ? (() => {
              const meta = getElementMeta(activeDragItem);
              const OverlayIcon = meta.Icon;
              return (
                <div className="flex items-center gap-2 rounded-xl border border-accent-border bg-surface-1 px-3 py-2.5 shadow-2xl ring-1 ring-accent-border">
                  <GripVertical className="h-4 w-4 text-accent" />
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ${meta.badgeClass}`}
                  >
                    <OverlayIcon className="h-3 w-3" />
                    <span>{meta.label}</span>
                  </span>
                  <span className="truncate text-xs font-semibold text-ink-primary">
                    {getElementDisplayTitle(activeDragItem)}
                  </span>
                </div>
              );
            })() : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* Local 5-Second Undo Delete Element Toast */}
      {pendingUndo && !readOnly && (
        <div
          role="status"
          aria-live="polite"
          data-testid="undo-delete-element-toast"
          className="fixed left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-border-strong bg-surface-1 px-4 py-2.5 text-xs shadow-2xl"
          style={{
            bottom: 'calc(1rem + env(safe-area-inset-bottom))',
          }}
        >
          <span className="truncate text-ink-primary">
            Deleted <strong className="font-semibold">{pendingUndo.label}</strong>
          </span>
          <button
            type="button"
            data-testid="undo-delete-element-btn"
            onClick={() => void handleUndoDelete()}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-md bg-accent-bg px-2.5 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px]"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>Undo</span>
          </button>
          <button
            type="button"
            onClick={dismissUndoToast}
            aria-label="Dismiss undo notice"
            className="shrink-0 rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </section>
  );
}
