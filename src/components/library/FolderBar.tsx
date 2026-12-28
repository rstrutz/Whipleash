import { useCallback, useRef, useState, type DragEvent } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowUpDown, FolderPlus, Plus, Upload } from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { reorderFolders } from '../../db/mutations';
import type { Folder, Song } from '../../db/schema';
import { useHorizontalScrollMask } from '../../hooks/useHorizontalScrollMask';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useOptimisticSortable } from '../../hooks/useOptimisticSortable';
import type { LibraryFolderFilter } from '../../utils/libraryState';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';
import { isFileDragEvent } from '../../utils/intake/dropRouting';

interface FolderBarProps {
  folders: Folder[];
  songs: Song[];
  activeFolderId: LibraryFolderFilter;
  onSelectFolder: (folderId: LibraryFolderFilter) => void;
  onCreateFolder: () => void;
  onReorderFolders?: () => void;
  onImportBundle: () => void;
  onDropFilesToFolder?: (files: File[], folderId: string | null) => void;
}

interface SortableFolderPillProps {
  folder: Folder;
  count: number;
  isActive: boolean;
  draggable: boolean;
  isDropHover: boolean;
  onSelect: (folderId: string) => void;
  onFileDragOver: (e: DragEvent) => void;
  onFileDragLeave: () => void;
  onFileDrop: (e: DragEvent) => void;
}

function FolderPillContent({
  folder,
  count,
  isActive,
}: {
  folder: Folder;
  count: number;
  isActive: boolean;
}) {
  return (
    <>
      <FolderIconGlyph
        icon={folder.icon}
        color={folder.color}
        className={`h-3.5 w-3.5 shrink-0 ${
          folder.color ? '' : isActive ? 'text-accent' : 'text-ink-muted'
        }`}
      />
      <span className="max-w-[140px] truncate">{folder.name}</span>
      <span className="tabular-nums text-[11px] opacity-80">{count}</span>
    </>
  );
}

function folderPillClassName(
  folder: Folder,
  isActive: boolean,
  dragging = false,
  dropHover = false,
): string {
  const base =
    'inline-flex min-h-[44px] shrink-0 select-none items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors fine-md:min-h-[32px]';
  const dragClass = dragging ? 'opacity-35' : '';
  if (dropHover) {
    return `${base} bg-accent-soft text-accent ring-2 ring-accent ${dragClass}`;
  }
  if (isActive) {
    if (folder.color) {
      return `${base} folder-pill-active ${dragClass}`;
    }
    return `${base} bg-accent-soft text-accent ring-1 ring-accent-border ${dragClass}`;
  }
  return `${base} bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary ${dragClass}`;
}

function SortableDesktopFolderPill({
  folder,
  count,
  isActive,
  draggable,
  isDropHover,
  onSelect,
  onFileDragOver,
  onFileDragLeave,
  onFileDrop,
}: SortableFolderPillProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: folder.id, disabled: !draggable });

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <button
      ref={setNodeRef}
      type="button"
      data-testid={`folder-pill-${folder.id}`}
      data-folder-color={isActive && folder.color ? folder.color : undefined}
      style={style}
      {...(draggable ? attributes : {})}
      {...(draggable ? listeners : {})}
      role="tab"
      aria-selected={isActive}
      onClick={() => onSelect(folder.id)}
      onDragOver={onFileDragOver}
      onDragLeave={onFileDragLeave}
      onDrop={onFileDrop}
      className={`${folderPillClassName(folder, isActive, isDragging, isDropHover)} ${
        draggable ? 'cursor-grab active:cursor-grabbing' : ''
      }`}
    >
      <FolderPillContent folder={folder} count={count} isActive={isActive} />
    </button>
  );
}

/**
 * Adaptive FolderBar:
 * - Pins `All Songs` first and `Unfiled` last, with user folders between them.
 * - Desktop (`>= 768px`): horizontal drag-to-reorder on user folder pills (click-safe).
 * - Mobile (`< 768px`): strictly tap-only and horizontal-swipe safe; reorder via sheet.
 */
