import { useRef } from 'react';
import { FolderPlus, Plus, Upload } from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import type { Folder, Song } from '../../db/schema';
import { useHorizontalScrollMask } from '../../hooks/useHorizontalScrollMask';
import type { LibraryFolderFilter } from '../../utils/libraryState';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';

interface FolderBarProps {
  folders: Folder[];
  songs: Song[];
  activeFolderId: LibraryFolderFilter;
  onSelectFolder: (folderId: LibraryFolderFilter) => void;
  onCreateFolder: () => void;
  onImportBundle: () => void;
}

/**
 * Tap-only FolderBar:
 * - No inline edit/delete icons inside folder pills.
 * - Includes `All Songs`, `Unfiled`, custom-icon folder pills, and right-side `+` Dropdown.
 */
export function FolderBar({
  folders,
  songs,
  activeFolderId,
  onSelectFolder,
  onCreateFolder,
  onImportBundle,
}: FolderBarProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { maskStyle, handleScroll } = useHorizontalScrollMask(scrollRef, folders.length);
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
    {
      id: 'import-bundle',
      label: 'Import .whipleash',
      icon: <Upload className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: onImportBundle,
      separatorBefore: true,
      testId: 'folderbar-plus-import',
    },
  ];

  return (
    <div className="flex items-center gap-2">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={maskStyle}
        role="tablist"
        aria-label="Song folders"
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* All Songs */}
        <button
          type="button"
          role="tab"
          aria-selected={activeFolderId === 'all'}
          data-testid="folder-pill-all"
          onClick={() => onSelectFolder('all')}
          className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
            activeFolderId === 'all'
              ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
              : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
          }`}
        >
          <span>All Songs</span>
          <span className="tabular-nums text-[11px] opacity-80">{songs.length}</span>
        </button>

        {/* Unfiled */}
        <button
          type="button"
          role="tab"
          aria-selected={activeFolderId === 'unfiled'}
          data-testid="folder-pill-unfiled"
          onClick={() => onSelectFolder('unfiled')}
          className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
            activeFolderId === 'unfiled'
              ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
              : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
          }`}
        >
          <span>Unfiled</span>
          <span className="tabular-nums text-[11px] opacity-80">{unfiledCount}</span>
        </button>

        {/* Tap-Only Custom-Icon Folders */}
        {folders.map((folder) => {
          const isActive = activeFolderId === folder.id;
          const count = countByFolder.get(folder.id) ?? 0;

          return (
            <button
              key={folder.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`folder-pill-${folder.id}`}
              onClick={() => onSelectFolder(folder.id)}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
                isActive
                  ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                  : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
              }`}
            >
              <FolderIconGlyph
                icon={folder.icon}
                className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-accent' : 'text-ink-muted'}`}
              />
              <span className="max-w-[140px] truncate">{folder.name}</span>
              <span className="tabular-nums text-[11px] opacity-80">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Right-Side Unified + Dropdown: New Folder · Import .whipleash */}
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
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-dashed border-border-strong bg-canvas text-ink-secondary transition-colors hover:border-accent hover:bg-surface-2 hover:text-accent md:h-8 md:w-auto md:gap-1 md:px-2.5"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden text-xs font-medium md:inline">Folder</span>
          </button>
        )}
      />
    </div>
  );
}
