import { useState } from 'react';
import {
  FolderInput,
  ImagePlus,
  Layers,
  ListMusic,
  MoreHorizontal,
  Share2,
  Trash2,
} from 'lucide-react';
import type { Song } from '../../db/schema';
import { extractBlueprintFromSong } from '../../utils/folderBlueprint';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';
import { Modal } from '../ui/Modal';

export interface SongActionCallbacks {
  onShareSong?: (song: Song) => void;
  onSetCover?: (song: Song) => void;
  onRemoveCover?: (song: Song) => void;
  onMoveFolder?: (song: Song) => void;
  onAddToSetlist?: (song: Song) => void;
  onUseAsFolderDefault?: (song: Song) => void;
  onDeleteSong?: (song: Song) => void;
}

interface SongActionMenuProps extends SongActionCallbacks {
  song: Song;
  isDesktop: boolean;
  /** When true, includes Share Song inside the Desktop dropdown (used on Grid cards). */
  includeShareInDesktopMenu?: boolean;
  desktopTriggerTestId: string;
  mobileTriggerTestId: string;
  desktopTriggerClassName?: string;
  mobileTriggerClassName?: string;
}

/**
 * Shared song overflow menu (Desktop DropdownMenu + conditionally mounted Mobile bottom sheet)
 * reused across Library List rows and Cover Grid cards.
 */
export function SongActionMenu({
  song,
  isDesktop,
  includeShareInDesktopMenu = false,
  desktopTriggerTestId,
  mobileTriggerTestId,
  desktopTriggerClassName = 'touch-reveal inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-muted opacity-70 transition-all hover:bg-surface-2 hover:text-ink-primary group-hover:opacity-100 focus-visible:opacity-100 fine-md:h-8 fine-md:w-8',
  mobileTriggerClassName = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary',
  onShareSong,
  onSetCover,
  onRemoveCover,
  onMoveFolder,
  onAddToSetlist,
  onUseAsFolderDefault,
  onDeleteSong,
}: SongActionMenuProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const canUseAsFolderDefault = Boolean(
    onUseAsFolderDefault && song.folderId !== null && extractBlueprintFromSong(song),
  );

  const hasActions = Boolean(
    onShareSong ||
      onSetCover ||
      onRemoveCover ||
      onMoveFolder ||
      onAddToSetlist ||
      canUseAsFolderDefault ||
      onDeleteSong,
  );
  if (!hasActions) return null;

  const desktopItems: DropdownMenuItem[] = [];
  if (includeShareInDesktopMenu && onShareSong) {
    desktopItems.push({
      id: 'share-song',
      label: 'Share Song',
      icon: <Share2 className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onShareSong(song),
    });
  }
  if (onAddToSetlist) {
    desktopItems.push({
      id: 'add-to-setlist',
      label: 'Add to Setlist',
      icon: <ListMusic className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onAddToSetlist(song),
    });
  }
  if (onSetCover) {
    desktopItems.push({
      id: 'set-cover',
      label: song.coverMediaId ? 'Change Cover' : 'Set Cover',
      icon: <ImagePlus className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onSetCover(song),
    });
  }
  if (song.coverMediaId && onRemoveCover) {
    desktopItems.push({
      id: 'remove-cover',
      label: 'Remove Cover',
      icon: <ImagePlus className="h-3.5 w-3.5 text-ink-muted" />,
      onSelect: () => onRemoveCover(song),
    });
  }
  if (onMoveFolder) {
    desktopItems.push({
      id: 'move-folder',
      label: 'Move Folder',
      icon: <FolderInput className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onMoveFolder(song),
    });
  }
  if (canUseAsFolderDefault && onUseAsFolderDefault) {
    desktopItems.push({
      id: 'use-as-folder-default',
      label: 'Use layout as folder default',
      icon: <Layers className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onUseAsFolderDefault(song),
      testId: `song-use-folder-default-${song.id}`,
    });
  }
  if (onDeleteSong) {
    desktopItems.push({
      id: 'delete-song',
      label: 'Move to Bin',
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      separatorBefore: desktopItems.length > 0,
      onSelect: () => onDeleteSong(song),
    });
  }

  if (isDesktop) {
    if (desktopItems.length === 0) return null;
    return (
      <DropdownMenu
        align="right"
        menuLabel={`Actions for ${song.title}`}
        items={desktopItems}
        trigger={({ toggle, ariaProps }) => (
          <button
            type="button"
            data-testid={desktopTriggerTestId}
            onClick={toggle}
            aria-label={`More actions for ${song.title}`}
            title="More actions"
            {...ariaProps}
            className={desktopTriggerClassName}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        )}
      />
    );
  }

  return (
    <>
      <button
        type="button"
        data-testid={mobileTriggerTestId}
        onClick={() => setMobileMenuOpen(true)}
        aria-label={`Actions for ${song.title}`}
        className={mobileTriggerClassName}
      >
        <MoreHorizontal className="h-5 w-5" />
      </button>

      {mobileMenuOpen && (
        <Modal
          open
          onClose={() => setMobileMenuOpen(false)}
          title={song.title}
          description={song.metadata.artist || undefined}
          size="sm"
          mobileSheet
          modalId={`song-row-sheet-${song.id}`}
          testId="song-row-mobile-sheet"
        >
          <div className="space-y-2">
            {onShareSong && (
              <button
                type="button"
                data-testid="mobile-sheet-share-song-btn"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onShareSong(song);
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-xl bg-accent-soft px-3.5 py-2.5 text-left text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90"
              >
                <Share2 className="h-4 w-4 shrink-0" />
                <span>Share Song</span>
              </button>
            )}

            {onSetCover && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSetCover(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <ImagePlus className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>{song.coverMediaId ? 'Change Cover Art' : 'Set Cover Art'}</span>
              </button>
            )}

            {song.coverMediaId && onRemoveCover && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onRemoveCover(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
              >
                <ImagePlus className="h-4 w-4 shrink-0 text-ink-muted" />
                <span>Remove Cover Art</span>
              </button>
            )}

            {onMoveFolder && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onMoveFolder(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <FolderInput className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>Move Folder</span>
              </button>
            )}

            {onAddToSetlist && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onAddToSetlist(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <ListMusic className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>Add to Setlist</span>
              </button>
            )}

            {canUseAsFolderDefault && onUseAsFolderDefault && (
              <button
                type="button"
                data-testid={`mobile-song-use-folder-default-${song.id}`}
                onClick={() => {
                  setMobileMenuOpen(false);
                  onUseAsFolderDefault(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <Layers className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>Use layout as folder default</span>
              </button>
            )}

            {onDeleteSong && (
              <div className="border-t border-border-subtle pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onDeleteSong(song);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-left text-xs font-semibold text-danger transition-colors hover:opacity-90"
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                  <span>Move to Bin</span>
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