export function FolderBar({
  folders,
  songs,
  activeFolderId,
  onSelectFolder,
  onCreateFolder,
  onReorderFolders,
  onImportBundle,
  onDropFilesToFolder,
}: FolderBarProps) {
  const isDesktop = useIsDesktop();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [dropHoverTarget, setDropHoverTarget] = useState<string | null>(null);

  const handleFolderFileDragOver = useCallback(
    (targetKey: string) => (e: DragEvent) => {
      if (!onDropFilesToFolder || !isFileDragEvent(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDropHoverTarget(targetKey);
    },
    [onDropFilesToFolder],
  );

  const handleFolderFileDragLeave = useCallback((targetKey: string) => {
    setDropHoverTarget((prev) => (prev === targetKey ? null : prev));
  }, []);

  const handleFolderFileDrop = useCallback(
    (folderId: string | null) => (e: DragEvent) => {
      if (!onDropFilesToFolder || !isFileDragEvent(e)) return;
      e.preventDefault();
      setDropHoverTarget(null);
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) {
        onDropFilesToFolder(files, folderId);
      }
    },
    [onDropFilesToFolder],
  );

  const commitOrder = useCallback((nextIds: string[]) => reorderFolders(nextIds), []);

  const {
    orderedItems: orderedFolders,
    activeDragItem,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  } = useOptimisticSortable(folders, 'folder-bar', commitOrder);

  // Desktop-only horizontal drag sensor with 8px distance threshold so clicks never misfire
  const desktopSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const { maskStyle, handleScroll } = useHorizontalScrollMask(scrollRef, orderedFolders.length);

  const countByFolder = new Map<string, number>();
  let unfiledCount = 0;

  for (const song of songs) {
    if (song.folderId) {
      countByFolder.set(song.folderId, (countByFolder.get(song.folderId) ?? 0) + 1);
    } else {
      unfiledCount += 1;
    }
  }

  const folderPlusItems: DropdownMenuItem[] = [
    {
      id: 'new-folder',
      label: 'New Folder',
      icon: <FolderPlus className="h-3.5 w-3.5 text-accent" />,
      onSelect: onCreateFolder,
      testId: 'folderbar-plus-new-folder',
    },
    ...(onReorderFolders && orderedFolders.length >= 2
      ? [
          {
            id: 'reorder-folders',
            label: 'Reorder folders',
            icon: <ArrowUpDown className="h-3.5 w-3.5 text-ink-secondary" />,
            onSelect: onReorderFolders,
            testId: 'folderbar-plus-reorder',
          },
        ]
      : []),
    {
      id: 'import-bundle',
      label: 'Import .whipleash',
      icon: <Upload className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: onImportBundle,
      separatorBefore: true,
      testId: 'folderbar-plus-import',
    },
  ];

  const desktopDragEnabled = isDesktop && orderedFolders.length >= 2;

  return (
    <div className="flex items-center gap-2">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={maskStyle}
        role="tablist"
        aria-label="Song folders"
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 pr-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* Pinned First: All Songs */}
        <button
          type="button"
          role="tab"
          aria-selected={activeFolderId === 'all'}
          data-testid="folder-pill-all"
          onClick={() => onSelectFolder('all')}
          className={`inline-flex min-h-[44px] shrink-0 select-none items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors fine-md:min-h-[32px] ${
            activeFolderId === 'all'
              ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
              : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
          }`}
        >
          <span>All Songs</span>
          <span className="tabular-nums text-[11px] opacity-80">{songs.length}</span>
        </button>

        {/* User Folders: Desktop horizontal drag-to-reorder; Mobile strictly tap-only */}
        {isDesktop ? (
          <DndContext
            sensors={desktopSensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            <SortableContext
              items={orderedFolders.map((f) => f.id)}
              strategy={horizontalListSortingStrategy}
            >
              {orderedFolders.map((folder) => (
                <SortableDesktopFolderPill
                  key={folder.id}
                  folder={folder}
                  count={countByFolder.get(folder.id) ?? 0}
                  isActive={activeFolderId === folder.id}
                  draggable={desktopDragEnabled}
                  isDropHover={dropHoverTarget === folder.id}
                  onSelect={onSelectFolder}
                  onFileDragOver={handleFolderFileDragOver(folder.id)}
                  onFileDragLeave={() => handleFolderFileDragLeave(folder.id)}
                  onFileDrop={handleFolderFileDrop(folder.id)}
                />
              ))}
            </SortableContext>

            <DragOverlay dropAnimation={null}>
              {activeDragItem ? (
                <div
                  data-folder-color={
                    activeFolderId === activeDragItem.id && activeDragItem.color
                      ? activeDragItem.color
                      : undefined
                  }
                  className={`${folderPillClassName(
                    activeDragItem,
                    activeFolderId === activeDragItem.id,
                  )} shadow-xl ring-1 ring-accent-border`}
                >
                  <FolderPillContent
                    folder={activeDragItem}
                    count={countByFolder.get(activeDragItem.id) ?? 0}
                    isActive={activeFolderId === activeDragItem.id}
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        ) : (
          orderedFolders.map((folder) => {
            const isActive = activeFolderId === folder.id;
            const count = countByFolder.get(folder.id) ?? 0;
            return (
              <button
                key={folder.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`folder-pill-${folder.id}`}
                data-folder-color={isActive && folder.color ? folder.color : undefined}
                onClick={() => onSelectFolder(folder.id)}
                className={folderPillClassName(folder, isActive)}
              >
                <FolderPillContent folder={folder} count={count} isActive={isActive} />
              </button>
            );
          })
        )}

        {/* Pinned Last: Unfiled */}
        <button
          type="button"
          role="tab"
          aria-selected={activeFolderId === 'unfiled'}
          data-testid="folder-pill-unfiled"
          onClick={() => onSelectFolder('unfiled')}
          onDragOver={handleFolderFileDragOver('unfiled')}
          onDragLeave={() => handleFolderFileDragLeave('unfiled')}
          onDrop={handleFolderFileDrop(null)}
          className={`inline-flex min-h-[44px] shrink-0 select-none items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors fine-md:min-h-[32px] ${
            dropHoverTarget === 'unfiled'
              ? 'bg-accent-soft text-accent ring-2 ring-accent'
              : activeFolderId === 'unfiled'
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
          }`}
        >
          <span>Unfiled</span>
          <span className="tabular-nums text-[11px] opacity-80">{unfiledCount}</span>
        </button>
      </div>

      {/* Right-Side Unified + Dropdown: New Folder · Reorder folders · Import .whipleash */}
      <DropdownMenu
        align="right"
        menuLabel="Folder actions"
        menuTestId="folderbar-plus-menu"
        items={folderPlusItems}
        trigger={({ toggle, ariaProps }) => (
          <button
            type="button"
            data-testid="folderbar-plus-btn"
            onClick={toggle}
            aria-label="New folder or import"
            title="New Folder or Import .whipleash"
            {...ariaProps}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-dashed border-border-strong bg-canvas text-ink-secondary transition-colors hover:border-accent hover:bg-surface-2 hover:text-accent fine-md:h-8 fine-md:w-auto fine-md:gap-1 fine-md:px-2.5"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden text-xs font-medium fine-md:inline">Folder</span>
          </button>
        )}
      />
    </div>
  );
}
