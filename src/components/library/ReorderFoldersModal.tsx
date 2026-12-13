import { useCallback, useState } from 'react';
import { DndContext, DragOverlay, closestCenter } from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { reorderFolders } from '../../db/mutations';
import type { Folder } from '../../db/schema';
import { useOptimisticSortable } from '../../hooks/useOptimisticSortable';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';

interface ReorderFoldersModalProps {
  open: boolean;
  folders: Folder[];
  songCountByFolder: ReadonlyMap<string, number>;
  onClose: () => void;
}

interface SortableFolderRowProps {
  folder: Folder;
  songCount: number;
  index: number;
  total: number;
  onMoveByOffset: (index: number, delta: -1 | 1) => void;
}

function SortableFolderRow({
  folder,
  songCount,
  index,
  total,
  onMoveByOffset,
}: SortableFolderRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: folder.id });

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={`reorder-folder-row-${folder.id}`}
      className={`flex min-h-[48px] items-center gap-1.5 bg-canvas px-1.5 py-1 transition-colors ${
        isDragging ? 'opacity-35' : ''
      }`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        data-testid={`reorder-folder-handle-${folder.id}`}
        aria-label={`Drag to reorder ${folder.name}`}
        style={{
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        className="grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary active:cursor-grabbing active:text-accent md:h-9 md:w-9"
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <div className="flex min-w-0 flex-1 items-center gap-2">
        <FolderIconGlyph
          icon={folder.icon}
          color={folder.color}
          className={`h-4 w-4 shrink-0 ${folder.color ? '' : 'text-ink-secondary'}`}
        />
        <span className="truncate text-xs font-medium text-ink-primary">{folder.name}</span>
        <span className="shrink-0 text-[11px] text-ink-muted tabular-nums">({songCount})</span>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => onMoveByOffset(index, -1)}
          aria-label={`Move ${folder.name} up`}
          className="inline-flex h-11 w-11 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-30 md:h-8 md:w-8"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={index === total - 1}
          onClick={() => onMoveByOffset(index, 1)}
          aria-label={`Move ${folder.name} down`}
          className="inline-flex h-11 w-11 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-30 md:h-8 md:w-8"
        >
          <ArrowDown className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Conditionally mounted vertical drag sheet for reordering user folders
 * (`All Songs` stays pinned first, `Unfiled` stays pinned last).
 */
export function ReorderFoldersModal({
  open,
  folders,
  songCountByFolder,
  onClose,
}: ReorderFoldersModalProps) {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const commitOrder = useCallback((nextIds: string[]) => {
    setErrorMsg(null);
    return reorderFolders(nextIds);
  }, []);

  const handleError = useCallback((err: unknown) => {
    setErrorMsg(formatUserError(err, 'Failed to reorder folders.'));
  }, []);

  const {
    orderedItems: orderedFolders,
    sensors,
    activeDragItem,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  } = useOptimisticSortable(folders, 'reorder-folders-modal', commitOrder, handleError);

  const handleMoveByOffset = useCallback(
    (index: number, delta: -1 | 1) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= orderedFolders.length) return;
      const nextIds = arrayMove(
        orderedFolders.map((f) => f.id),
        index,
        targetIndex,
      );
      void commitOrder(nextIds).catch(handleError);
    },
    [orderedFolders, commitOrder, handleError],
  );

  if (!open) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reorder Folders"
      description="All Songs stays first and Unfiled stays last."
      size="sm"
      mobileSheet
      modalId="reorder-folders-modal"
      testId="reorder-folders-modal"
      footer={
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px]"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-2.5">
        {errorMsg && (
          <p
            role="alert"
            className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            {errorMsg}
          </p>
        )}

        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <SortableContext
            items={orderedFolders.map((f) => f.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
              {orderedFolders.map((folder, index) => (
                <SortableFolderRow
                  key={folder.id}
                  folder={folder}
                  songCount={songCountByFolder.get(folder.id) ?? 0}
                  index={index}
                  total={orderedFolders.length}
                  onMoveByOffset={handleMoveByOffset}
                />
              ))}
            </div>
          </SortableContext>

          <DragOverlay dropAnimation={null}>
            {activeDragItem ? (
              <div className="flex min-h-[48px] items-center gap-2 rounded-lg border border-accent-border bg-surface-1 px-3 py-2 shadow-2xl ring-1 ring-accent-border">
                <GripVertical className="h-4 w-4 text-accent" />
                <FolderIconGlyph
                  icon={activeDragItem.icon}
                  color={activeDragItem.color}
                  className={`h-4 w-4 shrink-0 ${activeDragItem.color ? '' : 'text-ink-secondary'}`}
                />
                <span className="truncate text-xs font-semibold text-ink-primary">
                  {activeDragItem.name}
                </span>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
    </Modal>
  );
}
